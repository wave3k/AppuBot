/**
 * Runs before the server's own code (index.ts), so it still works when a new version can't even load: it finishes an
 * install an update left half done, and goes back to the version that ran when the new one fails to start.
 * Node's own modules only: anything else might be what is broken.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** the exit code that asks the service manager for a restart (EX_TEMPFAIL) */
export const UPDATE_EXIT_CODE = 75;
/** starts a new version gets before the one before it comes back */
export const MAX_TRIES = 3;
/** how long the server must stay up for a new version to count as good */
export const HEALTHY_AFTER_MS = 2 * 60_000;

/** An update not yet proven good: `to` is being set up, `back` is the version that ran (the same when going back). */
export interface PendingUpdate { back: string; to: string; installed: boolean; tries: number }
/** `bad`: a version that didn't start; not installed again by itself */
export interface UpdateState { pending?: PendingUpdate; bad?: string }

const stateFile = (dataDir: string) => join(dataDir, 'update-state.json');

export function readState(dataDir: string): UpdateState {
  try { return JSON.parse(readFileSync(stateFile(dataDir), 'utf8')) as UpdateState; } catch { return {}; }
}

export function writeState(dataDir: string, state: UpdateState): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const tmp = `${stateFile(dataDir)}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, stateFile(dataDir));
}

/** pnpm as this server was started with it (`pnpm server` sets npm_execpath), else from the PATH */
export function pnpm(): [string, string[]] {
  const exec = process.env.npm_execpath;
  if (exec && /pnpm/.test(exec)) return /\.(c?js|mjs)$/.test(exec) ? [process.execPath, [exec]] : [exec, []];
  return ['pnpm', []];
}

/** what a new checkout needs before it can run */
export const SETUP_STEPS = [['install', '--frozen-lockfile'], ['-C', 'packages/mcp-bridge', 'build']];

/** The new version stayed up: it is the one to come back to from now on. */
export function markHealthy(dataDir: string): void {
  const state = readState(dataDir);
  if (!state.pending) return;
  delete state.pending;
  writeState(dataDir, state);
}

/** Stopped from outside before it was proven: that start doesn't count against it. */
export function forgiveStart(dataDir: string): void {
  const state = readState(dataDir);
  if (!state.pending?.tries) return;
  state.pending.tries--;
  writeState(dataDir, state);
}

/** Called once per start, before anything else. `restart`: the code under this process was just changed. */
export function bootGuard(o: { repoRoot: string; dataDir: string; log: (line: string) => void }): 'start' | 'restart' {
  const state = readState(o.dataDir);
  let pending = state.pending;
  if (!pending) return 'start';
  const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: o.repoRoot, encoding: 'utf8', timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const git = (...args: string[]) => run('git', args);
  const save = () => writeState(o.dataDir, state);
  const drop = () => { delete state.pending; save(); };
  const clean = () => !git('status', '--porcelain', '--untracked-files=no');
  const setUp = () => { const [cmd, pre] = pnpm(); for (const step of SETUP_STEPS) run(cmd, [...pre, ...step]); };
  const goBack = (): 'restart' => {
    const { back, to } = pending!;
    o.log(`version ${to.slice(0, 7)} does not run: going back to ${back.slice(0, 7)}`);
    state.bad = to;
    pending = state.pending = { back, to: back, installed: false, tries: 0 };
    save();
    git('reset', '--hard', back);
    setUp();
    pending.installed = true;
    save();
    return 'restart';
  };
  try {
    if (git('rev-parse', 'HEAD') !== pending.to) {
      // a way back cut short before the code moved; else the update never happened, or someone changed the checkout
      if (pending.to !== pending.back || !clean()) { drop(); return 'start'; }
      git('reset', '--hard', pending.back);
    }
    pending.tries++;
    // nothing to go back to, or a checkout someone is fixing by hand: leave it alone
    if (pending.tries > MAX_TRIES) {
      if (pending.to === pending.back || !clean()) { drop(); return 'start'; }
      return goBack();
    }
    save();
    if (!pending.installed) {
      try {
        o.log(`finishing the setup of version ${pending.to.slice(0, 7)}`);
        setUp();
        pending.installed = true;
        save();
      } catch (e) {
        o.log(`setting up version ${pending.to.slice(0, 7)} failed: ${e instanceof Error ? e.message : String(e)}`);
        if (pending.to !== pending.back && clean()) return goBack();
      }
    }
  } catch (e) {
    o.log(`update guard: ${e instanceof Error ? e.message : String(e)}`);
  }
  return 'start';
}
