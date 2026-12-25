/**
 * The headless server keeps itself up to date (2026-12-05): run from a git checkout, it looks for new commits on its
 * branch's upstream now and then, and when there are some (and no bot is at work, and nobody edited the checkout by
 * hand) it pulls them, installs, builds the MCP bridge and exits with UPDATE_EXIT_CODE, so its service manager
 * (systemd's `Restart=on-failure` or `always`) starts the new version. A step that fails leaves the running version
 * as it is and tries again at the next check. What is being installed is noted first (`update-state.json`), so the
 * next start finishes a setup cut short, and goes back when the new version doesn't run (updateGuard.ts).
 *
 *   APPUBOT_AUTO_UPDATE=0            never (the app's switch can't turn it back on)
 *   APPUBOT_UPDATE_EVERY_MIN=30      how often it looks (minutes, at least 5), until the app picks another
 *
 * The app's Settings › Server turns it on and off, picks how often and asks for a check or an update now
 * (`server.*`); what it picked is kept in `<dataDir>/auto-update.json`.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerStatus } from '@appubot/protocol';
import type { Logger } from '../main/core/util';
import { SETUP_STEPS, UPDATE_EXIT_CODE, pnpm, readState, writeState } from './updateGuard';

export { UPDATE_EXIT_CODE };

const run = (cmd: string, args: string[], cwd: string, timeoutMs = 10 * 60_000): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, CI: '1' } }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} ${args.join(' ')}: ${(stderr || err.message).trim().split('\n').slice(-4).join(' / ')}`));
      else resolve(stdout.trim());
    });
  });

export interface AutoUpdateDeps {
  repoRoot: string;
  /** where the app's picks are kept */
  dataDir: string;
  log: Logger;
  /** a bot is at work: an update waits for it to finish */
  busy: () => boolean;
  /** stop the core and exit with UPDATE_EXIT_CODE */
  restart: () => void;
}

/** What the server's `server.*` methods drive (CoreDeps `serverControl`). */
export interface ServerControl {
  status(): Promise<ServerStatus>;
  configure(patch: { autoUpdate?: boolean; everyMin?: number }): Promise<ServerStatus>;
  /** look for new commits now; `apply`: pull them in too (once no bot is at work) */
  check(apply: boolean): Promise<ServerStatus>;
  stop(): void;
}

interface Picks { enabled?: boolean; everyMin?: number }
type Result = NonNullable<ServerStatus['lastResult']>;

const everyOf = (min: unknown): number => Math.max(5, Math.min(1440, Number(min) || 30));

/** Starts the checks (unless turned off or not run from a git checkout) and returns what drives them. */
export function startAutoUpdate(d: AutoUpdateDeps): ServerControl {
  const file = join(d.dataDir, 'auto-update.json');
  let picks: Picks = {};
  try { picks = JSON.parse(readFileSync(file, 'utf8')) as Picks; } catch { /* nothing picked yet */ }
  const forcedOff = process.env.APPUBOT_AUTO_UPDATE === '0';
  const checkout = existsSync(join(d.repoRoot, '.git'));
  const enabled = () => !forcedOff && checkout && picks.enabled !== false;
  const everyMin = () => everyOf(picks.everyMin ?? process.env.APPUBOT_UPDATE_EVERY_MIN);
  const git = (...args: string[]) => run('git', args, d.repoRoot, 120_000);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let running: Promise<number> | null = null;
  let lastCheckAt: number | undefined;
  let lastResult: Result | undefined;
  let behind = 0;
  let restarting = false;

  const done = (kind: Result['kind'], detail?: string, next = everyMin() * 60_000): number => {
    lastResult = { kind, ...(detail ? { detail } : {}) };
    return next;
  };

  /** `asked`: someone pressed the button, so a version that failed before is tried again */
  const look = async (apply: boolean, asked: boolean): Promise<number> => {
    lastCheckAt = Date.now();
    try {
      const upstream = await git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}').catch(() => '');
      if (!upstream) { d.log.info('auto-update: this branch has no upstream to follow'); return done('no-upstream'); }
      await git('fetch', '--quiet');
      behind = Number(await git('rev-list', '--count', 'HEAD..@{u}')) || 0;
      if (!behind) return done('current');
      if (!apply) return done('available');
      // a checkout changed by hand is left alone: pulling over it could lose the change or fail half way
      const dirty = await git('status', '--porcelain', '--untracked-files=no');
      if (dirty) { d.log.warn(`auto-update: ${behind} new commit(s) on ${upstream}, but the checkout has local changes; update it by hand`); return done('dirty'); }
      const ahead = Number(await git('rev-list', '--count', '@{u}..HEAD')) || 0;
      if (ahead) { d.log.warn(`auto-update: the checkout has ${ahead} commit(s) of its own ahead of ${upstream}; update it by hand`); return done('ahead'); }
      if (d.busy()) { d.log.info(`auto-update: ${behind} new commit(s) on ${upstream}, waiting for the bots to finish`); return done('busy', undefined, 2 * 60_000); }
      // the version running now is not proven yet: it must be, to be the one to come back to
      if (readState(d.dataDir).pending) return done('busy', undefined, 2 * 60_000);
      const from = await git('rev-parse', 'HEAD');
      const to = await git('rev-parse', '@{u}');
      const { bad } = readState(d.dataDir);
      if (to === bad && !asked) return done('failed', `${to.slice(0, 7)} did not start: waiting for a newer commit`);
      d.log.info(`auto-update: ${behind} new commit(s) on ${upstream}, updating from ${from.slice(0, 7)}`);
      const note = (pending?: { back: string; to: string; installed: boolean }) => writeState(d.dataDir, { ...(bad ? { bad } : {}), ...(pending ? { pending: { ...pending, tries: 0 } } : {}) });
      note({ back: from, to, installed: false });
      try {
        await git('merge', '--ff-only', to);
      } catch (e) { note(); throw e; }
      const [cmd, pre] = pnpm();
      const setUp = async () => { for (const step of SETUP_STEPS) await run(cmd, [...pre, ...step], d.repoRoot); };
      try {
        await setUp();
      } catch (e) {
        // the new code can't be set up: go back to what runs, so a restart doesn't start a half-installed version
        const why = e instanceof Error ? e.message : String(e);
        d.log.error(`auto-update: setting up the new version failed, back to ${from.slice(0, 7)}: ${why}`);
        try {
          await git('reset', '--hard', from);
          // noted until it lands: the next start finishes it
          note({ back: from, to: from, installed: false });
          await setUp();
          note();
        } catch (again) {
          d.log.error(`auto-update: going back failed, the next start tries again: ${again instanceof Error ? again.message : String(again)}`);
        }
        return done('failed', why);
      }
      note({ back: from, to, installed: true });
      d.log.info(`auto-update: updated ${from.slice(0, 7)} → ${to.slice(0, 7)}, restarting`);
      behind = 0;
      restarting = true;
      done('updated', `${from.slice(0, 7)} → ${to.slice(0, 7)}`);
      // a moment for the answer to reach whoever asked
      // a bot may have started working while the new version was set up
      const restartWhenIdle = () => {
        if (stopped) return;
        if (d.busy()) { setTimeout(restartWhenIdle, 30_000).unref?.(); return; }
        d.restart();
      };
      setTimeout(restartWhenIdle, 1500);
      return everyMin() * 60_000;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      d.log.warn(`auto-update: check failed: ${why}`);
      return done('failed', why);
    }
  };

  /** one look at a time */
  const check = async (apply: boolean, asked = false): Promise<number> => {
    while (running) await running;
    if (restarting) return everyMin() * 60_000;
    running = look(apply, asked).finally(() => { running = null; });
    return running;
  };

  const schedule = (ms: number) => {
    if (timer) clearTimeout(timer);
    if (stopped || !enabled()) return;
    timer = setTimeout(() => { void check(true).then(schedule); }, ms);
    timer.unref?.();
  };

  const status = async (): Promise<ServerStatus> => {
    const read = (...args: string[]) => (checkout ? git(...args).catch(() => '') : Promise.resolve(''));
    const [commit, branch, upstream, date] = await Promise.all([
      read('rev-parse', '--short', 'HEAD'),
      read('rev-parse', '--abbrev-ref', 'HEAD'),
      read('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'),
      read('log', '-1', '--format=%ct'),
    ]);
    return {
      server: true,
      ...(commit ? { commit } : {}),
      ...(branch ? { branch } : {}),
      ...(upstream ? { upstream } : {}),
      ...(date ? { commitAt: Number(date) * 1000 } : {}),
      autoUpdate: enabled(),
      ...(forcedOff ? { blocked: 'env' as const } : !checkout ? { blocked: 'not-git' as const } : {}),
      everyMin: everyMin(),
      behind,
      checking: !!running,
      ...(lastCheckAt ? { lastCheckAt } : {}),
      ...(lastResult ? { lastResult } : {}),
    };
  };

  if (forcedOff) d.log.info('auto-update: off (APPUBOT_AUTO_UPDATE=0)');
  else if (!checkout) d.log.info('auto-update: off (not a git checkout)');
  else d.log.info(enabled() ? `auto-update: on, every ${everyMin()} min` : 'auto-update: off (turned off in the app)');
  schedule(90_000);

  return {
    status,
    async configure(patch) {
      picks = {
        ...picks,
        ...(patch.autoUpdate === undefined ? {} : { enabled: patch.autoUpdate }),
        ...(patch.everyMin === undefined ? {} : { everyMin: everyOf(patch.everyMin) }),
      };
      writeFileSync(file, JSON.stringify(picks));
      if (timer) clearTimeout(timer);
      schedule(enabled() ? Math.min(90_000, everyMin() * 60_000) : 0);
      return status();
    },
    async check(apply) {
      if (checkout) await check(apply, true);
      return status();
    },
    stop() { stopped = true; if (timer) clearTimeout(timer); },
  };
}
