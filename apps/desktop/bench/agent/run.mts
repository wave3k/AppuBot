/**
 * Computer use with a real bot: whole tasks, asked in a sentence of a bot that runs on a real agent (Claude Code by
 * default), the way a person asks one in the app. The bot works through its own computer tools (the MCP bridge, the
 * gateway, the core's ComputerService and Cua) on real windows: the computer bench's tasks page in a browser, and its
 * native window. Per task it records whether the task was done (the windows report what reached them), the time from
 * the ask to the bot's answer, the tool calls the bot made and the model's turns, the time in the tools and in the
 * model, how full the agent's context ended, and where the tools' time went (computerTiming.ts).
 *
 *   pnpm exec tsx bench/agent/run.mts <label> [--agent claude-code] [--model <id>] [--effort <id>] [--n 1]
 *                                            [--tasks form,search,...] [--fast] [--quick] [--verbose]
 *
 * Needs a desktop session (Linux: X11 with a window manager and the accessibility bus; see bench/computer), a browser
 * (CHROME_PATH, or one of the usual places), the bridge built (packages/mcp-bridge: pnpm build) and the agent's own
 * sign-in or API key. sharp for JPEG pictures: SHARP_DIR (see codec.mts). The bot works
 * on the screen: run it with APPUBOT_BROWSER=0 so it isn't offered its own browser for the page.
 * Results go to results/<label>-<platform>.json; report.mjs puts runs side by side.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, release, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { createAgentRuntime } from '@appubot/agent-runtime';
import { GatewayClient } from '@appubot/client';
import { createCore } from '../../src/main/core/app';
import type { CallTiming } from '../../src/main/core/services/computerTiming';
import type { Logger } from '../../src/main/core/util';
import { sharpCodec } from './codec.mts';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '../..');
const targets = resolve(here, '../computer/targets');
const os = process.platform;
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const argv = process.argv.slice(2);
const flag = (name: string, fallback: string): string => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] ? argv[i + 1]! : fallback; };
const label = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'run';
const N = Math.max(1, Number(flag('n', '1')) || 1);
const AGENT = flag('agent', 'claude-code');
const MODEL = flag('model', '');
const EFFORT = flag('effort', '');
/** the bot's fast mode (where its model offers it) */
const FAST = argv.includes('--fast');
/** Quick turns: the bots start at low effort, in fast mode */
const QUICK = argv.includes('--quick');
const ONLY = flag('tasks', '').split(',').filter(Boolean);
const TIMEOUT_S = Number(flag('timeout', '420')) || 420;
const verbose = argv.includes('--verbose');

/* ------------------------------------------------------------------ windows that report what reached them */

interface Ev { t: number; ev: string; [k: string]: unknown }

class Reporter {
  events: Ev[] = [];
  push(e: Ev): void { this.events.push(e); }
  async wait(from: number, pass: (e: Ev) => boolean, ms: number): Promise<Ev | undefined> {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
      const hit = this.events.slice(from).find(pass);
      if (hit) return hit;
    }
    return undefined;
  }
}

function findBrowser(): string | undefined {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const places = os === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
    : os === 'win32' ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return places.find((p) => existsSync(p));
}

/** The tasks page in a browser window, with the server that hears what the page reports and tells it what to show. */
async function tasksPage(profile: string): Promise<{ page: Reporter; proc: ChildProcess; tell: (what: string) => void; stop: () => void }> {
  const browser = findBrowser();
  if (!browser) throw new Error('no browser: set CHROME_PATH');
  const page = new Reporter();
  const streams = new Set<ServerResponse>();
  const html = readFileSync(join(targets, 'tasks.html'));
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/ev') {
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString(); });
      req.on('end', () => { try { page.push(JSON.parse(body) as Ev); } catch { /* not ours */ } res.writeHead(204).end(); });
    } else if (req.url === '/cmd') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(':\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
    } else res.writeHead(200, { 'content-type': 'text/html' }).end(html);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  const proc = spawn(browser, [
    '--app=http://127.0.0.1:' + port + '/', '--user-data-dir=' + profile, '--window-position=20,40', '--window-size=1200,900',
    '--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility', '--disable-features=Translate', '--password-store=basic',
    ...(os === 'linux' ? ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] : []),
  ], { stdio: 'ignore' });
  return {
    page, proc,
    tell: (what) => { for (const s of streams) s.write('data: ' + what + '\n\n'); },
    stop: () => { proc.kill(); for (const s of streams) s.end(); server.close(); },
  };
}

/** The computer bench's native window (Linux: GTK), its events on stdout and its commands on stdin. */
function nativeWindow(): (Reporter & { proc: ChildProcess; send(line: string): void }) | undefined {
  if (os !== 'linux') return undefined;
  const r = new Reporter() as Reporter & { proc: ChildProcess; send(line: string): void };
  r.proc = spawn('python3', [join(targets, 'linux_target.py'), 'target', '1260', '120', '620', '460'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  r.proc.stdout!.setEncoding('utf8');
  r.proc.stdout!.on('data', (chunk: string) => {
    buf += chunk;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith('{')) try { r.push(JSON.parse(line) as Ev); } catch { /* not ours */ }
    }
  });
  r.send = (line) => { r.proc.stdin!.write(line + '\n'); };
  return r;
}

/* ------------------------------------------------------------------ the tasks */

const fileName = (n: number): string => 'report-' + String(n).padStart(3, '0') + '.pdf';
const WEB = 'On the screen, a Chrome window shows a page called "Bench Tasks".';
const NATIVE = 'On the screen there is an app window called "Bench Target".';

interface Task {
  where: 'web' | 'native';
  ask: string;
  /** what the page shows for this task ('folder'), else the page's start */
  show?: string;
  /** done, judged by what reached the window since the task began */
  done(events: Ev[]): boolean;
  /** something reached the window that the task didn't ask for */
  wrong?(e: Ev): boolean;
}

const TASKS: Record<string, Task> = {
  form: {
    where: 'web', ask: WEB + ' Fill in its form with the name Asha Rao, the email asha@example.com and the city Pune, then submit it. Tell me what the page says once it is saved.',
    done: (ev) => ev.some((e) => e.ev === 'saved' && e.name === 'Asha Rao' && e.email === 'asha@example.com' && e.city === 'Pune'),
  },
  search: {
    where: 'web', ask: WEB + ' Search it for "quarterly 3" and open the second result. Tell me when it is open.',
    done: (ev) => ev.some((e) => e.ev === 'result' && e.n === 2 && String(e.query).toLowerCase().includes('quarterly 3')),
    wrong: (e) => e.ev === 'result' && e.n !== 2,
  },
  file: {
    where: 'web', ask: WEB + ' Open the file ' + fileName(121) + ' from its list of files on the right. Tell me when it is open.',
    done: (ev) => ev.some((e) => e.ev === 'open' && e.n === 121),
    wrong: (e) => e.ev === 'open' && e.n !== 121,
  },
  folder: {
    where: 'web', show: 'folder', ask: WEB + ' It shows a folder of 400 reports. Open the file ' + fileName(337) + '. Tell me when it is open.',
    done: (ev) => ev.some((e) => e.ev === 'opened' && e.n === 337),
    wrong: (e) => e.ev === 'opened' && e.n !== 337,
  },
  errand: {
    where: 'web',
    ask: WEB + ' Do these three things on it: fill in its form with the name Ravi Menon, the email ravi@example.com and the city Kochi and submit it; search for "invoice 7" and open the first result; then open the file ' + fileName(64) + ' from its list of files. Tell me when all three are done.',
    done: (ev) => ev.some((e) => e.ev === 'saved' && e.name === 'Ravi Menon' && e.email === 'ravi@example.com' && e.city === 'Kochi')
      && ev.some((e) => e.ev === 'result' && e.n === 1 && String(e.query).toLowerCase().includes('invoice 7'))
      && ev.some((e) => e.ev === 'open' && e.n === 64),
  },
  switches: {
    where: 'web', show: 'settings', ask: WEB + ' It shows its settings. In Privacy and safety, Data sharing and personalization, turn off "Personalized ads" and "Personalize based on places you have been", and leave the other switches as they are. Tell me when both are off.',
    done: (ev) => ['Personalized ads', 'Personalize based on places you have been'].every((n) => ev.filter((e) => e.ev === 'switch' && e.name === n).at(-1)?.on === false),
    wrong: (e) => e.ev === 'switch' && e.name !== 'Personalized ads' && e.name !== 'Personalize based on places you have been',
  },
  archive: {
    where: 'web', show: 'settings', ask: WEB + ' It shows its settings. Go to Your account, then Download an archive of your data, and request an archive. Tell me when it is requested.',
    done: (ev) => ev.some((e) => e.ev === 'archive'),
  },
  type: {
    where: 'native', ask: NATIVE + ' Type "blue kite 42" into its text field, press Enter, then press its "Press" button once. Tell me when that is done.',
    done: (ev) => ev.some((e) => e.ev === 'text' && e.value === 'blue kite 42') && ev.some((e) => e.ev === 'enter') && ev.some((e) => e.ev === 'click'),
  },
  row: {
    where: 'native', ask: NATIVE + ' Press "Row 150" in its long list. Tell me when that is done.',
    done: (ev) => ev.some((e) => e.ev === 'row' && e.n === 150),
    wrong: (e) => e.ev === 'row' && e.n !== 150,
  },
};

/* ------------------------------------------------------------------ the run */

interface Part { type: string; title?: string; kind?: string; startedAt?: number; endedAt?: number; text?: string; computer?: unknown; status?: string }
interface Sample {
  task: string; round: number; ok: boolean; wrong: number; status: string; error?: string;
  wallMs: number; toolCalls: number; computerCalls: number; toolMs: number; modelMs: number; turns: number;
  context?: number; model?: string; tools: Record<string, number>;
  /** each tool call: its title, when it began (ms after the ask) and how long it took */
  trail: { title: string; at: number; ms: number }[];
  hops: Record<string, number>; driver: Record<string, { n: number; ms: number }>; calls: number;
  reply: string;
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'appubot-agent-bench-'));
  const logFile = join(root, 'core.log');
  const timings: CallTiming[] = [];
  const write = (level: string) => (msg: string, meta?: unknown): void => {
    if (msg.startsWith('computer call ') && meta && typeof meta === 'object') timings.push(meta as CallTiming);
    appendFileSync(logFile, new Date().toISOString() + ' ' + level + ' ' + msg + (meta === undefined ? '' : ' ' + JSON.stringify(meta)) + '\n');
    if (verbose && (level !== 'debug' || msg.startsWith('computer'))) console.log('    [' + level + '] ' + msg);
  };
  const log: Logger = { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') } as Logger;
  const bridgePath = resolve(desktop, '../../packages/mcp-bridge/dist/bridge.mjs');
  if (!existsSync(bridgePath)) throw new Error('build the bridge first: pnpm --filter @appubot/mcp-bridge build');
  const codec = sharpCodec();
  const core = createCore({
    paths: { dataDir: join(root, 'data'), botsRoot: join(root, 'bots'), filesDir: join(root, 'data', 'files'), logsDir: join(root, 'logs'), bridgePath },
    runtime: (hooks) => createAgentRuntime({ hooks, dataDir: join(root, 'runtime') }),
    imageCodec: codec,
    openExternal: () => undefined, openTerminal: () => undefined, nativeNotify: () => undefined,
    version: '0.0.0-bench', hostName: 'bench', log, validate: false, port: 0, host: '127.0.0.1', quiet: true,
    importCua: () => import('@trycua/cua-driver'),
    // nobody is at the keyboard
    systemIdleMs: () => 60_000,
  } as Parameters<typeof createCore>[0]);
  await core.start();
  const computer = core.services.computer;
  await computer.init();
  const status = computer.status();
  if (!status.available) throw new Error('no computer-use backend started');
  console.log('backend ' + status.backend + ', screen ' + JSON.stringify(status.screen) + ', log ' + logFile);

  const client = new GatewayClient({ baseUrl: 'http://127.0.0.1:' + core.gateway.port, token: core.ownerToken, device: { id: 'bench', name: 'agent bench', platform: 'desktop', appVersion: '0.0.0' }, WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket, callTimeoutMs: 120_000 });
  await new Promise<void>((done, fail) => { client.onState((s, e) => { if (s === 'connected') done(); if (s === 'unauthorized') fail(new Error('unauthorized ' + String(e))); }); client.connect(); });
  // the bot's steps on screen, as on an AppuBot Cloud computer, with no card to approve its first step
  await client.call('settings.update', { computer: { background: false, requireApprovalForFirstAction: false, ...(QUICK ? { quick: true } : {}) } } as never);
  client.on('permission.requested', (req: { id: string; options: { kind: string; optionId: string }[] }) => {
    const opt = req.options.find((o) => o.kind === 'allow_always') ?? req.options.find((o) => o.kind === 'allow_once') ?? req.options[0];
    if (opt) void client.call('permissions.respond', { id: req.id, optionId: opt.optionId } as never).catch(() => undefined);
  });
  const completed = new Map<string, { status: string; error?: string }>();
  client.on('message.completed', (p: { messageId: string; status: string; error?: string }) => { completed.set(p.messageId, p); });
  // a bot of its own for every task: a fresh agent session, with nothing remembered from the tasks before
  const newBot = async (name: string): Promise<{ id: string }> => await client.call('bots.create', {
    name, job: 'Works in the apps on this computer', providerId: AGENT, computerUse: true, modeId: 'bypassPermissions',
    ...(MODEL ? { modelId: MODEL } : {}), ...(EFFORT ? { effort: EFFORT } : {}), ...(FAST ? { fast: true } : {}),
  } as never) as { id: string };

  const wanted = Object.entries(TASKS).filter(([name]) => !ONLY.length || ONLY.includes(name));
  const web = wanted.some(([, t]) => t.where === 'web') ? await tasksPage(join(root, 'browser')) : undefined;
  const native = wanted.some(([, t]) => t.where === 'native') ? nativeWindow() : undefined;
  const stops = [() => web?.stop(), () => native?.proc.kill()];
  const samples: Sample[] = [];
  try {
    if (web && !(await web.page.wait(0, (e) => e.ev === 'ready', 30_000))) throw new Error('the tasks page did not load');
    if (native && !(await native.wait(0, (e) => e.ev === 'ready', 30_000))) throw new Error('the native window did not start');
    await sleep(1500);
    for (let round = 0; round < N; round++) {
      for (const [name, task] of wanted) {
        const page = task.where === 'web' ? web!.page : native!;
        // the window as it starts: the page's start (or its folder), the native window emptied and scrolled up
        if (task.where === 'web') {
          const from = page.events.length;
          web!.tell(task.show ?? 'reset');
          await page.wait(from, (e) => e.ev === (task.show ?? 'reset'), 3000);
        } else {
          const from = page.events.length;
          native!.send('reset');
          await page.wait(from, (e) => e.ev === 'reset', 3000);
        }
        await sleep(500);
        const from = page.events.length;
        const firstTiming = timings.length;
        const bot = await newBot('Bench ' + name + ' ' + (round + 1));
        const thread = await client.call('threads.create', { botId: bot.id } as never) as { id: string };
        const t0 = Date.now();
        const { agentMessageId } = await client.call('chat.send', { botId: bot.id, threadId: thread.id, text: task.ask } as never) as { agentMessageId: string };
        let end: { status: string; error?: string } | undefined;
        while (!(end = completed.get(agentMessageId)) && Date.now() - t0 < TIMEOUT_S * 1000) await sleep(100);
        const wallMs = Date.now() - t0;
        if (!end) { await client.call('chat.cancel', { threadId: thread.id } as never).catch(() => undefined); end = { status: 'timeout' }; }
        const got = await client.call('threads.get', { id: thread.id } as never) as { thread: Record<string, unknown>; messages: { id: string; parts: Part[] }[] };
        const msg = got.messages.find((m) => m.id === agentMessageId);
        const parts = msg?.parts ?? [];
        const calls = parts.filter((p) => p.type === 'tool_call');
        const toolMs = calls.reduce((s, p) => s + (p.endedAt && p.startedAt ? p.endedAt - p.startedAt : 0), 0);
        const tools: Record<string, number> = {};
        for (const p of calls) { const k = (p.title ?? 'tool').replace(/^mcp__\w+__/, '').split(/[\s(:]/)[0]!; tools[k] = (tools[k] ?? 0) + 1; }
        // a model's turn ends with its tool calls (those started together are one turn) or its answer
        let turns = 1;
        let lastEnd = -1;
        for (const p of [...calls].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))) {
          if ((p.startedAt ?? 0) >= lastEnd) turns++;
          lastEnd = Math.max(lastEnd, p.endedAt ?? p.startedAt ?? 0);
        }
        const mine = timings.slice(firstTiming);
        const hops: Record<string, number> = {};
        const driver: Record<string, { n: number; ms: number }> = {};
        for (const t of mine) {
          for (const [k, v] of Object.entries(t.hops)) hops[k] = (hops[k] ?? 0) + (v ?? 0);
          for (const [k, v] of Object.entries(t.calls)) { const d = (driver[k] ??= { n: 0, ms: 0 }); d.n += v.n; d.ms += v.ms; }
        }
        const events = page.events.slice(from);
        const ctx = JSON.stringify(got.thread).match(/"context":\{"used":(\d+)/);
        const model = JSON.stringify(got.thread).match(/"modelId":"([^"]+)"/);
        const reply = parts.filter((p) => p.type === 'text').map((p) => p.text ?? '').join('').trim();
        const s: Sample = {
          task: name, round, ok: task.done(events), wrong: events.filter((e) => task.wrong?.(e)).length, status: end.status, ...(end.error ? { error: end.error } : {}),
          wallMs, toolCalls: calls.length, computerCalls: calls.filter((p) => p.computer).length, toolMs, modelMs: Math.max(0, wallMs - toolMs), turns,
          ...(ctx ? { context: Number(ctx[1]) } : {}), ...(model ? { model: model[1] } : {}), tools,
          trail: calls.map((p) => ({ title: p.title ?? '', at: (p.startedAt ?? t0) - t0, ms: p.endedAt && p.startedAt ? p.endedAt - p.startedAt : 0 })), hops, driver, calls: mine.length, reply: reply.slice(-300),
        };
        samples.push(s);
        console.log((s.ok ? 'OK  ' : 'FAIL') + ' ' + name.padEnd(7) + ' ' + (wallMs / 1000).toFixed(1).padStart(6) + ' s · ' + s.turns + ' turns · ' + s.toolCalls + ' tool calls (' + Object.entries(tools).map(([k, v]) => k + ' ' + v).join(', ') + ') · tools ' + (toolMs / 1000).toFixed(1) + ' s · model ' + (s.modelMs / 1000).toFixed(1) + ' s' + (s.context ? ' · context ' + s.context : '') + (s.wrong ? ' · wrong ' + s.wrong : '') + (end.status !== 'complete' ? ' · ' + end.status : ''));
        if (verbose) console.log('      hops ' + JSON.stringify(hops) + '\n      reply: ' + s.reply.replace(/\s+/g, ' ').slice(0, 200));
      }
    }
  } finally {
    for (const stop of stops) try { stop(); } catch { /* gone */ }
    client.close();
    await core.stop().catch(() => undefined);
    codec.close();
  }
  const out = join(here, 'results');
  mkdirSync(out, { recursive: true });
  const file = join(out, label + '-' + os + '.json');
  writeFileSync(file, JSON.stringify({
    label, when: new Date().toISOString(), agent: AGENT, model: MODEL || '(agent default)', effort: EFFORT || '(default)', fast: FAST, quick: QUICK, n: N,
    machine: { platform: os, arch: arch(), release: release(), cpu: cpus()[0]?.model, cores: cpus().length }, backend: status.backend, samples,
  }, null, 1));
  console.log('results: ' + file + ' (core log ' + logFile + ')');
  if (!process.env.KEEP_BENCH_DIR) rmSync(join(root, 'browser'), { recursive: true, force: true });
}

main().then(() => process.exit(0), (e: unknown) => { console.error(e); process.exit(1); });
