/**
 * Computer-use benchmark: what one step of a bot costs on this computer, what a whole task costs, and how often
 * either goes wrong.
 *
 *   pnpm exec tsx bench/computer/run.mts <label> [--n 15] [--targets native,web] [--modes onscreen,background] [--only click,scroll,tasks] [--think 1000]
 *
 * It starts the app's core with the real computer-use backend and drives ComputerService the way a bot's tool calls
 * do (a look at a window, a click, typing, a key, a scroll, a batch), against bench windows that report what really
 * reached them (targets/). A second window stands for the person at the computer: it reports every time it loses the
 * keyboard focus, the real pointer moves or input meant for the bot's window lands in it.
 *
 * Per step it records the call's time, whether the input arrived (and how long after the call began), whether the
 * person's pointer moved or their window lost the focus, and the driver and helper calls the step made.
 *
 * Whole tasks ("tasks": fill a form and submit it, search and open a result, find a file in a long list, and in a
 * folder of 400 files whose list scrolls in a box of its own) are played
 * by a scripted bot from its first look at the window to the result on the page, each in the ways a bot can go about
 * it: one tool call per action, batched, and batched with the waiting done inside the batch (where the code under
 * test can). Per task it records the tool calls it took (each one is a turn of the model), their time, how much of it
 * was the driver's, and what went back to the model: characters of text, bytes and pixels of pictures. What a bot
 * would see is taken from what the bench windows report: something shows in a call's picture when it happened before
 * the call came back.
 *
 * Results go to results/<label>-<platform>.json, and the first run of each task (every tool result as the model
 * gets it) to results/<label>-<platform>-transcripts.json; report.mjs turns one or two results into tables, and
 * tokens.mjs counts a transcript's model tokens.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { arch, cpus, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import type { ComputerAction } from '@appubot/protocol';
import { createCore } from '../../src/main/core/app';
import { FakeRuntime } from '../../src/main/core/testing/fakeRuntime';
import { createHelperTransport, type HelperTransport } from '../../src/main/core/services/nativeHelper';
import { silentLogger, sleep } from '../../src/main/core/util';
import { renderAgentInstructions } from '../../src/main/core/services/bots';
import { play, startBridge, type ModelRun, type ToolBack } from './model.mts';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '../..');
const os = process.platform;

/* ------------------------------------------------------------------ arguments */

const argv = process.argv.slice(2);
const flag = (name: string, fallback: string): string => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1]! : fallback; };
const label = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'run';
const N = Math.max(1, Number(flag('n', '15')) || 15);
const TARGETS = flag('targets', 'native,web').split(',').filter(Boolean) as ('native' | 'web')[];
const MODES = flag('modes', 'onscreen,background').split(',').filter(Boolean) as ('onscreen' | 'background')[];
const ONLY = flag('only', '').split(',').filter(Boolean);
const verbose = argv.includes('--verbose');
/** with --verbose: what the window settle saw, when a page is counted as shown or covered, and what is on top as each part starts */
const diag = argv.includes('--diag');
/** smaller pictures after a step to try clicks by point on (--follow-dims 1024,800,640; none by default) */
const FOLLOW_DIMS = flag('follow-dims', '').split(',').map(Number).filter((n) => n >= 200);
/** a bot's own time between two tool calls of a task (ms): a model takes seconds; the apps get this long, as with a real bot */
const THINK = Math.max(0, Number(flag('think', '1000')) || 0);
/** a real model plays every task too (model.mts), e.g. --model claude-haiku-5-5; it needs ANTHROPIC_API_KEY */
const MODEL = flag('model', '');
/** the most requests the model gets for one task */
const MODEL_TURNS = Math.max(1, Number(flag('model-turns', '14')) || 14);
/** only these ways of playing a task (steps, batch, waits, model); all of them when empty */
const ONLY_WAYS = flag('ways', '').split(',').filter(Boolean);

/* ------------------------------------------------------------------ bench windows */

interface Ev { t: number; ev: string; [k: string]: unknown }

/** Something that reports what reached it: a bench window's process, or the bench page. */
class Reporter {
  events: Ev[] = [];
  private waiters = new Set<() => void>();
  push(e: Ev): void {
    this.events.push(e);
    for (const w of this.waiters) w();
  }
  /** The first event from index `from` on that passes, waiting up to `ms` for it. */
  async wait(from: number, pass: (e: Ev) => boolean, ms: number): Promise<Ev | undefined> {
    const end = Date.now() + ms;
    for (;;) {
      const hit = this.events.slice(from).find(pass);
      if (hit) return hit;
      const left = end - Date.now();
      if (left <= 0) return undefined;
      await new Promise<void>((done) => {
        const wake = (): void => { clearTimeout(timer); this.waiters.delete(wake); done(); };
        const timer = setTimeout(wake, left);
        this.waiters.add(wake);
      });
    }
  }
}

class WindowProcess extends Reporter {
  readonly proc: ChildProcess;
  constructor(command: string, args: string[]) {
    super();
    this.proc = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    this.proc.stdout!.setEncoding('utf8');
    this.proc.stdout!.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        try { this.push(JSON.parse(line) as Ev); } catch { /* not ours */ }
      }
    });
  }
  send(line: string): void { this.proc.stdin!.write(`${line}\n`); }
  stop(): void { this.proc.stdin?.end(); this.proc.kill(); }
}

/** The bench window's place (the bot's), and the person's window, which covers it whole. */
const TARGET_AT = { x: 60, y: 90, w: 620, h: 460 };
const USER_AT = { x: 30, y: 50, w: 900, h: 640 };
/**
 * The tasks page's window: as big as a browser window people work in where the screen has the room (its picture is
 * then bigger than the one a bot gets after a step, see FOLLOW_DIM), and the person's window still covers it. Set
 * once the screen's size is known.
 */
const TASKS_AT = { x: 50, y: 70, w: 620, h: 460 };
/** where the person's pointer rests: on their own window */
const PARK = { get x(): number { return USER_AT.x + USER_AT.w - 70; }, get y(): number { return USER_AT.y + USER_AT.h - 70; } };

function nativeWindow(role: 'target' | 'user'): WindowProcess {
  const at = role === 'target' ? TARGET_AT : USER_AT;
  const place = [role, at.x, at.y, at.w, at.h].map(String);
  if (os === 'linux') return new WindowProcess('python3', [join(here, 'targets/linux_target.py'), ...place]);
  if (os === 'win32') return new WindowProcess('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'targets/win_target.ps1'), ...place]);
  // an app bundle, as real apps are (macOS treats a bare executable's windows differently when activating them)
  const src = join(here, 'targets/mac_target.swift');
  const contents = join(here, 'targets/.build/Bench.app/Contents');
  const bin = join(contents, 'MacOS/Bench');
  if (!existsSync(bin) || statSync(bin).mtimeMs < statSync(src).mtimeMs) {
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.appubot.bench</string>
<key>CFBundleName</key><string>Bench</string>
<key>CFBundleExecutable</key><string>Bench</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
`);
    const built = spawnSync('swiftc', ['-O', src, '-o', bin], { stdio: 'inherit' });
    if (built.status !== 0) throw new Error('could not build the macOS bench window (swiftc)');
  }
  return new WindowProcess(bin, place);
}

function findBrowser(): string | undefined {
  const named = process.env.CHROME_PATH;
  if (named) return named;
  const places = os === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
    : os === 'win32'
      ? ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return places.find((p) => existsSync(p));
}

/** The bench page in a browser window of its own, with a small server that hears what the page reports. */
async function webWindow(profile: string, file = 'page.html', place = TARGET_AT): Promise<{ page: Reporter; proc: ChildProcess; reset: () => void; tell: (what: string) => void; stop: () => void } | undefined> {
  const browser = findBrowser();
  if (!browser) return undefined;
  const page = new Reporter();
  const streams = new Set<ServerResponse>();
  const html = readFileSync(join(here, 'targets', file));
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/ev') {
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString(); });
      req.on('end', () => {
        try {
          const e = JSON.parse(body) as Ev;
          page.push(e);
          if (diag && (e.ev === 'vis' || (e.ev === 'ready' && e.vis))) console.log(`  [${file}: ${String(e.state ?? e.vis)} at ${new Date(e.t).toISOString()}]`);
        } catch { /* ignore */ }
        res.writeHead(204).end();
      });
    } else if (req.url === '/cmd') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(':\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
    } else {
      res.writeHead(200, { 'content-type': 'text/html' }).end(html);
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  const proc = spawn(browser, [
    `--app=http://127.0.0.1:${port}/`, `--user-data-dir=${profile}`, `--window-position=${place.x},${place.y}`, `--window-size=${place.w},${place.h}`,
    '--no-first-run', '--no-default-browser-check', '--force-renderer-accessibility', '--disable-features=Translate', '--password-store=basic',
    ...(os === 'linux' ? ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] : []),
  ], { stdio: 'ignore' });
  return {
    page, proc,
    reset: () => { for (const s of streams) s.write('data: reset\n\n'); },
    tell: (what) => { for (const s of streams) s.write(`data: ${what}\n\n`); },
    stop: () => { proc.kill(); for (const s of streams) s.end(); server.close(); },
  };
}

/* ------------------------------------------------------------------ the core, with its calls counted */

interface Call { name: string; ms: number; note?: string }
const calls: Call[] = [];
type Driver = { callTool(name: string, json: string): Promise<{ text: string; isError: boolean; structuredJson?: string }>; shutdown(): Promise<void> };
let raw: Driver | undefined;

async function importCua(): Promise<unknown> {
  const mod = (await import('@trycua/cua-driver')) as unknown as { CuaDriver: { create(o: unknown): Driver } };
  return {
    CuaDriver: {
      create: (o: unknown) => {
        const driver = mod.CuaDriver.create(o);
        raw = driver;
        return {
          callTool: async (name: string, json: string) => {
            const t = performance.now();
            try { return await driver.callTool(name, json); } finally { calls.push({ name, ms: performance.now() - t }); }
          },
          shutdown: () => driver.shutdown(),
        };
      },
    },
  };
}

function countedHelper(path: string): HelperTransport | null {
  const h = createHelperTransport(path, silentLogger);
  if (!h) return null;
  return {
    request: async <T,>(cmd: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> => {
      const t = performance.now();
      let reply: unknown;
      try { reply = await h.request<T>(cmd, params, timeoutMs); return reply as T; } finally {
        const r = reply as { changed?: boolean; settled?: boolean } | undefined;
        calls.push({ name: `helper:${cmd}`, ms: performance.now() - t, ...(diag && cmd === 'window_settle' ? { note: !r ? 'failed' : r.settled ? 'settled' : r.changed ? 'still changing' : 'unchanged' } : {}) });
      }
    },
    onEvent: (fn) => h.onEvent(fn),
    close: () => h.close(),
  };
}

/** A driver call of the bench's own (finding windows, putting the person's window back): never counted. */
async function probe<T>(name: string, args: Record<string, unknown> = {}): Promise<T | undefined> {
  const r = await raw!.callTool(name, JSON.stringify(args));
  try { return r.structuredJson ? (JSON.parse(r.structuredJson) as T) : undefined; } catch { return undefined; }
}

interface Win { pid: number; window_id: number; title?: string; app_name?: string }
async function findWindow(pid: number | undefined, title: string, tries = 80): Promise<Win> {
  for (let i = 0; i < tries; i++) {
    const all = (await probe<{ windows?: Win[] }>('list_windows', {}))?.windows ?? [];
    const hit = all.find((w) => (w.title ?? '').includes(title)) ?? (pid ? all.find((w) => w.pid === pid) : undefined);
    if (hit) return hit;
    await sleep(250);
  }
  throw new Error(`no window "${title}" came up`);
}

/* ------------------------------------------------------------------ pictures */

/** Does a PNG show the bench window's magenta band? (Is the picture the bot got really of its window?) */
function showsBand(base64: string): boolean | undefined {
  try {
    const png = Buffer.from(base64, 'base64');
    if (png.readUInt32BE(0) !== 0x89504e47) return undefined;
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    const depth = png[24];
    const channels = ({ 2: 3, 6: 4 } as Record<number, number>)[png[25]!];
    if (depth !== 8 || !channels) return undefined;
    const data: Buffer[] = [];
    for (let at = 8; at < png.length;) {
      const size = png.readUInt32BE(at);
      if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + size));
      at += 12 + size;
    }
    const packed = inflateSync(Buffer.concat(data));
    const stride = width * channels;
    let prev = Buffer.alloc(stride);
    // the band is near the top: the upper third is enough
    for (let y = 0; y < Math.min(height, Math.ceil(height / 3)); y++) {
      const start = y * (stride + 1);
      const filter = packed[start]!;
      const row = Buffer.from(packed.subarray(start + 1, start + 1 + stride));
      for (let i = 0; i < stride; i++) {
        const a = i >= channels ? row[i - channels]! : 0;
        const b = prev[i]!;
        const c = i >= channels ? prev[i - channels]! : 0;
        const p = a + b - c;
        const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
        row[i] = (row[i]! + (filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? paeth : 0)) & 255;
      }
      let run = 0;
      for (let x = 0; x < width; x += 4) {
        const at = x * channels;
        run = row[at]! > 200 && row[at + 1]! < 90 && row[at + 2]! > 200 ? run + 1 : 0;
        if (run >= 12) return true;
      }
      prev = row;
    }
    return false;
  } catch { return undefined; }
}

/* ------------------------------------------------------------------ measuring */

interface Sample {
  ms: number; ok: boolean; arrivedMs?: number; pointerMoved: boolean; focusLost: boolean; stray: boolean; calls: Call[]; error?: string;
  /** a look only: does the picture show the bot's own window? */
  picture?: boolean;
  /** a click on a field that sent nothing until there was something to type, which then went into that field */
  held?: boolean;
}
interface Row { target: string; mode: string; action: string; samples: Sample[]; /** the sizes of the pictures a row is about */ note?: string }

/** What a tool call gives back, as the model gets it. */
interface Result { ok: boolean; text?: string; frame?: { data: string; mimeType: string; width: number; height: number } }
/** One tool call of a task: a turn of the model. */
interface Trip { tool: string; ms: number; driverMs: number; ok: boolean; chars: number; imageBytes: number; pixels: number; calls: Call[]; error?: string }
interface TaskSample {
  ok: boolean; error?: string; trips: Trip[]; pointerMoved: boolean; focusLost: boolean; stray: boolean;
  /** a real model's run: its requests and tokens, the time from its first request to its last answer, and to the moment the task was done */
  model?: ModelRun & { wallMs: number; doneMs?: number };
}
/**
 * How a bot goes about a task: a tool call per action, its actions batched, or batched with the waiting in the batch;
 * 'looks': a call per action, with a look at the window's elements after each scroll (computer_window with changes:
 * true, which code without that option answers with the whole list); 'model': a real model plays it.
 */
type Way = 'steps' | 'batch' | 'waits' | 'looks' | 'model';
const WAYS: Record<Way, string> = { steps: 'one call per action', batch: 'batched', waits: 'batched, waiting in the batch', looks: 'one call per action, looking again after each scroll', model: 'a real model' };
interface TaskRow { target: string; mode: string; task: string; way: Way; samples: TaskSample[] }
/** A step as a bot's tool call names it (the window is added when it is sent). */
type Step = Partial<ComputerAction> & { type: ComputerAction['type'] };
const S = {
  type: (label: string, text: string): Step => ({ type: 'type', label, text }),
  key: (key: string): Step => ({ type: 'key', key }),
  click: (label: string): Step => ({ type: 'click', label, detail: JSON.stringify({ button: 'left', count: 1, modifiers: [] }) }),
  scroll: (label: string, direction: 'up' | 'down', amount: number): Step => ({ type: 'scroll', label, detail: JSON.stringify({ direction, amount }) }),
  wait: (ms: number): Step => ({ type: 'wait', detail: String(ms) }),
  /** wait in the batch until something shows (computer_batch's wait_for) */
  waitFor: (until: { label?: string; text?: string }, ms = 5000): Step => ({ type: 'wait', detail: JSON.stringify({ ms, until }) }),
  /** scroll in the batch until a row shows (computer_batch's scroll_to) */
  scrollTo: (label: string): Step => ({ type: 'scroll', detail: JSON.stringify({ until: { label } }) }),
};
/** the tasks page's file names */
const fileName = (n: number): string => `report-${String(n).padStart(3, '0')}.pdf`;

const stats = (values: number[]): { median: number; p95: number } => {
  const s = [...values].sort((a, b) => a - b);
  const pick = (q: number): number => (s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]! : NaN);
  return { median: Math.round(pick(0.5)), p95: Math.round(pick(0.95)) };
};
const share = (n: number, of: number): string => (of ? `${Math.round((100 * n) / of)}%` : '-');

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'appubot-computer-bench-'));
  const helperPath = resolve(desktop, '../../native/appubot-helper/.build/release/appubot-helper');
  const helper = os === 'darwin' ? countedHelper(helperPath) : null;
  const core = createCore({
    paths: { dataDir: join(root, 'data'), botsRoot: join(root, 'bots'), filesDir: join(root, 'data', 'files'), logsDir: join(root, 'logs'), bridgePath: '/nonexistent/bridge.mjs' },
    runtime: (hooks) => new FakeRuntime(hooks),
    openExternal: () => undefined, openTerminal: () => undefined, nativeNotify: () => undefined,
    version: '0.0.0-bench', hostName: 'bench', log: silentLogger, validate: false, port: 0, host: '127.0.0.1', quiet: true,
    importCua, helperTransport: () => helper,
    // nobody is at the keyboard: a step that needs the front never waits for the person to pause
    systemIdleMs: () => 60_000,
  });
  await core.start();
  const computer = core.services.computer;
  await computer.init();
  const status = computer.status();
  if (!status.available) throw new Error('no computer-use backend started on this computer');
  console.log(`backend ${status.backend}, permissions ${JSON.stringify(status.permissions)}, screen ${JSON.stringify(status.screen)}`);
  const THREAD = 'thr_bench';
  // a real model as the bot: the MCP bridge an agent would start, on this core's gateway, and the instructions a bot gets
  if (MODEL && !process.env.ANTHROPIC_API_KEY) throw new Error('--model needs ANTHROPIC_API_KEY');
  const bridge = MODEL ? await startBridge({
    bridge: resolve(desktop, '../../packages/mcp-bridge/src/bridge.ts'), port: core.ctx.gateway.port,
    token: core.ctx.auth.issueAgentToken({ threadId: THREAD, botId: 'bot_bench' }), threadId: THREAD,
    log: verbose ? (line) => console.log(`    bridge: ${line}`) : undefined,
  }) : null;
  const instructions = MODEL ? renderAgentInstructions({ id: 'bot_bench', name: 'Bench', job: 'Work in the apps on this computer', instructions: '', workspace: join(root, 'bots', 'bench'), computerUse: true } as Parameters<typeof renderAgentInstructions>[0]) : '';
  if (bridge) console.log(`model ${MODEL}: ${bridge.tools.length} computer tools from the bridge, instructions of ${instructions.length} chars`);
  const wantTasks = !ONLY.length || ONLY.includes('tasks');
  /** rows of single steps are wanted too (not only whole tasks) */
  const wantSteps = !ONLY.length || ONLY.some((o) => o !== 'tasks');
  // the tasks page's window, and the person's over it, as big as this screen has the room for
  if (wantTasks && status.screen) {
    TASKS_AT.w = Math.max(TASKS_AT.w, Math.min(1500, status.screen.width - 160));
    TASKS_AT.h = Math.max(TASKS_AT.h, Math.min(900, status.screen.height - 200));
    USER_AT.w = Math.max(USER_AT.w, TASKS_AT.x + TASKS_AT.w + 30 - USER_AT.x);
    USER_AT.h = Math.max(USER_AT.h, TASKS_AT.y + TASKS_AT.h + 30 - USER_AT.y);
  }
  /** can the code under test wait inside a batch and say only what changed (computerView.ts)? */
  const waitsInBatch = 'followDim' in computer;
  const taskRows: TaskRow[] = [];
  /** every run of a real model: its tool calls with their arguments, and what it said last */
  const modelLog: { target: string; mode: string; task: string; round: number; ok: boolean; error?: string; requests: number; ended: string; said: string; calls: ModelRun['calls'] }[] = [];
  const transcripts: { target: string; task: string; way: Way; trips: { tool: string; text: string; image?: { mimeType: string; width: number; height: number; data: string } }[] }[] = [];

  const user = nativeWindow('user');
  const stops: (() => void)[] = [() => user.stop()];
  const rows: Row[] = [];
  try {
    if (!(await user.wait(0, (e) => e.ev === 'ready', 30_000))) throw new Error("the person's bench window did not start");
    const userWin = await findWindow(user.proc.pid, 'Bench User');
    // macOS: until the first click a mouse makes in a session, a click posted to a covered browser window makes the
    // browser count its page as shown again, and the page draws; after it, the page stays hidden and doesn't. A
    // person's Mac has had that click, a fresh runner hasn't (and an earlier pass's would carry into this one), so
    // every pass makes one on the person's window before it measures anything.
    if (os === 'darwin') {
      const from = user.events.length;
      user.send(`hid ${PARK.x} ${PARK.y}`);
      if (!(await user.wait(from, (e) => e.ev === 'hid', 3000))) throw new Error('the person\'s window made no click');
    }

    /** Background mode's start: the person's window in front with the focus, their pointer resting on it. */
    const userInFront = async (): Promise<void> => {
      const focused = (): boolean => user.events.findLast((e) => e.ev === 'focus')?.on === true;
      const from = user.events.length;
      // it raises itself (it may be focused and still under the bot's window); the driver only when that is refused
      user.send('front');
      if (!focused() && !(await user.wait(from, (e) => e.ev === 'focus' && e.on === true, 400))) {
        await probe('bring_to_front', { pid: userWin.pid, window_id: userWin.window_id });
        await user.wait(from, (e) => e.ev === 'focus' && e.on === true, 2000);
      }
      user.send(`park ${PARK.x} ${PARK.y}`);
      await sleep(80);
    };
    /** --diag on macOS: says when the window server's left button changes between held and let go, after the step named */
    let held: string | undefined;
    const watchButton = async (after: string): Promise<void> => {
      if (!diag || os !== 'darwin') return;
      const from = user.events.length;
      user.send('buttons');
      const e = await user.wait(from, (x) => x.ev === 'buttons', 1000);
      const now = e ? `hid ${e.hid ? 'down' : 'up'}, session ${e.session ? 'down' : 'up'}, pressed ${String(e.pressed)}` : 'no answer';
      if (now !== held) console.log(`  [left button: ${now}, after ${after}]`);
      held = now;
    };

    // the web page's steps and its whole tasks have a window each (the tasks page is another, bigger one)
    const windows = TARGETS.flatMap((kind) => [...(wantSteps || (wantTasks && kind === 'native') ? [{ kind, tasksPage: false }] : []), ...(wantTasks && kind === 'web' ? [{ kind, tasksPage: true }] : [])]);
    for (const { kind, tasksPage } of windows) {
      let page: Reporter;
      let reset: () => void;
      /** tells the tasks page to show another of its parts (the folder) for the task about to start */
      let tell: (what: string) => void = () => undefined;
      let pid: number | undefined;
      let title: string;
      if (kind === 'native') {
        const w = nativeWindow('target');
        stops.push(() => w.stop());
        page = w; reset = () => w.send('reset'); pid = w.proc.pid; title = 'Bench Target';
      } else {
        const w = tasksPage ? await webWindow(join(root, 'browser-tasks'), 'tasks.html', TASKS_AT) : await webWindow(join(root, 'browser'));
        if (!w) { console.log('no browser found (CHROME_PATH): skipping the web page'); continue; }
        stops.push(w.stop);
        page = w.page; reset = w.reset; tell = w.tell; pid = undefined; title = tasksPage ? 'Bench Tasks' : 'Bench Page';
      }
      if (!(await page.wait(0, (e) => e.ev === 'ready', 60_000))) throw new Error(`the ${kind} bench window did not start`);
      const win = await findWindow(pid, title);
      const at = { pid: win.pid, windowId: win.window_id };
      console.log(`${kind}${tasksPage ? ' (tasks page)' : ''}: pid ${at.pid}, window ${at.windowId}`);
      /** the tasks page's row height, and how much of its list shows */
      const ready = page.events.find((e) => e.ev === 'ready');

      for (const mode of MODES) {
        core.services.settings.update({ computer: { ...core.services.settings.get().computer, enabled: true, background: mode === 'background', liveView: false, agentCursor: false } });
        const row = (action: string): Row => { const r: Row = { target: kind, mode, action, samples: [] }; rows.push(r); return r; };
        const wanted = (action: string): boolean => !tasksPage && (!ONLY.length || ONLY.includes(action));

        /** One measured call: `run` is the bot's tool call, `arrived` what the bench window must report for it. */
        const measure = async (into: Row, run: () => Promise<Result>, arrived?: (e: Ev) => boolean, also?: (e: Ev) => boolean, never?: (e: Ev) => boolean): Promise<void> => {
          if (mode === 'background') await userInFront();
          const fromUser = user.events.length;
          const fromPage = page.events.length;
          calls.length = 0;
          const t0 = Date.now();
          const p0 = performance.now();
          let r: Result;
          try { r = await run(); } catch (e) { r = { ok: false, text: String(e) }; }
          const ms = performance.now() - p0;
          const made = [...calls];
          const hit = arrived ? await page.wait(fromPage, arrived, 1500) : undefined;
          const second = also ? await page.wait(fromPage, also, 1500) : undefined;
          // the person's window reports on a 4 ms timer: let its last readings in
          await sleep(40);
          const seen = user.events.slice(fromUser);
          const wrong = never ? page.events.slice(fromPage).find(never) : undefined;
          const ok = r.ok && (!arrived || !!hit) && (!also || !!second) && !wrong;
          const sample: Sample = {
            ms, ok, calls: made,
            ...(hit ? { arrivedMs: Math.max(0, Math.round(hit.t - t0)) } : {}),
            pointerMoved: seen.some((e) => e.ev === 'cursor'),
            focusLost: seen.some((e) => e.ev === 'focus' && e.on === false),
            stray: seen.some((e) => e.ev === 'stray'),
            ...(ok ? {} : { error: (!r.ok ? r.text ?? 'failed' : wrong ? `it did something else: "${wrong.ev}" reached the window` : 'the input never arrived').slice(0, 300) }),
            ...(into.action === 'look' && r.frame?.mimeType === 'image/png' ? { picture: showsBand(r.frame.data) } : {}),
          };
          into.samples.push(sample);
          if (verbose) {
            console.log(`  ${into.action} ${Math.round(ms)}ms ${sample.ok ? 'ok' : `FAILED ${sample.error}`}${sample.pointerMoved ? ' pointer-moved' : ''}${sample.focusLost ? ' focus-lost' : ''}${sample.stray ? ' stray-input' : ''} [${made.map((c) => `${c.name} ${Math.round(c.ms)}${c.note ? ` ${c.note}` : ''}`).join(', ')}]`);
            // a slow or failed step: which windows were on top when it ended
            if (!sample.ok || ms > 1500) {
              const top = ((await probe<{ windows?: (Win & { z_index?: number; layer?: number })[] }>('list_windows', { on_screen_only: true }))?.windows ?? [])
                .sort((a, b) => (b.z_index ?? 0) - (a.z_index ?? 0)).slice(0, 4);
              console.log(`    on top: ${top.map((w) => `${w.app_name ?? '?'} "${w.title ?? ''}" pid ${w.pid} layer ${w.layer ?? '?'} z ${w.z_index ?? '?'}`).join(' | ')}`);
            }
          }
          await watchButton(into.action);
        };

        const look = (): Promise<Result> => computer.act({ type: 'window', ...at }, THREAD);
        /** A fresh start: the fields empty and the list at its top. */
        const cleared = async (): Promise<void> => {
          const from = page.events.length;
          reset();
          await page.wait(from, (e) => e.ev === 'reset', 3000);
          await sleep(60);
          // Windows: a browser doesn't redraw a page behind other windows, and its list of elements keeps the rows
          // where they were before the reset (a step would aim at a row that is no longer there). The look waits
          // until the list has the rows back at the top; a page that stays behind gets shown once for it (the person
          // takes the front again before the step is measured).
          for (let i = 0; kind === 'web' && os === 'win32' && i < 15; i++) {
            const st = await probe<{ screenshot_height?: number; elements?: { label?: string; screenshot_frame?: { y: number; h: number } }[] }>('get_window_state', { pid: at.pid, window_id: at.windowId, tree_format: 'elements', max_elements: 300 });
            const row = st?.elements?.find((e) => e.label === (tasksPage ? fileName(3) : 'Row 3'))?.screenshot_frame;
            if (row && row.y >= 0 && row.y + row.h <= (st?.screenshot_height ?? 0)) break;
            if (i === 1) await probe('bring_to_front', { pid: at.pid, window_id: at.windowId });
            await sleep(200);
          }
        };
        /** A fresh start for a step: that, and the bot's look at the window. */
        const fresh = async (): Promise<void> => {
          await cleared();
          const r = await look();
          if (!r.ok) throw new Error(`could not look at the ${kind} bench window: ${r.text}`);
        };
        const act = (a: Partial<ComputerAction> & { type: ComputerAction['type'] }) => () => computer.act({ ...at, ...a } as ComputerAction, THREAD);

        console.log(`${kind}${tasksPage ? ' (tasks page)' : ''} / ${mode}`);
        if (diag) {
          const top = ((await probe<{ windows?: (Win & { z_index?: number; layer?: number })[] }>('list_windows', { on_screen_only: true }))?.windows ?? [])
            .sort((a, b) => (b.z_index ?? 0) - (a.z_index ?? 0)).slice(0, 8);
          const vis = page.events.findLast((e) => e.ev === 'vis' || e.ev === 'ready');
          console.log(`  [${new Date().toISOString()}${kind === 'web' ? `, the page ${String(vis?.state ?? vis?.vis)}` : ''}; on top: ${top.map((w) => `${w.app_name ?? '?'} "${w.title ?? ''}" pid ${w.pid} layer ${w.layer ?? '?'}`).join(' | ')}]`);
          held = undefined;
          await watchButton('the start of this part');
        }
        await fresh();
        if (wanted('look')) { const r = row('look'); for (let i = 0; i < N; i++) await measure(r, look); }
        if (wanted('screenshot') && kind === TARGETS[0]) { const r = row('screenshot'); for (let i = 0; i < N; i++) await measure(r, () => computer.act({ type: 'screenshot' }, THREAD)); }
        if (wanted('click')) {
          const r = row('click');
          for (let i = 0; i < N; i++) { await fresh(); await measure(r, act({ type: 'click', label: 'Press' }), (e) => e.ev === 'click'); }
        }
        if (wanted('type')) {
          const field = row('click a field');
          const typed = row('type');
          const key = row('key');
          for (let i = 0; i < N; i++) {
            const text = `bench ${i} quick fox`;
            await fresh();
            // a click on a field gives it the keyboard; it must not act like Enter
            await measure(field, act({ type: 'click', label: 'Field' }), (e) => e.ev === 'field' && e.on === true, undefined, (e) => e.ev === 'enter');
            await measure(typed, act({ type: 'type', text }), (e) => e.ev === 'text' && e.value === text);
            // Behind the person's windows a field can't be handed the keyboard without taking it from them, so a
            // backend may hold the click back until there is something to type: it counts by where the typing went.
            const clicked = field.samples.at(-1)!;
            if (mode === 'background' && !clicked.ok && clicked.error === 'the input never arrived' && typed.samples.at(-1)!.ok) {
              clicked.ok = true;
              clicked.held = true;
              delete clicked.error;
              if (verbose) console.log('  click a field: held until the typing, which went into the field');
            }
            await measure(key, act({ type: 'key', key: 'enter' }), (e) => e.ev === 'enter');
          }
        }
        if (wanted('type into')) {
          const r = row('type into a named field');
          for (let i = 0; i < N; i++) {
            const text = `named ${i} lazy dog`;
            await fresh();
            await measure(r, act({ type: 'type', label: 'Field', text }), (e) => e.ev === 'text' && e.value === text);
          }
        }
        if (wanted('scroll')) {
          const r = row('scroll');
          for (let i = 0; i < N; i++) {
            await fresh();
            await measure(r, act({ type: 'scroll', label: 'Row 3', detail: JSON.stringify({ direction: 'down', amount: 5 }) }), (e) => e.ev === 'scroll' && Number(e.pos) > 0);
            // as a bot does next: a look at what it scrolled to
            await look().catch(() => undefined);
          }
        }
        if (wanted('scroll') && waitsInBatch) {
          // a batch of one scroll to a row, with nothing after it: the read that found the row is the look at the end
          const r = row('batch: scroll to a row, look');
          for (let i = 0; i < N; i++) {
            await fresh();
            await measure(r, () => computer.batch([{ type: 'scroll', ...at, detail: JSON.stringify({ until: { label: 'Row 150' } }) }], 'auto', THREAD), (e) => e.ev === 'scroll' && Number(e.pos) > 0);
          }
        }
        if (wanted('batch')) {
          const r = row('batch: click, type, Enter, look');
          for (let i = 0; i < N; i++) {
            const text = `batch ${i} brown`;
            await fresh();
            await measure(r, () => computer.batch([{ type: 'click', ...at, label: 'Field' }, { type: 'type', text }, { type: 'key', key: 'enter' }], 'window', THREAD),
              (e) => e.ev === 'text' && e.value === text, (e) => e.ev === 'enter');
          }
        }

        /* ---- a point of a smaller picture: x/y a bot reads off the picture a step gave must land on that point ---- */

        /** Where an element is in the window's picture, as shares of its width and height (the driver's own reading). */
        const shareOf = async (label: string): Promise<{ x: number; y: number } | undefined> => {
          const st = await probe<{ screenshot_width?: number; screenshot_height?: number; elements?: { label?: string; screenshot_frame?: { x: number; y: number; w: number; h: number } }[] }>('get_window_state', { pid: at.pid, window_id: at.windowId, tree_format: 'elements', max_elements: 300 });
          const f = st?.elements?.find((e) => e.label === label)?.screenshot_frame;
          return f && st?.screenshot_width && st.screenshot_height ? { x: (f.x + f.w / 2) / st.screenshot_width, y: (f.y + f.h / 2) / st.screenshot_height } : undefined;
        };
        /** One such click: the bot looks, a step gives it a picture (maybe a smaller one), and it clicks a point of that. */
        const clickInPicture = async (into: Row, label: string, step: () => Promise<Result>, arrived: (e: Ev) => boolean, never: (e: Ev) => boolean): Promise<void> => {
          await cleared();
          // before the bot's look: the bot's is the driver's newest reading of the window, as it is for a real bot
          const share = await shareOf(label);
          const first = await look();
          const after = await step();
          // a step that changed nothing to see sends no picture again: the bot's newest one is still its look's
          const picture = after.frame ?? first.frame;
          if (!share || !picture) { into.samples.push({ ms: 0, ok: false, pointerMoved: false, focusLost: false, stray: false, calls: [], error: !share ? `the driver lists no "${label}"` : `the bot got no picture: ${first.text ?? ''}`.slice(0, 300) }); return; }
          into.note = `look ${first.frame?.width}x${first.frame?.height}, after the step ${after.frame ? `${after.frame.width}x${after.frame.height}` : 'no new picture'}`;
          await measure(into, act({ type: 'click', x: Math.round(share.x * picture.width), y: Math.round(share.y * picture.height) }), arrived, undefined, never);
        };
        if (tasksPage && (!ONLY.length || ONLY.includes('pixels'))) {
          // a row among its neighbours, 28 px high: a point a few pixels off opens another file
          const opened = (e: Ev): boolean => e.ev === 'open' && e.n === 5;
          const other = (e: Ev): boolean => e.ev === 'open' && e.n !== 5;
          const r = row('click a point of the picture a step gave');
          for (let i = 0; i < N; i++) await clickInPicture(r, fileName(5), act({ type: 'click', label: 'Name' }), opened, other);
          // the same with the picture after a step made smaller still: where x/y read off it stop landing on the row
          for (const dim of FOLLOW_DIMS) {
            const s = row(`click a point of the picture a step gave, ${dim} px`);
            (computer as unknown as { followDim: number | null }).followDim = dim;
            try { for (let i = 0; i < N; i++) await clickInPicture(s, fileName(5), act({ type: 'click', label: 'Name' }), opened, other); }
            finally { (computer as unknown as { followDim: number | null }).followDim = null; }
          }
          if (waitsInBatch) {
            const b = row('click a point of the picture a batch gave');
            for (let i = 0; i < N; i++) await clickInPicture(b, fileName(5), () => (computer.batch as unknown as (s: ComputerAction[], l: string, t: string) => Promise<Result>)([{ type: 'click', ...at, label: 'Name' }], 'auto', THREAD), opened, other);
          }
        }
        if (!tasksPage && waitsInBatch && (!ONLY.length || ONLY.includes('pixels'))) {
          // the bench window is small, so its pictures are never made smaller by themselves: here they are, to try the same on a native window
          const r = row('click a point of a picture made smaller');
          (computer as unknown as { followDim: number | null }).followDim = 400;
          try { for (let i = 0; i < N; i++) await clickInPicture(r, 'Press', act({ type: 'click', label: 'Field' }), (e) => e.ev === 'click', (e) => e.ev === 'row'); }
          finally { (computer as unknown as { followDim: number | null }).followDim = null; }
        }

        /* ---- whole tasks ---- */
        if (wantTasks && (tasksPage || kind === 'native')) {
          const since = (from: number): Ev[] => page.events.slice(from);
          /** A scripted bot for one run of a task: its tool calls are counted, and what each gave back. */
          const newBot = (from: number) => {
            const trips: Trip[] = [];
            const sent: Result[] = [];
            /** when its newest call came back: what happened in the window before that is on the picture it got */
            let back = 0;
            const call = async (tool: string, run: () => Promise<Result>, think = true): Promise<Result> => {
              // the bot's own turn between two calls (not counted as time in tools); a real model takes its own
              if (think && trips.length) await sleep(THINK);
              if (mode === 'background') await userInFront();
              calls.length = 0;
              const p0 = performance.now();
              let r: Result;
              try { r = await run(); } catch (e) { r = { ok: false, text: String(e) }; }
              const ms = performance.now() - p0;
              back = Date.now();
              const made = [...calls];
              trips.push({
                tool, ms, driverMs: made.reduce((sum, c) => sum + c.ms, 0), ok: r.ok, calls: made,
                chars: r.text?.length ?? 0, imageBytes: r.frame ? Math.floor((r.frame.data.length * 3) / 4) : 0, pixels: r.frame ? r.frame.width * r.frame.height : 0,
                // a batch says which step failed, and why, on a line of its own
                ...(r.ok ? {} : { error: ((r.text ?? '').split('\n').find((l) => l.includes('FAILED')) ?? r.text ?? 'failed').slice(0, 300) }),
              });
              sent.push(r);
              if (verbose) console.log(`    ${tool} ${Math.round(ms)}ms ${r.ok ? 'ok' : `FAILED ${(r.text ?? '').slice(0, 200)}`} · ${r.text?.length ?? 0} chars${r.frame ? `, picture ${r.frame.width}x${r.frame.height}` : ''} [${made.map((c) => `${c.name} ${Math.round(c.ms)}${c.note ? ` ${c.note}` : ''}`).join(', ')}]`);
              await watchButton(tool);
              return r;
            };
            return {
              trips, sent,
              /** one tool call for one action (computer_click, computer_type, ...) */
              one: (s: Step): Promise<Result> => call(`computer_${s.type}`, () => computer.act({ ...at, ...s } as ComputerAction, THREAD)),
              window: (changes = false): Promise<Result> => call('computer_window', () => computer.act({ type: 'window', ...at, detail: JSON.stringify({ max_elements: 300, ...(changes ? { changes } : {}) }) }, THREAD)),
              batch: (steps: Step[], back: 'window' | 'auto'): Promise<Result> => call('computer_batch', () => (computer.batch as unknown as (s: ComputerAction[], l: string, t: string) => Promise<Result>)(steps.map((s) => ({ ...at, ...s }) as ComputerAction), back, THREAD)),
              /** a tool call a real model made, through the bridge */
              tool: (name: string, run: () => Promise<Result>): Promise<Result> => call(name, run, false),
              /** has the bot seen this happen (was it there before its newest call came back)? */
              saw: (happened: (events: Ev[]) => boolean): boolean => happened(since(from).filter((e) => e.t <= back)),
            };
          };
          type Bot = ReturnType<typeof newBot>;
          /** `ask`: the task as a person would put it to a bot (what a real model is given) */
          /** `setup`: what the window is brought to before the task starts (not part of what is measured) */
          interface Task { done: (events: Ev[]) => boolean; wrong?: (e: Ev) => boolean; ask: string; setup?: (from: number) => Promise<void>; script: (bot: Bot, way: Way, from: number) => Promise<void> }
          const where = kind === 'native' ? `The app window "${title}" is open (pid ${at.pid}, window_id ${at.windowId}).` : `The page "${title}" is open in a browser window (pid ${at.pid}, window_id ${at.windowId}).`;

          /** Where the list is: how far it is scrolled, how much of it shows, how high a row is (0 while unknown). */
          const list = (from: number): { pos: number; view: number; pitch: number } => {
            const e = since(from).findLast((x) => x.ev === 'scroll');
            return { pos: Number(e?.pos ?? 0), view: Number(e?.view ?? (tasksPage ? ready?.view : 0) ?? 0), pitch: tasksPage ? Number(ready?.row ?? 28) : Number(e?.total ?? 0) / 200 };
          };
          const quiet = async (): Promise<void> => { for (let i = 0, n = -1; i < 10 && n !== page.events.length; i++) { n = page.events.length; await sleep(120); } };
          /**
           * A bot scrolling a list to row n one call at a time: a first short scroll shows how far a line moves the
           * list, the next ones cover what is left (50 lines a call at most), until the row shows whole.
           */
          const scrollTo = async (bot: Bot, from: number, n: number, name: (n: number) => string, looking = false): Promise<void> => {
            let lines = 10;
            let stuck = 0;
            for (let turn = 0; turn < 12 && stuck < 3; turn++) {
              const p = list(from);
              const top = n * p.pitch;
              if (p.view && p.pitch && top >= p.pos && top + p.pitch <= p.pos + p.view) return;
              const down = !p.pitch || top - (p.view - p.pitch) / 2 >= p.pos;
              // at a row in the middle of what shows
              const r = await bot.one(S.scroll(name(p.view && p.pitch ? Math.round((p.pos + p.view / 2) / p.pitch) : 3), down ? 'down' : 'up', lines));
              await quiet();
              // a bot that reads the rows it scrolled to
              if (looking) await bot.window(true);
              const q = list(from);
              const perLine = Math.abs(q.pos - p.pos) / lines;
              stuck = r.ok && perLine > 0 ? 0 : stuck + 1;
              if (perLine > 0) lines = Math.max(1, Math.min(50, Math.round(Math.abs(n * q.pitch - (q.view - q.pitch) / 2 - q.pos) / perLine)));
            }
          };
          /** A bot that does not see its result yet waits a second and looks again, as bots do. */
          const waitUntilSeen = async (bot: Bot, happened: (events: Ev[]) => boolean): Promise<void> => { for (let k = 0; k < 5 && !bot.saw(happened); k++) await bot.one(S.wait(1000)); };

          const tasks: Record<string, { ways: Way[]; make: (i: number) => Task }> = tasksPage ? {
            'fill a form and submit it': {
              ways: ['steps', 'batch', 'waits'],
              make: (i) => {
                const v = { name: `Ada ${i}`, email: `ada${i}@example.com`, city: `Pune ${i}` };
                const saved = (e: Ev): boolean => e.ev === 'saved' && e.name === v.name && e.email === v.email && e.city === v.city;
                const done = (events: Ev[]): boolean => events.some(saved);
                const fill = [S.type('Name', v.name), S.type('Email', v.email), S.type('City', v.city), S.click('Submit')];
                return {
                  done, wrong: (e) => (e.ev === 'saved' && !saved(e)) || e.ev === 'open' || e.ev === 'result',
                  ask: `${where} Fill in its form with Name "${v.name}", Email "${v.email}" and City "${v.city}", submit it, and tell me what the page says once it has saved.`,
                  script: async (bot, way) => {
                    await bot.window();
                    if (way === 'steps') for (const s of fill) await bot.one(s);
                    else if (way === 'batch') await bot.batch(fill, 'window');
                    else await bot.batch([...fill, S.waitFor({ text: `Saved ${v.name}` })], 'auto');
                    // the page saves a moment after Submit
                    await waitUntilSeen(bot, done);
                  },
                };
              },
            },
            'search and open a result': {
              ways: ['steps', 'batch', 'waits'],
              make: (i) => {
                const query = `fox ${i}`;
                const label = `Result 3 for ${query}`;
                const shown = (events: Ev[]): boolean => events.some((e) => e.ev === 'results' && e.query === query);
                const hit = (e: Ev): boolean => e.ev === 'result' && e.n === 3 && e.query === query;
                return {
                  done: (events) => events.some(hit), wrong: (e) => (e.ev === 'result' && !hit(e)) || e.ev === 'open' || e.ev === 'saved',
                  ask: `${where} Search it for "${query}" and open the third result. Tell me when it is open.`,
                  script: async (bot, way) => {
                    await bot.window();
                    if (way === 'steps') {
                      await bot.one(S.type('Search', query));
                      await bot.one(S.key('enter'));
                      // the results take 0.3 to 1.9 s to come
                      await waitUntilSeen(bot, shown);
                      await bot.one(S.click(label));
                    } else if (way === 'batch') {
                      // a batch that goes on to the result: it stops when the result is not there yet, and the bot waits and tries again
                      let r = await bot.batch([S.type('Search', query), S.key('enter'), S.click(label)], 'window');
                      for (let k = 0; k < 5 && !r.ok; k++) r = await bot.batch([S.wait(1000), S.click(label)], 'window');
                    } else {
                      await bot.batch([S.type('Search', query), S.key('enter'), S.waitFor({ label }), S.click(label)], 'auto');
                    }
                  },
                };
              },
            },
            'find a file in a long list and open it': {
              // nothing to batch without scrolling inside the batch: a bot has to see where each scroll got it
              ways: ['steps', 'waits', 'looks'],
              make: () => {
                const n = 137;
                const hit = (e: Ev): boolean => e.ev === 'open' && e.n === n;
                return {
                  done: (events) => events.some(hit), wrong: (e) => (e.ev === 'open' && !hit(e)) || e.ev === 'result' || e.ev === 'saved',
                  ask: `${where} Open the file ${fileName(n)} from its list of files. Tell me when it is open.`,
                  script: async (bot, way, from) => {
                    await bot.window();
                    if (way === 'steps' || way === 'looks') { await scrollTo(bot, from, n, fileName, way === 'looks'); await bot.one(S.click(fileName(n))); }
                    else await bot.batch([S.scrollTo(fileName(n)), S.click(fileName(n))], 'auto');
                  },
                };
              },
            },
            'find a file in a folder of 400 and open it': {
              // a file page: the list scrolls in a box of its own, has more rows than a look at the window lists, and
              // a row's label is the file's name, date and size
              ways: ['waits'],
              make: () => {
                const n = 337;
                const hit = (e: Ev): boolean => e.ev === 'opened' && e.n === n;
                return {
                  done: (events) => events.some(hit), wrong: (e) => (e.ev === 'opened' && !hit(e)) || e.ev === 'open' || e.ev === 'result' || e.ev === 'saved',
                  ask: `${where} It shows a folder of 400 reports. Open the file ${fileName(n)}. Tell me when it is open.`,
                  setup: async (from) => { tell('folder'); await page.wait(from, (e) => e.ev === 'folder', 3000); await sleep(200); },
                  script: async (bot) => {
                    await bot.window();
                    await bot.batch([S.scrollTo(fileName(n)), S.click(fileName(n))], 'auto');
                  },
                };
              },
            },
          } : {
            'type, Enter and press a button': {
              ways: ['steps', 'batch', 'waits'],
              make: (i) => {
                const text = `task ${i} quick fox`;
                const pressed = page.events.filter((e) => e.ev === 'click').length;
                const steps = [S.type('Field', text), S.key('enter'), S.click('Press')];
                return {
                  done: (events) => events.some((e) => e.ev === 'text' && e.value === text) && events.some((e) => e.ev === 'enter') && events.some((e) => e.ev === 'click'),
                  wrong: (e) => e.ev === 'row',
                  ask: `${where} Type "${text}" into its text field, press Enter, then press its "Press" button once. Tell me when that is done.`,
                  script: async (bot, way) => {
                    await bot.window();
                    if (way === 'steps') for (const s of steps) await bot.one(s);
                    else if (way === 'batch') await bot.batch(steps, 'window');
                    // the window counts its presses
                    else await bot.batch([...steps, S.waitFor({ text: `Pressed ${pressed + 1}` })], 'auto');
                  },
                };
              },
            },
            'find a row in a long list and press it': {
              ways: ['steps', 'waits'],
              make: () => {
                const n = 150;
                const name = (k: number): string => `Row ${k}`;
                const hit = (e: Ev): boolean => e.ev === 'row' && e.n === n;
                return {
                  done: (events) => events.some(hit), wrong: (e) => (e.ev === 'row' && !hit(e)) || e.ev === 'click',
                  ask: `${where} Press "${name(n)}" in its long list. Tell me when that is done.`,
                  script: async (bot, way, from) => {
                    await bot.window();
                    if (way === 'steps') { await scrollTo(bot, from, n, name); await bot.one(S.click(name(n))); }
                    else await bot.batch([S.scrollTo(name(n)), S.click(name(n))], 'auto');
                  },
                };
              },
            },
          };

          for (const [name, task] of Object.entries(tasks)) {
            const ways = [...task.ways.filter((w) => w !== 'waits' || waitsInBatch), ...(bridge ? ['model' as const] : [])].filter((w) => !ONLY_WAYS.length || ONLY_WAYS.includes(w));
            if (!ways.length) continue;
            const into = Object.fromEntries(ways.map((way) => { const r: TaskRow = { target: kind, mode, task: name, way, samples: [] }; taskRows.push(r); return [way, r]; })) as Record<Way, TaskRow>;
            // the ways take turns, so a slow minute of the machine is every way's
            for (let i = 0; i < N; i++) {
              for (const way of ways) {
                await cleared();
                if (mode === 'background') await userInFront();
                const fromUser = user.events.length;
                const from = page.events.length;
                const t = task.make(i);
                await t.setup?.(from);
                const bot = newBot(from);
                if (verbose) console.log(`  task: ${name} (${WAYS[way]})`);
                let error: string | undefined;
                let model: TaskSample['model'];
                const began = Date.now();
                try {
                  if (way !== 'model') await t.script(bot, way, from);
                  else {
                    if (verbose) console.log(`    asked: ${t.ask}`);
                    // a run of the model is a turn of its own: what the bot had read of the windows went with the
                    // last one, as when the chat ends a turn (else it would hear "as you last read them" of lists it never saw)
                    const views = (computer as unknown as { views: Map<string, Map<string, unknown>> }).views;
                    for (const [key, v] of views) if (v.delete(THREAD) && !v.size) views.delete(key);
                    const run = await play({
                      model: MODEL, system: instructions, tools: bridge!.tools, prompt: t.ask, turns: MODEL_TURNS, log: verbose ? (line) => console.log(line) : undefined,
                      call: (name, args) => {
                        if (verbose) console.log(`    calls ${name} ${JSON.stringify(args).slice(0, 600)}`);
                        return bot.tool(name, () => bridge!.call(name, args)) as Promise<ToolBack>;
                      },
                    });
                    model = { ...run, wallMs: Date.now() - began };
                    if (run.ended !== 'end_turn') error = `the model did not finish: ${run.ended}`;
                  }
                } catch (e) { error = String(e); }
                if (!error && !t.done(since(from))) await page.wait(from, () => t.done(since(from)), 1500);
                // the person's window reports on a 4 ms timer: let its last readings in
                await sleep(40);
                const seen = user.events.slice(fromUser);
                const bad = t.wrong ? since(from).find(t.wrong) : undefined;
                const ok = !error && t.done(since(from)) && !bad;
                const failed = bot.trips.findLast((x) => !x.ok)?.error;
                // when the task was done, counted from the start: the first moment the window had reported all of it
                if (model) {
                  const all = since(from);
                  const k = all.findIndex((_, j) => t.done(all.slice(0, j + 1)));
                  if (k >= 0) model.doneMs = Math.max(0, Math.round(all[k]!.t - began));
                  modelLog.push({ target: kind, mode, task: name, round: i, ok, ...(ok ? {} : { error: error ?? (bad ? `it did something else: ${JSON.stringify(bad)}` : 'the task did not get done') }), requests: model.requests, ended: model.ended, said: model.said.slice(0, 600), calls: model.calls });
                }
                const sample: TaskSample = {
                  ok, trips: bot.trips, ...(model ? { model } : {}),
                  pointerMoved: seen.some((e) => e.ev === 'cursor'), focusLost: seen.some((e) => e.ev === 'focus' && e.on === false), stray: seen.some((e) => e.ev === 'stray'),
                  ...(ok ? {} : { error: (error ?? (bad ? `it did something else: ${JSON.stringify(bad)}` : `the task did not get done${failed ? `: ${failed}` : ''}`)).slice(0, 300) }),
                };
                into[way].samples.push(sample);
                if (verbose && !ok) console.log(`    the window reported: ${since(from).map((e) => (e.ev === 'text' ? `text "${String(e.value)}"` : e.ev)).filter((e) => e !== 'cursor').slice(-30).join(', ')}`);
                if (verbose) console.log(`  => ${ok ? 'done' : `FAILED ${sample.error}`} in ${bot.trips.length} calls, ${Math.round(bot.trips.reduce((sum, x) => sum + x.ms, 0))} ms`);
                if (way !== 'model' && i === 0 && mode === MODES[0]) {
                  transcripts.push({ target: kind, task: name, way, trips: bot.sent.map((r, k) => ({ tool: bot.trips[k]!.tool, text: r.text ?? '', ...(r.frame ? { image: { mimeType: r.frame.mimeType, width: r.frame.width, height: r.frame.height, data: r.frame.data } } : {}) })) });
                }
              }
            }
          }
        }
      }
      stops.pop()!();
      await sleep(500);
    }
  } finally {
    for (const stop of stops.reverse()) { try { stop(); } catch { /* ignore */ } }
    await bridge?.stop();
    await core.stop().catch(() => undefined);
    // Windows keeps a folder a program just left locked for a moment; a leftover temp folder must not hide a result
    try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    catch (e) { console.log(`could not remove ${root}: ${e instanceof Error ? e.message : String(e)}`); }
  }

  const cua = JSON.parse(readFileSync(join(desktop, 'node_modules/@trycua/cua-driver/package.json'), 'utf8')) as { version: string };
  const out = {
    label, when: new Date().toISOString(), n: N,
    machine: { platform: os, arch: arch(), release: release(), cpu: cpus()[0]?.model ?? '', cores: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30), session: process.env.XDG_SESSION_TYPE ?? '' },
    driver: `cua-driver ${cua.version}`, backend: status.backend, permissions: status.permissions,
    rows: rows.map((r) => {
      const n = r.samples.length;
      const good = r.samples.filter((s) => s.ok);
      const names = [...new Set(r.samples.flatMap((s) => s.calls.map((c) => c.name)))];
      const pictures = r.samples.filter((s) => s.picture !== undefined);
      return {
        target: r.target, mode: r.mode, action: r.action, n,
        ...(r.note ? { note: r.note } : {}),
        ...stats(r.samples.map((s) => s.ms)),
        failed: n - good.length,
        arrived: stats(r.samples.flatMap((s) => (s.arrivedMs === undefined ? [] : [s.arrivedMs]))),
        pointerMoved: r.samples.filter((s) => s.pointerMoved).length,
        focusLost: r.samples.filter((s) => s.focusLost).length,
        stray: r.samples.filter((s) => s.stray).length,
        ...(r.samples.some((s) => s.held) ? { held: r.samples.filter((s) => s.held).length } : {}),
        ...(pictures.length ? { wrongPicture: pictures.filter((s) => s.picture === false).length } : {}),
        callsPerStep: Math.round((10 * r.samples.reduce((sum, s) => sum + s.calls.length, 0)) / (n || 1)) / 10,
        calls: Object.fromEntries(names.map((name) => {
          const all = r.samples.flatMap((s) => s.calls.filter((c) => c.name === name).map((c) => c.ms));
          return [name, { perStep: Math.round((10 * all.length) / (n || 1)) / 10, median: stats(all).median }];
        })),
        errors: [...new Set(r.samples.flatMap((s) => (s.error ? [s.error] : [])))].slice(0, 3),
        ms: r.samples.map((s) => Math.round(s.ms)),
      };
    }),
    // whole tasks: per run, the tool calls it took (each a turn of the model), their time, and what went back to the model
    tasks: taskRows.filter((r) => r.way !== 'model').map((r) => {
      const n = r.samples.length;
      const of = (pick: (t: Trip) => number): number[] => r.samples.map((s) => s.trips.reduce((sum, t) => sum + pick(t), 0));
      const median = (values: number[]): number => stats(values).median;
      const tools = [...new Set(r.samples.flatMap((s) => s.trips.map((t) => t.tool)))];
      return {
        target: r.target, mode: r.mode, task: r.task, way: r.way, n,
        failed: r.samples.filter((s) => !s.ok).length,
        calls: median(of(() => 1)), callsMost: Math.max(0, ...of(() => 1)),
        ...stats(of((t) => t.ms)),
        driverMs: median(of((t) => t.driverMs)), ownMs: median(of((t) => t.ms - t.driverMs)),
        chars: median(of((t) => t.chars)), imageBytes: median(of((t) => t.imageBytes)), pixels: median(of((t) => t.pixels)),
        pictures: median(of((t) => (t.pixels ? 1 : 0))),
        pointerMoved: r.samples.filter((s) => s.pointerMoved).length,
        focusLost: r.samples.filter((s) => s.focusLost).length,
        stray: r.samples.filter((s) => s.stray).length,
        tools: Object.fromEntries(tools.map((tool) => [tool, Math.round((10 * r.samples.reduce((sum, s) => sum + s.trips.filter((t) => t.tool === tool).length, 0)) / (n || 1)) / 10])),
        errors: [...new Set(r.samples.flatMap((s) => (s.error ? [s.error] : [])))].slice(0, 3),
        ms: of((t) => t.ms).map(Math.round),
      };
    }),
    // whole tasks played by a real model: its requests (turns), which tools it chose, where the time went, tokens
    ...(MODEL ? { model: { id: MODEL, turnLimit: MODEL_TURNS, rows: taskRows.filter((r) => r.way === 'model').map((r) => {
      const runs = r.samples.flatMap((s) => (s.model ? [s.model] : []));
      const n = r.samples.length;
      const median = (values: number[]): number => stats(values).median;
      const names = [...new Set(runs.flatMap((m) => m.calls.map((c) => c.tool)))];
      const steps = (m: ModelRun): string[] => m.calls.flatMap((c) => (c.tool === 'computer_batch' && Array.isArray(c.args.steps) ? (c.args.steps as { do?: string }[]).map((st) => String(st.do)) : []));
      const batches = runs.flatMap((m) => m.calls.filter((c) => c.tool === 'computer_batch').map((c) => (Array.isArray(c.args.steps) ? c.args.steps.length : 0)));
      const using = (pass: (m: ModelRun) => boolean): number => runs.filter(pass).length;
      return {
        target: r.target, mode: r.mode, task: r.task, n,
        failed: r.samples.filter((s) => !s.ok).length,
        requests: median(runs.map((m) => m.requests)), requestsMost: Math.max(0, ...runs.map((m) => m.requests)),
        toolCalls: median(runs.map((m) => m.calls.length)),
        wallMs: stats(runs.map((m) => m.wallMs)), doneMs: median(runs.flatMap((m) => (m.doneMs === undefined ? [] : [m.doneMs]))),
        modelMs: median(runs.map((m) => m.modelMs)), toolMs: median(runs.map((m) => m.toolMs)),
        read: median(runs.map((m) => m.read)), cached: median(runs.map((m) => m.cached)), wrote: median(runs.map((m) => m.wrote)),
        tools: Object.fromEntries(names.map((tool) => [tool, Math.round((10 * runs.reduce((sum, m) => sum + m.calls.filter((c) => c.tool === tool).length, 0)) / (runs.length || 1)) / 10])),
        // how many runs used a batch at all, and waited or scrolled to a row inside one
        batched: using((m) => m.calls.some((c) => c.tool === 'computer_batch')),
        waited: using((m) => steps(m).includes('wait_for')), scrolledTo: using((m) => steps(m).includes('scroll_to')),
        stepsPerBatch: batches.length ? Math.round((10 * batches.reduce((a, b) => a + b, 0)) / batches.length) / 10 : 0,
        ended: Object.fromEntries([...new Set(runs.map((m) => m.ended))].map((e) => [e.slice(0, 80), runs.filter((m) => m.ended === e).length])),
        errors: [...new Set(r.samples.flatMap((s) => (s.error ? [s.error] : [])))].slice(0, 3),
      };
    }) } } : {}),
  };
  mkdirSync(join(here, 'results'), { recursive: true });
  const file = join(here, 'results', `${label}-${os}.json`);
  writeFileSync(file, JSON.stringify(out, null, 1));
  console.log(`\n${file}\n`);
  if (MODEL) writeFileSync(join(here, 'results', `${label}-${os}-model.json`), JSON.stringify({ label, when: out.when, platform: os, model: MODEL, runs: modelLog }, null, 1));
  console.log('target | mode | action | median | p95 | failed | pointer moved | focus lost | calls');
  for (const r of out.rows) console.log(`${r.target} | ${r.mode} | ${r.action} | ${r.median} ms | ${r.p95} ms | ${share(r.failed, r.n)} | ${share(r.pointerMoved, r.n)} | ${share(r.focusLost, r.n)} | ${r.callsPerStep}`);
  if (out.tasks.length) {
    writeFileSync(join(here, 'results', `${label}-${os}-transcripts.json`), JSON.stringify({ label, when: out.when, platform: os, transcripts }));
    console.log('\ntarget | mode | task | way | tool calls | in tools | of it the driver | failed | text back | pictures back');
    for (const t of out.tasks) console.log(`${t.target} | ${t.mode} | ${t.task} | ${WAYS[t.way]} | ${t.calls} | ${t.median} ms | ${t.driverMs} ms | ${share(t.failed, t.n)} | ${t.chars} chars | ${t.pictures} (${Math.round(t.imageBytes / 1024)} kB, ${(t.pixels / 1e6).toFixed(2)} MP)`);
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
