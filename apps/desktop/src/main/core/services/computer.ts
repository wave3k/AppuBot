/**
 * Computer use: a ComputerService that serializes actions, enforces pause, emits frames/actions,
 * on top of a pluggable backend - Cua Driver (in-process) or the Swift native helper.
 */
import { computerUseSupported, isPurchaseLabel, machineName, newId, type ComputerAction, type ComputerFrame, type ComputerStatus, type ComputerTarget, type ScreenControl, type ScreenWait } from '@appubot/protocol';
import type { CoreCtx, CoreDeps, ImageCodec } from '../context';
import { errMsg, Mutex, RpcError, sleep, truncate } from '../util';
import { machineParams, t } from '../i18n';
import type { HelperTransport } from './nativeHelper';
import { AgentCursorController } from './agentCursor';
import { linuxSessionProblem } from './inputRecorder';
import { ScreenControlHolder, type ControlHolder } from './screenControl';
import type { Borrow, ComputerBackend, Opened, Perms, ScreenInfo, Shot, WindowGeometry, WindowList, WindowSnapshot } from './computerBackend';
import { CuaBackend, NOTHING_LISTED, findLabel, isWeb, labelBeyond, listsNothing, numbered, numberedLike, someLabels } from './cuaBackend';
import { AGENT_DIM, AGENT_JPEG, AGENT_QUALITY, FOLLOW_DIM, KEYBOARD, LABEL_WAIT_MS, NEEDS_WINDOW, NEEDS_WINDOW_HINT, POINTER_TYPES, SETTLE, SCROLL_GAP_MS, SCROLL_LAG_MS, SCROLL_LAG_STEP_MS, SCROLL_REST_MS, SCROLL_STILL_MS, SCROLL_WATCH_MS, STEP_GAP, UI_SHOT, WAIT_FOR_MAX_MS, WEB_PLACES_MS, WAIT_FOR_MS, WAIT_POLL_MS, WAIT_WALK_MS, masked, parseDetail, summarizeAction } from './computerHelpers';
import { asRead, follow, newView, readChanges, readWhole, listShows, showsText, type WindowView } from './computerView';
import { NativeHelperBackend } from './nativeHelperBackend';
import { CallTimer, timingLine, type CallTiming, type Hop } from './computerTiming';
export type { Perms, ScreenInfo, Shot, Rect, WindowGeometry, WindowSnapshot, ActOptions, Borrow, UserPlace, Opened, ComputerBackend } from './computerBackend';
export { NEEDS_WINDOW_HINT, parseDetail, cuaModifier, pngSize, summarizeAction, AGENT_DIM, isBrowserApp, isWebArea, isPressable, launchArgs, findRunningApp } from './computerHelpers';
export { shownText, isWeb, findLabel, CuaBackend } from './cuaBackend';
export { NativeHelperBackend } from './nativeHelperBackend';
export { timingLine, type CallTiming } from './computerTiming';

/* ===================================================================== service */

const SETTINGS_URLS = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  input_monitoring: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent',
} as const;

/**
 * Background mode: a step that needs its window in front waits until the user has left the keyboard and mouse alone
 * this long, so it doesn't land in the middle of their typing or pointing.
 */
export const QUIET_MS = 1500;

/** Actions that aren't aimed at a window: `app` on them names an app, never a window (see ComputerService.named) */
const NOT_IN_A_WINDOW = new Set<ComputerAction['type']>(['open_app', 'focus_window', 'screenshot', 'clipboard', 'other']);
/** a step that sends something off (an Enter, a click): what it brings may take a moment to show */
const submits = (a: ComputerAction): boolean => a.type === 'click' || a.type === 'double_click' || (a.type === 'key' && /(^|\+)(enter|return)$/i.test(a.key ?? ''));
/** how long a look after such a step that shows nothing new yet waits for something to (see lookBack) */
const QUIET_WAIT_MS = 1500;
/** Steps that press what they land on: the purchase gate looks at these */
const PRESSES = new Set<ComputerAction['type']>(['click', 'double_click']);
/** How far (in the snapshot's pixels) from a labelled control a click at a point still counts as pressing it */
const PRESS_REACH = 32;
/**
 * The most elements a read of a window lists, and the longest it may take: what a label is looked for in when the
 * usual read was cut short (a folder of hundreds of files; a read stops after a second by itself).
 */
const MOST_ELEMENTS = 4000;
const MOST_ELEMENTS_MS = 8000;
/**
 * How long one call (a step, or a whole batch) may wait for that in all. Then its step fails rather than interrupt the
 * user, and the bot hears why (the bridge gives a call 60s).
 */
export const PAUSE_WAIT_MS = 25_000;
/** a bot's step waits this long at most for the person in control to give it back (each input of theirs renews it) */
export const CONTROL_WAIT_MS = 30 * 60_000;
/** your AppuBot computer: a bot's step waits this long at most for another bot's turn on the screen */
export const SCREEN_WAIT_MS = 10 * 60_000;
/** your AppuBot computer: a bot that has the screen and made no computer call for this long lets a waiting bot have it */
export const SCREEN_IDLE_MS = 90_000;
const GATE_POLL_MS = 200;
const PAUSE_POLL_MS = 200;
/** a wait the bot asked for ends this long after the window last changed */
const WAIT_QUIET_MS = 700;
/** input read back within this of a borrowed step's own may be that step's (the readings and our clock differ a little) */
const OWN_INPUT_SLACK_MS = 150;
const USER_BUSY =
  "The user kept using the computer, and this step needs its window in front for a moment, so it waits until they pause: nothing was sent. " +
  'Try again in a little while, or a way that works behind their windows (keys, a menu, a native control rather than a web page).';
/** told to a bot once per turn in background mode (with its first computer call's result) */
const BACKGROUND_NOTE =
  '(Background mode: the user keeps using the computer meanwhile, so the windows you work in stay behind theirs; pictures and input still reach them. ' +
  'A step that needs its window in front, like a click or typing on a web page or a drag, waits until they pause. If a step did nothing, send it again with front: true.)';
const NO_WINDOW_IN_BACKGROUND =
  "The user is working in the app in front (background mode), so typing and keys need the bot's own window: give pid and window_id (computer_open_app or computer_list_windows).";

/**
 * What comes back to a bot after it acted in a window: `picture` the window's picture, `window` its picture and its
 * whole element list, `changes` its picture and only the rows of that list that changed since the bot last read it
 * (the picture left out when it is the one the bot already has), `elements` those rows without a picture, `none`
 * nothing. `auto` is `changes`.
 */
export type Look = 'window' | 'picture' | 'none' | 'changes' | 'elements' | 'auto';
/** what a batch step waits for: an element with this label on the picture, or this text anywhere in the window; `gone`: until it is no longer there */
interface Until { label?: string; text?: string; gone?: boolean }

/** Why no computer-use backend is there: not on this platform, or none could start on this computer. */
function unavailableMsg(): string {
  const machine = machineName(process.platform);
  if (!computerUseSupported(process.platform)) return `Computer use is only available on macOS, Windows and Linux; it is not available on this ${machine}.`;
  return `Computer use is not available on this ${machine} (no backend could start). Open AppuBot → Settings → Computer use.`;
}

/**
 * A bot's own screen on your AppuBot computer (`botScreens.ts`): its ComputerService works on that display alone
 * (Cua loaded for it by `importCua`), with its own Take control, and no turns to take with other bots.
 */
export interface OwnScreen {
  botId: string;
  importCua?: CoreDeps['importCua'];
  /** this screen's status changed (the computer's own screen's status lists the bots' screens) */
  onStatus: () => void;
  /** the computer's own pause (its own screen's) holds every screen */
  paused: () => boolean;
}

export class ComputerService {
  private backend: ComputerBackend | null = null;
  private perms: Perms = { accessibility: false, screenRecording: false };
  private screen: ScreenInfo | undefined;
  private paused = false;
  private busy = false;
  private activeThreadId: string | undefined;
  private mutex = new Mutex();
  private lastFrame: ComputerFrame | null = null;
  /** last agent snapshot per app window ("pid:windowId"): where its elements are */
  private windows = new Map<string, WindowGeometry>();
  /** what each bot has read of a window ("pid:windowId", then the chat): the list a later look is compared with, and the picture it has */
  private views = new Map<string, Map<string, WindowView>>();
  /**
   * each window's newest snapshot, until a step goes to the window, with the tool call it was taken in: a look at the
   * end of a call whose last step read the window (a wait for something to show) is that read
   */
  private recent = new Map<string, { snap: WindowSnapshot; maxElements: number; maxWidth: number; call: number }>();
  /** the tool calls (act, batch) so far: the number of the one going on */
  private call = 0;
  /** windows whose content a step has moved since their last snapshot (a scroll, a drag, a paging key): its elements are no longer where it has them, so a label or number is looked up in a fresh one. With the time of that step. */
  private moved = new Map<string, number>();
  /** what last went to each window: a read of its elements (a snapshot) or input. After a read, nothing a step sent can still be on its way to the picture. */
  private touched = new Map<string, 'read' | 'input'>();
  /** how big each window's picture is at full size (a look's), to tell whether the one after a step should be smaller */
  private fullSize = new Map<string, number>();
  /** overrides FOLLOW_DIM and LABEL_WAIT_MS (tests, the bench) */
  followDim: number | null = null;
  labelWaitMs: number | null = null;
  /** overrides QUIET_WAIT_MS (tests) */
  quietWaitMs: number | null = null;
  private helperT: HelperTransport | null | undefined;
  /** overrides every SETTLE time (tests) */
  settleMs: number | null = null;
  /** the bot's pointer on the computer's screen (see agentCursor.ts) */
  readonly cursor: AgentCursorController;
  private cursorWired = false;
  /** background mode: a step waiting for the user to pause (in the status: the app and the tray say so) */
  private waiting: ComputerStatus['waiting'];
  /** ends that wait early when its turn ends */
  private stopWaiting: { threadId: string; stop: () => void } | undefined;
  /** when a borrowed step last sent input of its own, and the user's own last input as last read (see userQuietMs) */
  private ownInputAt = 0;
  private userInputAt: number | undefined;
  /** the native helper says how long the user has been idle (false: an older helper without `input_idle`) */
  private helperIdle: boolean | undefined;
  /** overrides how long the user has been idle, and PAUSE_WAIT_MS (tests) */
  idleMs: (() => number | undefined) | null = null;
  pauseWaitMs: number | null = null;
  /** threads whose bot heard this turn that background mode is on (see withNote) */
  private told = new Set<string>();
  /** live view's Take control: the one person whose input reaches the screen; the bots wait meanwhile (gate) */
  readonly control = new ScreenControlHolder();
  /** bots' steps waiting for control to come back or for their turn on the screen, by thread */
  private waits = new Map<string, ScreenWait>();
  /** ends those waits when their turn ends */
  private gateStops = new Map<string, () => void>();
  /** your AppuBot computer: the thread whose bot has the screen, and when it last used it (bots take turns: gate) */
  private lease: { threadId: string; lastAt: number } | null = null;
  /** overrides SCREEN_IDLE_MS, CONTROL_WAIT_MS and SCREEN_WAIT_MS (tests) */
  screenIdleMs: number | null = null;
  controlWaitMs: number | null = null;
  screenWaitMs: number | null = null;
  /** where the call going on spends its time (one at a time: calls hold the mutex) */
  private timer: CallTimer | null = null;
  /** the newest calls' timings, newest last */
  private readonly timings: CallTiming[] = [];

  constructor(private ctx: CoreCtx, readonly own?: OwnScreen) {
    this.cursor = new AgentCursorController(ctx);
    this.control.onChange((c) => {
      // the person's hand on the screen: the bot's pointer steps aside
      if (c) this.cursor.hide();
      this.emitStatus();
    });
  }

  private get codec(): ImageCodec | undefined { return this.ctx.deps.imageCodec; }

  /** Where the newest computer calls spent their time (newest last). */
  recentTimings(): CallTiming[] { return [...this.timings]; }

  /** A part of the call going on, timed (see computerTiming.ts). */
  private hop<T>(hop: Hop, run: () => Promise<T>): Promise<T> { return this.timer ? this.timer.time(hop, run) : run(); }

  /** A call has the computer: its clock starts, with how long it waited for it. */
  private startTiming(kind: string, since: number): void {
    this.timer = new CallTimer(kind);
    this.timer.waited(performance.now() - since);
  }

  /** The call is over: its timing goes to the log and the newest timings. */
  private endTiming(steps: number): void {
    const timer = this.timer;
    this.timer = null;
    if (!timer) return;
    const t = timer.done(steps);
    this.timings.push(t);
    if (this.timings.length > 50) this.timings.shift();
    this.ctx.log.info('computer call ' + timingLine(t), t);
  }
  /** how Cua is loaded: for a bot's own screen, its own (bound to that display) */
  private get importCua(): CoreDeps['importCua'] { return this.own ? this.own.importCua : this.ctx.deps.importCua; }
  private get cfg() { return this.ctx.s.settings.get().computer; }
  /**
   * Your AppuBot computer: its screen is the bots' own, so they always work on it for real (on-screen mode, windows
   * raised, real input) and take turns on it; there is no background mode there. A person steps in through live view.
   */
  get onScreenOnly(): boolean { return !!this.ctx.deps.cloud; }
  /** background mode as it applies here (never on your AppuBot computer) */
  private get background(): boolean { return !this.onScreenOnly && this.cfg.background; }

  /** Shared native helper transport (also used by Teach). */
  helper(): HelperTransport | null {
    if (this.helperT === undefined) {
      try {
        this.helperT = this.ctx.deps.helperTransport ? this.ctx.deps.helperTransport() : null;
      } catch (e) {
        this.ctx.log.warn('native helper unavailable', errMsg(e));
        this.helperT = null;
      }
    }
    return this.helperT;
  }

  /** the backend starting (`init`), until it is up or has failed */
  private starting: Promise<void> | null = null;

  /**
   * Starts the backend (Cua, the native helper): at launch without holding up the window (core.start doesn't await
   * it), and again from `requestPermissions` when none started. Calls while one is starting share it.
   */
  init(o: { after?: Promise<unknown> } = {}): Promise<void> {
    // `after` (launch): starting at once (Cua's driver takes ~70ms of this thread) would hold up the window; it counts
    // as starting from now, so a hello meanwhile still waits for it
    this.starting ??= (o.after ? o.after.then(() => undefined, () => undefined) : Promise.resolve())
      .then(() => this.startBackend()).finally(() => { this.starting = null; });
    return this.starting;
  }

  /**
   * While the backend is starting: a promise for its end, at most `maxMs` away (the hello's snapshot and the bots'
   * steps wait on it); null once it is up or failed.
   */
  whenReady(maxMs = 10_000): Promise<void> | null {
    if (!this.starting) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([this.starting.catch(() => undefined), new Promise<void>((r) => { timer = setTimeout(r, maxMs); })]).finally(() => clearTimeout(timer));
  }

  private async startBackend(): Promise<void> {
    // macOS, Windows and Linux (computerUseSupported): elsewhere no backend starts and bots run without computer use.
    // Only macOS has the native helper, which makes focusing, launching and looking at windows quicker: elsewhere Cua
    // does all of it.
    const mac = process.platform === 'darwin';
    const importCua = this.importCua;
    const candidates = this.ctx.deps.computerBackends?.(this.own?.botId) ?? (!computerUseSupported(process.platform) ? [] : !mac ? [
      new CuaBackend({
        log: this.ctx.log,
        onCall: (name, ms) => this.timer?.call(name, ms),
        defaultDim: () => AGENT_DIM,
        // Wayland: Cua knows only the pointer it moved itself there, so the user's isn't put back after a borrowed step
        restorePointer: process.platform !== 'linux' || !linuxSessionProblem(process.env),
        ...(importCua ? { load: () => importCua('') } : {}),
      }),
    ] : [
      new CuaBackend({
        log: this.ctx.log,
        onCall: (name, ms) => this.timer?.call(name, ms),
        requestPermissions: this.ctx.deps.requestCuaPermissions,
        defaultDim: () => AGENT_DIM,
        raise: async (pid, windowId) => {
          const h = this.helper();
          if (!h) throw new Error('no native helper');
          return (await h.request<{ front?: boolean }>('focus_window', { pid, window_id: windowId }, 3000)).front;
        },
        launch: async ({ name, bundleId, urls, activate }) => {
          const h = this.helper();
          if (!h) throw new Error('no native helper');
          return h.request<{ pid: number }>('open_app', { ...(bundleId ? { bundle_id: bundleId } : { name }), ...(urls ? { urls } : {}), activate }, 15_000);
        },
        streamFrame: async (windowId, maxDim, settled) => {
          const h = this.helper();
          if (!h) throw new Error('no native helper');
          const t = performance.now();
          const r = await h.request<{ image_base64: string; width: number; height: number }>('window_stream_frame', { window_id: windowId, max_dimension: maxDim, quality: AGENT_QUALITY, ...(settled ? { settled: true } : {}) }, 5000)
            .finally(() => this.timer?.call('helper:window_stream_frame', performance.now() - t));
          return { data: r.image_base64, width: r.width, height: r.height };
        },
        helper: async (cmd, params, timeoutMs) => {
          const h = this.helper();
          if (!h) throw new Error('no native helper');
          const t = performance.now();
          return h.request(cmd, params, timeoutMs ?? 5000).finally(() => this.timer?.call('helper:' + cmd, performance.now() - t));
        },
        frontApp: async () => {
          const h = this.helper();
          if (!h) throw new Error('no native helper');
          return (await h.request<{ pid?: number }>('frontmost_app', {}, 2000)).pid;
        },
        activate: async (pid) => {
          const h = this.helper();
          if (!h) throw new Error('no native helper');
          await h.request('activate_app', { pid }, 5000);
        },
        ...(importCua ? { load: () => importCua('') } : {}),
      }),
      new NativeHelperBackend(() => this.helper(), { defaultMaxWidth: () => AGENT_DIM }),
    ]);
    for (const b of candidates) {
      try {
        await b.init();
        this.perms = await b.permissions();
        this.screen = await b.screenSize().catch(() => undefined);
        this.backend = b;
        this.ctx.log.info(`computer use backend: ${b.name}`, this.perms);
        break;
      } catch (e) {
        this.ctx.log.warn(`computer backend ${b.name} unavailable`, errMsg(e));
        await b.shutdown().catch(() => undefined);
      }
    }
    this.emitStatus();
    // the Input Monitoring grant (teach mode) is the native helper's to tell, and starting the helper takes ~0.15s:
    // nothing waits for it (the hello at launch, a bot's first step), its answer follows as a status of its own
    void this.refreshInputMonitoring().then(() => { if (this.perms.inputMonitoring !== undefined) this.emitStatus(); });
    if (!this.cursorWired) {
      this.cursorWired = true;
      // The cursor leaves with the turn that brought it (also when the user stops the run). Once the whole task is
      // done (the turn ended with its final message, not between its steps), the screen stops being recorded: the
      // window streams that made its pictures quick end (macOS's indicator goes off), and AppuBot comes back to the
      // front with the bot's answer, unless the bot worked in the background.
      this.ctx.s.chat.onTurnCompleted((e) => {
        this.cursor.turnEnded(e.threadId);
        this.told.delete(e.threadId);
        // the next turn's first look at a window lists it whole again (the agent may have dropped this turn's from its context)
        for (const [key, views] of this.views) if (views.delete(e.threadId) && !views.size) this.views.delete(key);
        if (this.stopWaiting?.threadId === e.threadId) this.stopWaiting.stop();
        this.gateStops.get(e.threadId)?.();
        // its turn on the screen is over: the next bot may have it
        if (this.lease?.threadId === e.threadId) { this.lease = null; this.emitStatus(); }
        if (this.activeThreadId !== e.threadId) return;
        this.activeThreadId = undefined;
        this.emitStatus();
        void this.helper()?.request('window_stream_stop', {}, 2000).catch(() => undefined);
        if (!this.background) this.ctx.deps.showApp?.(e.threadId);
      });
      let background = this.background;
      this.ctx.s.settings.onChange((next) => {
        if (!next.computer.agentCursor) this.cursor.hide();
        if (this.background !== background) { background = this.background; this.emitStatus(); }
      });
    }
  }

  private async refreshInputMonitoring(): Promise<void> {
    if (this.perms.inputMonitoring !== undefined) return;
    const h = this.helper();
    if (!h) return;
    try {
      const r = await h.request<{ input_monitoring?: boolean }>('permissions', {}, 5000);
      if (r.input_monitoring !== undefined) this.perms = { ...this.perms, inputMonitoring: r.input_monitoring };
    } catch { /* ignore */ }
  }

  status(): ComputerStatus {
    return {
      backend: this.backend?.name ?? 'none',
      available: !!this.backend,
      permissions: { ...this.perms },
      screen: this.screen,
      busy: this.busy,
      paused: this.paused,
      activeThreadId: this.activeThreadId,
      liveView: this.cfg.liveView,
      background: this.background,
      ...(this.waiting ? { waiting: this.waiting } : {}),
      takeControl: true,
      ...(this.control.current() ? { control: this.control.current()! } : {}),
      ...(this.waits.size ? { waits: [...this.waits.values()] } : {}),
      ...(this.lease ? { screenThreadId: this.lease.threadId } : {}),
      ...(this.onScreenOnly ? { onScreenOnly: true } : {}),
      ...(!this.own && this.ctx.s.screens?.enabled ? { screens: this.ctx.s.screens.list() } : {}),
      ...(!this.own && this.ctx.s.browsers?.list().length ? { browsers: this.ctx.s.browsers.list() } : {}),
    };
  }

  /* ---------- live view's Take control ---------- */

  /** A viewer takes control of the screen (or renews it): refused while someone else has it (`in_control`). */
  takeControl(h: ControlHolder): ScreenControl { return this.control.take(h); }
  /** The holder gives control back (Watching again, its view closed); nothing for anyone else. */
  releaseControl(key: string): boolean { return this.control.release(key); }
  /** The holder's input: its idle time starts again. False when the key doesn't hold control. */
  touchControl(key: string): boolean { return this.control.touch(key); }

  /** a thread's bot, by name ("Ada"), for what the bots are told while they wait */
  private botName(threadId: string): string {
    const t = this.ctx.s.threads.get(threadId);
    return (t && this.ctx.s.bots.get(t.botId)?.name) || 'Another bot';
  }

  /**
   * Before a bot's computer call: it waits while a person has control (live view's Take control), and on your
   * AppuBot computer for its turn on the one screen while another bot has it (that bot's turn ends, or it makes no
   * computer call for SCREEN_IDLE_MS). The waits show in the status (`waits`: "Paused while you're in control",
   * "Waiting for the screen") and end with the turn. Returns a line for the bot when it waited.
   */
  private async gate(threadId: string | undefined): Promise<string | undefined> {
    if (!threadId) return undefined;
    const start = Date.now();
    let stopped = false;
    let last: { kind: ScreenWait['for']; who: string } | undefined;
    this.gateStops.set(threadId, () => { stopped = true; });
    try {
      for (;;) {
        const c = this.control.current();
        const idle = this.screenIdleMs ?? SCREEN_IDLE_MS;
        const other = this.onScreenOnly && !this.own && this.lease && this.lease.threadId !== threadId && Date.now() - this.lease.lastAt < idle ? this.lease : null;
        if (!c && !other) break;
        if (stopped) throw new RpcError('stopped', 'Stopped: the turn ended.');
        const kind: ScreenWait['for'] = c ? 'control' : 'screen';
        const who = c ? c.name : this.botName(other!.threadId);
        const limit = kind === 'control' ? (this.controlWaitMs ?? CONTROL_WAIT_MS) : (this.screenWaitMs ?? SCREEN_WAIT_MS);
        if (Date.now() - start >= limit) {
          throw kind === 'control'
            ? new RpcError('in_control', `${who} still has control of the screen, so computer use waits. Tell the user what is left to do, or try again later.`)
            : new RpcError('screen_busy', `${who} is still using the screen. Try again in a while.`);
        }
        const prev = this.waits.get(threadId);
        if (!prev || prev.for !== kind || prev.holder !== (other?.threadId ?? undefined)) {
          this.waits.set(threadId, { threadId, for: kind, since: prev?.since ?? start, ...(other ? { holder: other.threadId } : {}) });
          this.emitStatus();
        }
        last = { kind, who };
        await sleep(GATE_POLL_MS);
      }
    } finally {
      this.gateStops.delete(threadId);
      if (this.waits.delete(threadId)) this.emitStatus();
    }
    if (this.onScreenOnly && !this.own) {
      const fresh = this.lease?.threadId !== threadId;
      this.lease = { threadId, lastAt: Date.now() };
      if (fresh) this.emitStatus();
    }
    if (!last) return undefined;
    const secs = Math.round((Date.now() - start) / 1000);
    const took = secs >= 90 ? `${Math.round(secs / 60)} min` : `${secs} s`;
    return last.kind === 'control'
      ? `(Waited ${took} while ${last.who} had control of the screen; it is yours again. Look before acting: they may have changed things.)`
      : `(Waited ${took} for the screen while ${last.who} used it. Look before acting: windows may have moved.)`;
  }

  /** the bot that has the screen used it just now (its idle time on the screen starts again) */
  private usedScreen(threadId: string | undefined): void {
    if (threadId && this.lease?.threadId === threadId) this.lease.lastAt = Date.now();
  }

  /** A line the bot gets with its call's result. */
  private static withLine(text: string | undefined, line: string | undefined): string | undefined {
    if (!line) return text;
    return text ? `${line}\n${text}` : line;
  }

  emitStatus(): void {
    if (this.own) { this.own.onStatus(); return; }
    this.ctx.bus.emit('computer.status', this.status());
  }

  async refreshPermissions(): Promise<ComputerStatus> {
    await this.whenReady();
    if (this.backend) {
      try { this.perms = await this.backend.permissions(); }
      catch (e) { this.ctx.log.warn('permission check failed', errMsg(e)); }
    }
    await this.refreshInputMonitoring();
    this.emitStatus();
    return this.status();
  }

  async requestPermissions(): Promise<ComputerStatus> {
    await this.whenReady();
    try {
      // macOS's grants (Windows and Linux have none to ask for: CuaBackend's own check says what is missing there)
      if (process.platform === 'darwin' && this.backend?.name === 'cua-driver' && this.ctx.deps.requestCuaPermissions) await this.ctx.deps.requestCuaPermissions();
      else if (this.backend) await this.backend.requestPermissions();
    } catch (e) { this.ctx.log.warn('requesting permissions failed', errMsg(e)); }
    if (!this.backend) await this.init();
    return this.refreshPermissions();
  }

  async openSettings(pane: keyof typeof SETTINGS_URLS): Promise<{ ok: true }> {
    if (!computerUseSupported(process.platform)) throw new RpcError('unavailable', t('main.computer.unsupported', machineParams()));
    // System Settings' privacy panes: Windows and Linux ask for no permissions
    if (process.platform !== 'darwin') throw new RpcError('unsupported', t('main.computer.noPermissions', machineParams()));
    await this.ctx.deps.openExternal(SETTINGS_URLS[pane]);
    return { ok: true };
  }

  pause(): ComputerStatus {
    this.paused = true;
    this.cursor.hide();
    // input still going out stops, and nothing stays held down
    void this.backend?.release?.();
    this.emitStatus();
    return this.status();
  }
  resume(): ComputerStatus { this.paused = false; this.emitStatus(); return this.status(); }
  isPaused(): boolean { return this.paused || !!this.own?.paused(); }

  setLiveView(enabled: boolean): ComputerStatus {
    this.ctx.s.settings.update({ computer: { ...this.cfg, liveView: enabled } });
    this.emitStatus();
    return this.status();
  }

  getLastFrame(): ComputerFrame | null { return this.lastFrame; }

  private setBusy(busy: boolean, threadId?: string): void {
    this.busy = busy;
    if (busy) this.activeThreadId = threadId;
    this.emitStatus();
  }

  private async capture(maxWidth: number | undefined, threadId: string | undefined, action: ComputerAction | undefined): Promise<ComputerFrame> {
    const b = this.backend!;
    let width = maxWidth ?? AGENT_DIM;
    // Cua: keep the agent's coordinate space stable - UI screenshots reuse the last agent size.
    if (!action && b instanceof CuaBackend && b.currentDim()) width = b.currentDim();
    const shot = await this.hop('picture', () => b.screenshot({ maxWidth: width, quality: AGENT_JPEG }));
    return this.toFrame(shot, threadId, action, undefined);
  }

  /**
   * On-screen mode (default): bring the bot's window to the front before it acts, so the user watches the app
   * react. Input still goes straight to the app (their pointer stays put, except for a click on a web page). Background
   * mode skips this: the window stays where it is and only a step that needs it in front borrows the screen (borrowScreen).
   */
  private async raiseFor(action: ComputerAction): Promise<boolean> {
    if (this.background || action.pid === undefined || action.windowId === undefined || !this.backend?.raise) return false;
    try {
      // raising takes Cua about a second even for the window already in front: ask first (a few ms)
      if (this.backend.isFront && (await this.backend.isFront(action.pid, action.windowId).catch(() => false))) return false;
      await this.backend.raise(action.pid, action.windowId);
      // give the raised window a moment to come forward before acting / capturing it
      await sleep(120);
      return true;
    } catch (e) {
      this.ctx.log.debug('raise window failed', errMsg(e));
      return false;
    }
  }

  /**
   * Background mode: a step that needs its window in front (see ActOptions.borrow). It waits until the user pauses,
   * notes where they are, sends the input (the window comes forward for a moment), then puts their app or window and
   * pointer back.
   * `call` is the call's waiting budget, shared by a batch's steps.
   */
  private async borrowScreen<T>(threadId: string, app: string | undefined, send: () => Promise<T>, call: { waited: number }): Promise<T> {
    await this.untilUserPauses(threadId, app, call);
    const place = await this.backend?.userPlace?.().catch((e) => { this.ctx.log.debug('noting where the user is failed', errMsg(e)); return undefined; });
    try {
      return await send();
    } finally {
      this.ownInputAt = Date.now();
      await place?.restore().catch((e) => this.ctx.log.debug('putting the user back failed', errMsg(e)));
      this.ownInputAt = Date.now();
    }
  }

  /** Wait until the user has left the keyboard and mouse alone for QUIET_MS, within the call's budget (else USER_BUSY). */
  private async untilUserPauses(threadId: string, app: string | undefined, call: { waited: number }): Promise<void> {
    let quiet = await this.userQuietMs();
    if (quiet === undefined || quiet >= QUIET_MS) return;
    const start = Date.now();
    let stopped = false;
    this.stopWaiting = { threadId, stop: () => { stopped = true; } };
    this.waiting = { threadId, app, since: start };
    this.emitStatus();
    try {
      while (quiet !== undefined && quiet < QUIET_MS) {
        if (this.isPaused()) throw new RpcError('paused', 'Computer use is paused by the user');
        if (stopped) throw new Error('Stopped: the turn ended.');
        if (call.waited + (Date.now() - start) >= (this.pauseWaitMs ?? PAUSE_WAIT_MS)) throw new Error(USER_BUSY);
        await sleep(Math.min(PAUSE_POLL_MS, Math.max(20, QUIET_MS - quiet)));
        quiet = await this.userQuietMs();
      }
    } finally {
      call.waited += Date.now() - start;
      this.stopWaiting = undefined;
      this.waiting = undefined;
      this.emitStatus();
    }
  }

  /**
   * How long the user has left the keyboard and mouse alone (ms), or undefined when this computer can't tell (then
   * nothing waits). The system counts a borrowed step's own input as input too, so input that came no later than our
   * own (give or take the reading's resolution) may be ours: the user's last input stays the one seen before it.
   */
  private async userQuietMs(): Promise<number | undefined> {
    const idle = await this.systemIdle();
    if (!idle) return undefined;
    const now = Date.now();
    const last = now - idle.ms;
    if (last <= this.ownInputAt + idle.resolution + OWN_INPUT_SLACK_MS && this.userInputAt !== undefined) return now - this.userInputAt;
    this.userInputAt = last;
    return idle.ms;
  }

  /** Time since the last keyboard or mouse input: the native helper's (macOS, exact), else the system's (whole seconds). */
  private async systemIdle(): Promise<{ ms: number; resolution: number } | undefined> {
    if (this.idleMs) {
      const ms = this.idleMs();
      return ms === undefined ? undefined : { ms, resolution: 0 };
    }
    const h = process.platform === 'darwin' && this.helperIdle !== false ? this.helper() : null;
    if (h) {
      try {
        const r = await h.request<{ seconds?: number }>('input_idle', {}, 1000);
        if (typeof r.seconds === 'number' && Number.isFinite(r.seconds)) { this.helperIdle = true; return { ms: Math.max(0, r.seconds * 1000), resolution: 0 }; }
      } catch (e) {
        if ((e as { code?: string }).code === 'unknown_command') this.helperIdle = false;
        else this.ctx.log.debug('input idle time failed', errMsg(e));
      }
    }
    const s = this.ctx.deps.systemIdleMs?.();
    return s === undefined ? undefined : { ms: s, resolution: 1000 };
  }

  /**
   * After an input, before the picture: the window is given time to react. Where the backend can watch the window
   * (macOS), that is until it has stopped changing; otherwise, and at most, the action's fixed time.
   */
  private settled(at: { pid: number; windowId: number } | undefined, ms: number): Promise<void> {
    return this.hop('settle', async () => {
      if (ms > 0 && at && this.backend?.settle && (await this.backend.settle({ ...at, capMs: ms }).catch(() => false))) return;
      await sleep(ms);
    });
  }

  /** Live-view frame of an app window after the agent acted on it (does not disturb its element tokens). */
  private async captureWindow(pid: number, windowId: number, threadId: string | undefined, action: ComputerAction | undefined): Promise<ComputerFrame> {
    const b = this.backend!;
    if (!b.windowShot) return this.capture(undefined, threadId, action);
    const key = `${pid}:${windowId}`;
    const { shot, target } = await this.hop('picture', () => b.windowShot!({ pid, windowId, maxWidth: this.followWidth(key) }));
    // the window may have moved since the snapshot: aim (and draw the cursor) where it is now
    const g = this.windows.get(key);
    if (g && target.bounds && Math.abs(shot.width * g.shotHeight - shot.height * g.shotWidth) <= 2 * Math.max(g.shotWidth, g.shotHeight)) this.moveGeometry(g, target.bounds);
    this.view(threadId, key).picture = { width: shot.width, height: shot.height, data: shot.data };
    return this.toFrame(shot, threadId, action, target);
  }

  /**
   * How big the picture after a step may be (its long edge): the full size for a window that is no bigger than
   * FOLLOW_DIM anyway, or that the bot has had no look at; else FOLLOW_DIM.
   */
  private followWidth(key: string): number {
    const dim = this.followDim ?? FOLLOW_DIM;
    return (this.fullSize.get(key) ?? 0) > dim ? dim : AGENT_DIM;
  }

  /** How a look back at a window is taken: whole (a first look, or the whole list asked for) at full size, else no bigger than the picture after a step. */
  private lookSize(v: WindowView, key: string, whole: boolean): { maxElements: number; maxWidth: number } {
    return whole ? { maxElements: v.rows ? v.maxElements : 300, maxWidth: AGENT_DIM } : { maxElements: v.maxElements, maxWidth: this.followWidth(key) };
  }

  /** What this chat's bot has read of a window (made on first use). */
  private view(threadId: string | undefined, key: string): WindowView {
    let views = this.views.get(key);
    if (!views) {
      this.views.set(key, views = new Map());
      // the newest 64 windows
      if (this.views.size > 64) this.views.delete(this.views.keys().next().value!);
    }
    let v = views.get(threadId ?? '');
    if (!v) views.set(threadId ?? '', v = newView());
    return v;
  }

  private moveGeometry(g: WindowGeometry, bounds: NonNullable<ComputerTarget['bounds']>): void {
    const old = g.target.bounds;
    if (old.x === bounds.x && old.y === bounds.y && old.width === bounds.width && old.height === bounds.height) return;
    g.target = { ...g.target, bounds };
    for (const el of g.elements.values()) el.pt = { x: bounds.x + (el.px.x * bounds.width) / (g.shotWidth || 1), y: bounds.y + (el.px.y * bounds.height) / (g.shotHeight || 1) };
  }

  /**
   * The frame as the bot gets it: the backend's picture at its own size (so pixels stay the coordinates), as a
   * high-quality JPEG. Cua's PNGs run to 1-2 MB for a big window; the agent sends every picture of the turn again with
   * each request, so a lossless one makes every later step slower. Watchers get per-device encodes.
   */
  private toFrame(shot: Shot, threadId: string | undefined, action: ComputerAction | undefined, target: ComputerTarget | undefined): ComputerFrame {
    shot = this.forAgent(shot);
    const frame: ComputerFrame = { id: newId('frm'), threadId, mimeType: shot.mimeType, data: shot.data, width: shot.width, height: shot.height, ts: Date.now(), action, ...(target ? { target } : {}) };
    this.lastFrame = frame;
    if (this.cfg.liveView) this.ctx.bus.emit('computer.frame', frame);
    return frame;
  }

  private forAgent(shot: Shot): Shot {
    if (shot.mimeType !== 'image/png' || !this.codec) return shot;
    const codec = this.codec;
    try {
      const encode = () => codec.encode(shot.data, { maxDim: Math.max(shot.width, shot.height), quality: AGENT_QUALITY });
      const jpg = this.timer ? this.timer.timeSync('encode', encode) : encode();
      // never a different size: the bot aims at pixels of this picture
      return jpg && jpg.width === shot.width && jpg.height === shot.height && jpg.data.length < shot.data.length ? { ...shot, ...jpg } : shot;
    } catch (e) {
      this.ctx.log.debug('agent picture encode failed', errMsg(e));
      return shot;
    }
  }

  /**
   * Where an action lands: in screen points (for the on-screen agent cursor) and normalised 0..1 in the image the
   * live view shows (the window's picture, or the whole screen).
   */
  private locate(a: ComputerAction): { global?: { x: number; y: number }; norm?: { x: number; y: number }; endGlobal?: { x: number; y: number } } {
    const key = a.pid !== undefined && a.windowId !== undefined ? `${a.pid}:${a.windowId}` : undefined;
    const g = key ? this.windows.get(key) : undefined;
    if (g) {
      // Everything comes from the snapshot the bot is acting on: its window bounds and its image. (Re-anchoring to
      // a fresh `list_windows` reading put the pointer off: that call reports bounds in a different frame.)
      const { bounds } = g.target;
      const toPt = (px: number, py: number) => ({ x: bounds.x + (px * bounds.width) / (g.shotWidth || 1), y: bounds.y + (py * bounds.height) / (g.shotHeight || 1) });
      const el = a.element ? g.elements.get(a.element) : undefined;
      const px = el?.px ?? (a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : undefined);
      if (!px) return {};
      return {
        global: el?.pt ?? toPt(px.x, px.y),
        norm: { x: px.x / (g.shotWidth || 1), y: px.y / (g.shotHeight || 1) },
        endGlobal: a.toX !== undefined && a.toY !== undefined ? toPt(a.toX, a.toY) : undefined,
      };
    }
    // whole-screen coordinates: pixels of the last desktop screenshot of the primary display (origin 0,0)
    const f = this.lastFrame && !this.lastFrame.target ? this.lastFrame : null;
    if (!f || a.x === undefined || a.y === undefined || !this.screen?.width) return {};
    const toPt = (px: number, py: number) => ({ x: (px * this.screen!.width) / f.width, y: (py * this.screen!.height) / f.height });
    return {
      global: toPt(a.x, a.y),
      norm: { x: a.x / f.width, y: a.y / f.height },
      endGlobal: a.toX !== undefined && a.toY !== undefined ? toPt(a.toX, a.toY) : undefined,
    };
  }

  /**
   * A bot's pointer input lands on one point of the window picture, the same point its cursor glides to, so the user
   * always sees where it clicks. An element token is turned into that point: pressing the element instead would land
   * wherever the app says it is, which can be far from where it is drawn (Chess reports its squares upside down).
   */
  private atElement(a: ComputerAction, key: string | undefined): ComputerAction {
    const el = key ? this.windows.get(key)?.elements.get(a.element!) : undefined;
    if (!el) throw new Error('That element_token is not in the latest computer_window snapshot of this window: call computer_window again, then aim with x/y pixels of its image.');
    return { ...a, element: undefined, x: Math.round(el.px.x), y: Math.round(el.px.y) };
  }

  private ensureUsable(): ComputerBackend {
    if (!this.cfg.enabled) throw new RpcError('disabled', 'Computer use is turned off in AppuBot settings');
    if (this.isPaused()) throw new RpcError('paused', 'Computer use is paused by the user');
    if (!this.backend) throw new RpcError('unavailable', unavailableMsg());
    return this.backend;
  }

  /** A device's own screenshot (`computer.screenshot`): the screen, re-encoded smaller for the trip (the bot's go through act). */
  async screenshot(maxWidth?: number, quality?: number): Promise<ComputerFrame> {
    await this.whenReady();
    if (!this.backend) throw new RpcError('unavailable', t(computerUseSupported(process.platform) ? 'main.computer.noBackend' : 'main.computer.unsupported', machineParams()));
    const frame = await this.mutex.run(() => this.capture(undefined, undefined, undefined)).catch((e) => {
      if (e instanceof RpcError) throw e;
      throw new RpcError('screenshot_failed', this.screenshotHint(errMsg(e)));
    });
    const small = this.codec?.encode(frame.data, { maxDim: maxWidth ?? UI_SHOT.maxDim, quality: quality ?? UI_SHOT.quality });
    return small ? { ...frame, ...small } : frame;
  }

  private screenshotHint(msg: string): string {
    if (this.perms.screenRecording) return msg;
    if (process.platform === 'win32') return `${msg} - AppuBot can't capture the screen on this PC right now (Cua's screen capture check failed).`;
    if (process.platform === 'linux') return `${msg} - AppuBot can't capture the screen here: it needs an X11 session (on Wayland, only apps running through XWayland).`;
    return `${msg} - Screen Recording permission is not granted to AppuBot (System Settings → Privacy & Security → Screen Recording).`;
  }

  /** `look`: what comes back after a step that changes the window (default: its picture). */
  async act(action: ComputerAction, threadId?: string, look?: Look): Promise<{ ok: boolean; frame?: ComputerFrame; text?: string }> {
    await this.whenReady();
    this.ensureUsable();
    const since = performance.now();
    const waited = await this.gate(threadId);
    return this.mutex.run(async () => {
      this.call++;
      this.setBusy(true, threadId);
      this.startTiming(action.type, since);
      try {
        // the purchase gate sits here, under the mutex, on the snapshot as it stands at the press — not before it
        const refused = await this.purchaseStep(action, undefined, threadId);
        if (refused) return { ok: false, text: refused };
        const { ok, frame, text } = await this.step(action, threadId, look === 'none' ? false : look === 'auto' ? 'changes' : look ?? 'picture', { waited: 0 });
        return { ok, frame, text: ComputerService.withLine(this.withNote(text, threadId), waited) };
      } finally {
        this.endTiming(1);
        this.usedScreen(threadId);
        this.setBusy(false);
      }
    });
  }

  /**
   * The purchase gate (protocol `isPurchaseLabel`), per step at the moment of pressing: a click on Pay, Place
   * order, Book and the like — or Enter/Space aimed at one — waits for the person's "Confirm purchase" in the bot's
   * chat, at every approval level, before that step runs. Every purchase step is confirmed (one confirmation never
   * covers the next), and the label is read from the window's latest snapshot then, not the one the batch started
   * with. Returns what the bot is told when the person says no.
   */
  private async purchaseStep(s: ComputerAction, at: { pid: number; windowId: number } | undefined, threadId: string | undefined): Promise<string | undefined> {
    if (!threadId) return undefined;
    const activation = PRESSES.has(s.type) || ((s.type === 'key' || s.type === 'hotkey') && /(^|[^a-z])(enter|return|space)([^a-z]|$)/i.test(s.key ?? ''));
    if (!activation) return undefined;
    const where = s.pid !== undefined && s.windowId !== undefined ? { pid: s.pid, windowId: s.windowId } : at;
    const label = this.pressedLabel(s, where);
    if (!label || !isPurchaseLabel(label)) return undefined;
    if (await this.ctx.s.chat.confirmPurchase(threadId, label)) return undefined;
    return `The user did not confirm the purchase, so "${label}" was not pressed. Don't press it or anything like it another way; ask them what they want instead.`;
  }

  /** The label of the control a click lands on, as far as the window's last snapshot tells. */
  private pressedLabel(a: ComputerAction, at: { pid: number; windowId: number } | undefined): string | undefined {
    const g = at ? this.windows.get(`${at.pid}:${at.windowId}`) : undefined;
    if (a.label !== undefined) {
      const hit = g ? findLabel(g, a.label, process.platform) : null;
      return (hit && g?.elements.get(hit.token)?.label) || a.label;
    }
    if (!g) return undefined;
    if (a.element !== undefined) return (g.elements.get(a.element) ?? g.elements.get(`${g.snapshotId ?? ''}:${a.element}`))?.label;
    if (a.x === undefined || a.y === undefined) return undefined;
    let best: { label: string; d: number } | undefined;
    for (const e of g.elements.values()) {
      if (!e.label) continue;
      const d = Math.hypot(e.px.x - a.x, e.px.y - a.y);
      if (d <= PRESS_REACH && (!best || d < best.d)) best = { label: e.label, d };
    }
    return best?.label;
  }

  /**
   * The user's own hand on this computer where no native helper posts it (live view's take-over on the AppuBot Cloud
   * computer, teach mode there): whole-screen coordinates through the backend's desktop scope, under the same mutex as
   * the bots' steps, allowed while the bots are paused (that is what the pause is for) and whatever the setting says
   * about bots using the computer. No action event, no picture, no agent cursor: it is the user, not a bot.
   */
  async userAct(action: ComputerAction): Promise<{ text?: string }> {
    await this.whenReady();
    const backend = this.backend;
    if (!backend) throw new RpcError('unavailable', unavailableMsg());
    return this.mutex.run(() => backend.act(action, { desktop: true }));
  }

  /** The window under a global screen point, named (teach mode's "in Chromium (“Gmail”)"); nothing where it can't tell. */
  async windowAtPoint(pt: { x: number; y: number }): Promise<{ app?: string; title?: string } | undefined> {
    await this.whenReady();
    return this.backend?.windowAtPoint?.(pt).catch(() => undefined);
  }

  /** "Safari (“Sign in · GitHub”)" for a window AppuBot has looked at, else undefined. */
  windowName(pid: number, windowId: number): string | undefined {
    const t = this.windows.get(`${pid}:${windowId}`)?.target;
    if (!t?.app) return undefined;
    return t.title ? `${t.app} (“${t.title}”)` : t.app;
  }

  /**
   * Types a Vault item into a window for a bot (`agent.vault.fill`): a typing step with no look afterwards, its text
   * masked wherever the step is reported, and a failure's message kept free of it.
   */
  async typeSecret(action: ComputerAction, threadId: string): Promise<{ ok: boolean; text?: string }> {
    await this.whenReady();
    this.ensureUsable();
    await this.gate(threadId);
    return this.mutex.run(async () => {
      this.call++;
      this.setBusy(true, threadId);
      try {
        const r = await this.step({ ...action, type: 'type', secret: true }, threadId, false, { waited: 0 });
        const secret = action.text ?? '';
        return { ok: r.ok, text: r.ok ? undefined : (secret ? (r.text ?? '').split(secret).join('••••••') : r.text) };
      } finally {
        this.usedScreen(threadId);
        this.setBusy(false);
      }
    });
  }

  /**
   * Several actions back to back in one call (`computer.batch`): one agent turn instead of one per action. Steps
   * without a window use the one the previous step worked in (or the app it opened); none gets a picture of its own,
   * the first failure (or a pause) stops the rest, and one look at the window comes back at the end. The computer
   * stays this bot's for the whole batch, so another bot's actions can't land in between. A step aimed at a label
   * that the step before is still bringing up waits a moment for it, and a step can wait for something to show.
   */
  async batch(steps: ComputerAction[], look: Look, threadId?: string): Promise<{ ok: boolean; done: number; frame?: ComputerFrame; text?: string }> {
    await this.whenReady();
    this.ensureUsable();
    const since = performance.now();
    const waited = await this.gate(threadId);
    return this.mutex.run(async () => {
      this.call++;
      this.setBusy(true, threadId);
      this.startTiming('batch', since);
      const log: string[] = [];
      let done = 0;
      let ok = true;
      let at: { pid: number; windowId: number } | undefined;
      let last: ComputerAction | undefined;
      // background mode: the batch's steps share one budget for waiting until the user pauses
      const call = { waited: 0 };
      try {
        for (const [i, step] of steps.entries()) {
          if (this.isPaused()) { ok = false; log.push(`${i + 1}. Stopped: the user paused computer use.`); break; }
          // a person took control mid-batch: their hand is on the screen now, the rest waits for the next call
          const took = threadId ? this.control.current() : null;
          if (took) { ok = false; log.push(`${i + 1}. Stopped: ${took.name} took control of the screen. Your next computer call waits until they give it back.`); break; }
          const a: ComputerAction = { ...step };
          if (at && a.pid === undefined && a.windowId === undefined && a.type !== 'open_app' && a.type !== 'screenshot' && a.type !== 'clipboard' && a.type !== 'other') {
            a.pid = at.pid;
            a.windowId = at.windowId;
          }
          // each purchase step is confirmed as it comes (its label read from the snapshot the previous steps left)
          const refused = await this.purchaseStep(a, at, threadId);
          if (refused) { ok = false; log.push(`${i + 1}. ${summarizeAction(a)}: FAILED: ${refused}`); break; }
          // after the batch's first input the window may still be drawing what a later step aims at
          const r = await this.step(a, threadId, false, call, { patient: last !== undefined });
          last = r.ev;
          if (!r.ok) { ok = false; log.push(`${i + 1}. ${summarizeAction(r.ev)}: FAILED: ${r.text ?? 'failed'}`); break; }
          done++;
          if (r.opened?.windowId !== undefined) at = { pid: r.opened.pid, windowId: r.opened.windowId };
          else if (r.ev.pid !== undefined && r.ev.windowId !== undefined) at = { pid: r.ev.pid, windowId: r.ev.windowId };
          const said = r.opened ? `pid ${r.opened.pid}${r.opened.windowId !== undefined ? `, window_id ${r.opened.windowId}` : ' (no window on screen yet)'}` : r.text && !/^(Clicked\.|ok|Typed\.?)$/i.test(r.text.trim()) ? truncate(r.text.trim(), 300) : '';
          log.push(`${i + 1}. ${summarizeAction(r.ev)}${step.label ? ` on "${step.label}"` : ''}${said ? `: ${said}` : ''}`);
        }
        let frame: ComputerFrame | undefined;
        let text: string | undefined;
        if (look !== 'none' && this.backend) {
          // a last step that ended on a read of the window (a wait for something to show, a scroll until a row shows, a
          // label it could not find) has seen the window after everything the batch sent: that read is the look
          const settle = last && !(at && this.touched.get(`${at.pid}:${at.windowId}`) === 'read') ? SETTLE[last.type] : undefined;
          if (settle !== undefined) await this.settled(at, this.settleMs ?? settle);
          try {
            ({ frame, text } = await this.lookBack(look, at, threadId, last, false, ok && !!last && submits(last)));
          } catch (e) {
            log.push(`(could not look at the result: ${this.screenshotHint(errMsg(e))})`);
          }
        }
        const head = ok ? `Did all ${done} steps.` : `Did ${done} of ${steps.length} steps; the rest were skipped.`;
        return { ok, done, frame, text: ComputerService.withLine(this.withNote([head, ...log, ...(text ? ['', text] : [])].join('\n'), threadId), waited) };
      } finally {
        this.endTiming(steps.length);
        this.usedScreen(threadId);
        this.setBusy(false);
      }
    });
  }

  /** Background mode, once per turn: the bot hears that its windows stay behind the user's, and how to ask for the front. */
  private withNote(text: string | undefined, threadId: string | undefined): string | undefined {
    if (!threadId || !this.background || this.told.has(threadId)) return text;
    this.told.add(threadId);
    return text ? `${text}\n\n${BACKGROUND_NOTE}` : BACKGROUND_NOTE;
  }

  /**
   * A fresh snapshot of a window: its picture, and its elements become the ones tokens resolve in. Every bot that has
   * read the window's list keeps its numbers: they follow their rows into this walk (see computerView.ts). It lists
   * as many elements as the longest of those reads, unless told (`maxElements`).
   */
  private async snapshot(pid: number, windowId: number, o: { maxElements?: number; maxWidth?: number; timeoutMs?: number } = {}): Promise<WindowSnapshot> {
    const key = `${pid}:${windowId}`;
    const views = [...(this.views.get(key)?.values() ?? [])];
    const maxElements = o.maxElements ?? Math.max(300, ...views.map((v) => (v.rows ? v.maxElements : 0)));
    const maxWidth = o.maxWidth ?? AGENT_DIM;
    const read = await this.hop('look', () => this.backend!.windowSnapshot!({ pid, windowId, maxElements, maxWidth, ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) }));
    // a window that lists nothing of what it shows: the bot is told with the list, before it aims at a label
    const snap = listsNothing(read.geometry) ? { ...read, text: `${read.text}\n${NOTHING_LISTED}` } : read;
    this.windows.set(key, snap.geometry);
    this.moved.delete(key);
    this.touched.set(key, 'read');
    if (this.recent.size > 8) this.recent.clear();
    this.recent.set(key, { snap, maxElements, maxWidth, call: this.call });
    if (maxWidth === AGENT_DIM) this.fullSize.set(key, Math.max(snap.geometry.shotWidth, snap.geometry.shotHeight));
    if (snap.list) for (const v of views) follow(v, snap.list);
    return snap;
  }

  /**
   * The window's newest snapshot, when nothing can have moved its elements since it was taken: no step went to the
   * window (a step ends it as the newest, see `recent`), and its picture and place are still the same (one picture of
   * the window, a small part of what a read of its elements costs). Else undefined: read it again.
   */
  private async kept(pid: number, windowId: number): Promise<WindowSnapshot | undefined> {
    const key = `${pid}:${windowId}`;
    const had = this.recent.get(key);
    // (one that listed fewer elements than a read now would, a short look the bot asked for, may lack the rows)
    const listed = Math.max(300, ...[...(this.views.get(key)?.values() ?? [])].map((v) => (v.rows ? v.maxElements : 0)));
    if (!had || had.maxWidth !== AGENT_DIM || had.maxElements < listed || this.moved.has(key) || !this.backend?.unchanged) return undefined;
    const { snap } = had;
    const backend = this.backend;
    const same = await this.hop('picture', () => backend.unchanged!({ pid, windowId, maxWidth: had.maxWidth, picture: snap.shot.data, bounds: snap.geometry.target.bounds })).catch(() => false);
    return same ? snap : undefined;
  }

  /** A whole look at a window goes to the bot: the list it has read is this one, and its picture this one. */
  private readAll(threadId: string | undefined, key: string, snap: WindowSnapshot, maxElements = 300): void {
    const v = this.view(threadId, key);
    if (snap.list) readWhole(v, snap.list, maxElements);
    else v.rows = null;
    v.picture = { width: snap.shot.width, height: snap.shot.height, data: snap.shot.data };
  }

  /**
   * What goes back to the bot after it acted (see Look), for the window it worked in, else a picture of the screen.
   * A backend without window snapshots only has pictures to give.
   */
  private async lookBack(mode: Exclude<Look, 'none'>, at: { pid: number; windowId: number } | undefined, threadId: string | undefined, action: ComputerAction | undefined, full = false, answered = false): Promise<{ frame?: ComputerFrame; text?: string }> {
    if (!at) return mode === 'elements' ? {} : { frame: await this.capture(undefined, threadId, action) };
    if (mode === 'picture' || !this.backend?.windowSnapshot) return { frame: await this.captureWindow(at.pid, at.windowId, threadId, action) };
    const key = `${at.pid}:${at.windowId}`;
    const v = this.view(threadId, key);
    // a first look, or the whole list asked for: at full size; a look at what changed: no bigger than the picture after a step
    const whole = mode === 'window' || !v.rows;
    // `full`: at full size whatever is asked for (computer_window's own look)
    const o = full ? { ...this.lookSize(v, key, whole), maxWidth: AGENT_DIM } : this.lookSize(v, key, whole);
    // the walk a wait for something to show just ended on is this look (nothing went to the window since)
    // (in this same call, and not for computer_window's own look, which is asked for because the bot wants a new one)
    const had0 = this.recent.get(key);
    let snap = had0 && !full && had0.call === this.call && had0.maxElements === o.maxElements && had0.maxWidth === o.maxWidth ? had0.snap : await this.snapshot(at.pid, at.windowId, o);
    // `answered`: the step before was an Enter or a click that went out. When it changed nothing the bot can read yet, an
    // answer is usually on its way (a search, a save), so the window is watched a moment longer for it instead of the
    // bot spending a turn on a wait
    if (answered && !full && snap.list && asRead(v, snap.list)) {
      const now = snap;
      snap = await this.hop('wait', () => this.news(at.pid, at.windowId, now, o, this.quietWaitMs ?? QUIET_WAIT_MS, (list) => !asRead(v, list)));
    }
    const had = v.picture;
    const ev: ComputerAction = { type: 'window', pid: at.pid, windowId: at.windowId, app: snap.geometry.target.app };
    const frame = this.toFrame(snap.shot, threadId, ev, snap.geometry.target);
    const lines = whole || !snap.list ? null : readChanges(v, snap.list);
    // a batch's own choice (auto): rows that are new are what the bot goes on with, and it gets the list whole then,
    // not one to piece together from its last read (a bot given only the changes looked at the window again first)
    if (!lines || (mode === 'auto' && lines.some((l) => l.startsWith('+ ')))) {
      this.readAll(threadId, key, snap, v.rows ? v.maxElements : 300);
      return { frame: mode === 'elements' ? undefined : frame, text: snap.text };
    }
    // the same picture the bot already has says nothing new: the lines do
    const same = !!had && had.width === snap.shot.width && had.height === snap.shot.height && had.data === snap.shot.data;
    const sent = mode !== 'elements' && !same;
    if (sent) v.picture = { width: snap.shot.width, height: snap.shot.height, data: snap.shot.data };
    const t = snap.geometry.target;
    const head = `Window "${t.title ?? ''}" of ${t.app ?? 'app'} (pid ${at.pid}, window_id ${at.windowId})${sent ? ` · image ${snap.shot.width}x${snap.shot.height}px` : ''}`;
    const body = lines.length
      ? ['What changed in its elements since you last read them (+ new, ~ changed, - gone; the others and their numbers are as before):', ...lines]
      : ['Its elements are as you last read them.'];
    if (mode !== 'elements' && same) body.push('It looks the same as in your last picture of it.');
    return { frame: sent ? frame : undefined, text: [head, ...body].join('\n') };
  }

  /**
   * A step of a batch that waits for something in a window (`until`): the window is looked at again and again until an
   * element with that label is on its picture, or that text shows anywhere in it (or no longer does, with `gone`), at
   * most `ms`. It says how long that took; when the time runs out it fails, with the labels that are there.
   */
  private async waitFor(pid: number, windowId: number, until: Until, ms: number, threadId: string | undefined): Promise<string> {
    const what = until.label ?? until.text ?? '';
    if (!what) throw new Error('wait_for needs a label or a text to wait for.');
    const start = Date.now();
    const key = `${pid}:${windowId}`;
    // taken as the look that follows a wait is, so its last walk can be that look
    const v = this.view(threadId, key);
    const { hit, snap } = await this.watch(pid, windowId, this.lookSize(v, key, !v.rows), ms, (s) => {
      const there = until.label !== undefined ? !!findLabel(s.geometry, until.label, process.platform)
        : s.list ? showsText(s.list, what) : s.text.toLowerCase().includes(what.toLowerCase());
      return there !== !!until.gone ? true : undefined;
    });
    const secs = ((Date.now() - start) / 1000).toFixed(1);
    if (hit) return until.gone ? `"${what}" was gone after ${secs} s.` : `"${what}" showed after ${secs} s.`;
    throw new Error(until.gone ? `"${what}" was still there after ${secs} s.`
      : `"${what}" did not show within ${secs} s.${until.label !== undefined ? ` Labels there: ${someLabels(snap.geometry, until.label)}` : ''}`);
  }

  /**
   * The window once its elements show something new (`fresh` says), `ms` at most, else the newest read: its picture is
   * watched, and its elements read again only when that changed, so a window that stays as it was costs pictures, not
   * reads. (A browser draws a page's change before its list of elements has it: a picture that changed while the list
   * didn't is watched on.)
   */
  private async news(pid: number, windowId: number, snap: WindowSnapshot, o: { maxElements?: number; maxWidth?: number }, ms: number, fresh: (list: WindowList) => boolean): Promise<WindowSnapshot> {
    if (!this.backend?.glance || !snap.list) { await sleep(ms); return snap; }
    const until = Date.now() + ms;
    let pic = snap.shot.data;
    for (;;) {
      const now = await this.backend.glance({ pid, windowId, maxWidth: o.maxWidth ?? AGENT_DIM }).catch(() => undefined);
      if (now === undefined) { await sleep(Math.max(0, until - Date.now())); return snap; }
      if (now !== pic) {
        pic = now;
        snap = await this.snapshot(pid, windowId, o);
        if (snap.list && fresh(snap.list)) return snap;
      }
      if (Date.now() >= until) return snap;
      await sleep(Math.min(WAIT_POLL_MS, Math.max(0, until - Date.now())));
    }
  }

  /**
   * A wait the bot asked for with no look before it (a batch's wait after a step): over once the window's picture has
   * changed and then stayed the same for WAIT_QUIET_MS, else after `ms` as asked.
   */
  private async changeOrTime(pid: number, windowId: number, ms: number): Promise<void> {
    const until = Date.now() + ms;
    const glance = () => this.backend!.glance!({ pid, windowId, maxWidth: AGENT_DIM }).catch(() => undefined);
    let pic = await glance();
    let changedAt = 0;
    while (Date.now() < until) {
      if (pic === undefined) { await sleep(Math.max(0, until - Date.now())); return; }
      await sleep(Math.min(WAIT_POLL_MS, Math.max(0, until - Date.now())));
      const now = await glance();
      if (now !== undefined && now !== pic) { pic = now; changedAt = Date.now(); }
      else if (changedAt && Date.now() - changedAt >= WAIT_QUIET_MS) return;
    }
  }

  /**
   * Snapshots of a window until one has what is waited for (`found` gives it), for `ms` at most; the last one comes
   * back either way. Reading a window's elements costs many times its picture, so between two snapshots the picture
   * is watched: the elements are read again once it has changed, or after a second (what is waited for may not show).
   */
  private async watch<T>(pid: number, windowId: number, o: { maxElements?: number; maxWidth?: number }, ms: number, found: (snap: WindowSnapshot) => T | undefined): Promise<{ hit?: T; snap: WindowSnapshot }> {
    const until = Date.now() + ms;
    const maxWidth = o.maxWidth ?? AGENT_DIM;
    for (;;) {
      const snap = await this.snapshot(pid, windowId, o);
      const hit = found(snap);
      if (hit !== undefined || Date.now() >= until) return { hit, snap };
      const again = Math.min(until, Date.now() + WAIT_WALK_MS);
      let was: string | undefined;
      for (;;) {
        await sleep(WAIT_POLL_MS);
        if (Date.now() >= again || !this.backend?.glance) break;
        const now = await this.backend.glance({ pid, windowId, maxWidth }).catch(() => undefined);
        if (now === undefined || (was !== undefined && now !== was)) break;
        was = now;
      }
    }
  }

  /**
   * A scroll step of a batch that goes on until an element shows (`until.label`): a list is scrolled until the row
   * with that label is on the window's picture, well inside it. A first short turn shows how far a line moves the
   * list (by the rows that are in the look before it and the one after). Then, where the row's place is known, the
   * list goes the whole way at once: most apps list a row while it is out of sight, and in a numbered list ("Row 150",
   * "report-137.pdf") the numbers that show tell where another one is. Where it isn't (a list that only makes the rows
   * it shows, in no order that can be read), the list is paged through, most of what it shows at a time, the way the
   * step says. `where`: the point to scroll at, as shares of the window's width and height (default: in line with the
   * row or its numbered neighbours, else the window's middle).
   */
  private async scrollTo(a: ComputerAction, d: Record<string, unknown>, label: string, where: { x: number; y: number } | undefined, threadId: string | undefined, call: { waited: number }): Promise<string> {
    const pid = a.pid!;
    const windowId = a.windowId!;
    const norm = (s: string): string => s.replace(/[\u200e\u200f]/g, '').trim().toLowerCase();
    const want = norm(label);
    const sideways = d.direction === 'left' || d.direction === 'right';
    const wantN = numbered(want);
    const like = numberedLike(want);
    /** the window is read whole from here on: its usual read was cut short without the row in it (see below) */
    let whole = false;
    /**
     * The window's labelled elements, and each label's place where only one of them has it; of those, the rows
     * numbered like the wanted one (`same`), and the ones of them that have a place of their own (`apiece`): a list
     * that only places the rows it shows lists the others where it ends, one on the other (`piled`).
     */
    const look = async (first = false) => {
      const at = Date.now();
      // the first: the window's newest snapshot, when nothing can have moved its elements since
      const snap = (first ? await this.kept(pid, windowId) : undefined) ?? await this.snapshot(pid, windowId, whole ? { maxElements: MOST_ELEMENTS, timeoutMs: MOST_ELEMENTS_MS } : {});
      const g = snap.geometry;
      // places in the window's own points, so looks taken at different picture sizes compare (`k`: points a pixel)
      const b = g.target.bounds;
      const kx = b.width / (g.shotWidth || 1);
      const ky = b.height / (g.shotHeight || 1);
      const rows = [...g.elements.values()].filter((e) => e.label !== undefined).map((e) => ({ label: norm(e.label!), at: sideways ? e.px.x * kx : e.px.y * ky, across: sideways ? e.px.y * ky : e.px.x * kx }));
      const places = new Map<string, number>();
      const twice = new Set<string>();
      for (const r of rows) { if (places.has(r.label)) twice.add(r.label); places.set(r.label, r.at); }
      for (const l of twice) places.delete(l);
      const same = like ? rows.flatMap((r) => { const n = like(r.label); return n === undefined ? [] : [{ n, at: r.at, across: r.across, label: r.label }]; }).sort((x, y) => x.n - y.n) : [];
      const spot = (r: { at: number; across: number }): string => `${Math.round(r.at)}:${Math.round(r.across)}`;
      const spots = new Map<string, Set<number>>();
      for (const r of same) spots.set(spot(r), (spots.get(spot(r)) ?? new Set<number>()).add(r.n));
      /** in one place with a row of another number: none of them is there (`n`: the row's own number) */
      const piled = (r: { at: number; across: number }, n?: number): boolean => [...(spots.get(spot(r)) ?? [])].some((m) => m !== n);
      const apiece = same.filter((r) => !piled(r, r.n));
      // (a row in such a pile moves with the pile, not with the list: it is not one to measure a scroll by)
      for (const r of same) if (piled(r, r.n)) places.delete(r.label);
      return { g, rows, places, same, apiece, piled, capped: !!snap.capped, size: sideways ? b.width : b.height, wide: sideways ? b.height : b.width, k: sideways ? kx : ky, kAcross: sideways ? ky : kx, kx, ky, at };
    };
    type Seen = Awaited<ReturnType<typeof look>>;
    const find = (s: Seen) => s.rows.find((r) => r.label === want) ?? s.rows.find((r) => r.label.includes(want));
    /** well inside the picture, not at its edge */
    const inView = (s: Seen, at: number): boolean => { const edge = Math.min(40 * s.k, s.size / 6); return at >= edge && at <= s.size - edge; };
    /** the rows that are in two looks, and the ones of them that are somewhere else now */
    const shift = (was: Map<string, number>, now: Map<string, number>) => {
      const both = [...now].flatMap(([l, at]) => { const before = was.get(l); return before === undefined ? [] : [{ at, by: Math.abs(at - before) }]; });
      return { moved: both.filter((m) => m.by > 0.5), same: both.length === now.size && both.length === was.size };
    };
    const glance = this.backend?.glance ? (): Promise<string> => this.backend!.glance!({ pid, windowId, maxWidth: AGENT_DIM }) : undefined;
    const started = Date.now();
    let perLine: number | undefined;
    /** the stretch of the picture the list's rows were seen moving in */
    let shows: number | undefined;
    /**
     * the look before the last scroll, how far that scroll was, whether the window's picture changed with it (if that
     * could be watched), whether it was meant to go all the way to the row (`far`), and whether the window is a page
     */
    let last: { places: Map<string, number>; lines: number; drew?: boolean; far: boolean; web: boolean } | undefined;
    /** when the last scroll went out */
    let scrolledAt = 0;
    let still = 0;
    /** how often the row was not listed where the rows around it say it is */
    let missing = 0;
    /** where the row is in a look: where the app lists it, else worked out from the numbered rows that show */
    const placed = (s: Seen) => {
      const { apiece, size } = s;
      const found = find(s);
      // (listed in a pile where its list ends: out of sight, wherever that is on the picture)
      const row = found && !s.piled(found, wantN?.n) ? found : undefined;
      const lo = apiece[0];
      const hi = apiece.at(-1);
      // the numbered rows on the picture are where they are listed. When they are evenly apart, the row's place is
      // counted from the one nearest the middle
      const onPicture = apiece.filter((r) => r.at >= 0 && r.at <= size);
      const apart = onPicture.slice(1).flatMap((r, i) => (r.n === onPicture[i]!.n ? [] : [(r.at - onPicture[i]!.at) / (r.n - onPicture[i]!.n)])).sort((x, y) => x - y);
      const pitch = apart[apart.length >> 1];
      // (a row half out of sight is listed by the part of it that shows: most of the rows count, not every one)
      const even = pitch !== undefined && pitch !== 0 && apart.length > 1 && apart.filter((p) => Math.abs(p - pitch) <= 0.25 * Math.abs(pitch)).length >= Math.max(2, 0.6 * apart.length);
      const nearest = [...onPicture].sort((x, y) => Math.abs(x.at - size / 2) - Math.abs(y.at - size / 2))[0];
      const counted = even && nearest ? nearest.at + (wantN!.n - nearest.n) * pitch : undefined;
      const at = counted ?? (row ? row.at : found ? found.at : lo && hi && hi.n !== lo.n && hi.at !== lo.at ? lo.at + ((wantN!.n - lo.n) * (hi.at - lo.at)) / (hi.n - lo.n) : undefined);
      return { row, found, lo, at, blind: !!like && !onPicture.length };
    };
    for (let turn = 0; turn < 30 && Date.now() - started < 20_000; turn++) {
      // a page that went the whole way: the read that says where the row is waits for the browser (see WEB_PLACES_MS)
      if (last?.far && last.web) await sleep(Math.max(0, scrolledAt + WEB_PLACES_MS - Date.now()));
      // a page behind other windows keeps its list as it was when it last showed (see ComputerBackend.showAgain): it
      // shows for a moment before the read after a turn, which then has all the turn moved (no wait would bring that)
      const again = !!last?.web && (await this.showAgain(pid, windowId, threadId, call));
      let now = await look(turn === 0);
      if (last) {
        let moved = shift(last.places, now.places);
        // the picture moved and no row has: the app's list of its elements is behind what it shows, so it is read again
        for (const until = Date.now() + SCROLL_LAG_MS; !again && last.drew && moved.same && !moved.moved.length && Date.now() < until;) {
          await sleep(SCROLL_LAG_STEP_MS);
          now = await look();
          moved = shift(last.places, now.places);
        }
        if (moved.moved.length) {
          const by = moved.moved.map((m) => m.by).sort((x, y) => x - y);
          const each = by[by.length >> 1]! / last.lines;
          // a long turn that came up short lost lines on the way (see WEB_WHEEL_LINES in cuaLinux.ts) or ended where
          // the list does: a line still moves the list as far as the turns before showed, and the next turn goes by
          // that (by less, it went past the row and back, turn after turn)
          perLine = last.far && perLine ? Math.max(perLine, each) : each;
          const on = moved.moved.map((m) => m.at).filter((at) => at >= 0 && at <= now.size);
          if (on.length > 1) shows = Math.max(shows ?? 0, Math.max(...on) - Math.min(...on));
          still = 0;
        } else if (!moved.same) {
          // other rows show than before, none of them in both looks: the list went a long way
          still = 0;
        } else if (++still > 1 || perLine) {
          // nothing moved: the list is at its end, or there is no list under that point
          break;
        }
      }
      // a page's row is where a read says only once the browser has caught up with the scroll (see WEB_PLACES_MS):
      // a read that has the row in view sooner than that is taken again
      const soon = find(now);
      if (soon && inView(now, soon.at) && isWeb(now.g) && now.at < scrolledAt + WEB_PLACES_MS) {
        await sleep(Math.max(0, scrolledAt + WEB_PLACES_MS - Date.now()));
        now = await look();
      }
      let its = placed(now);
      // a window with more elements than a read lists (a folder of hundreds of files): the row is among the rest. Its
      // numbered neighbours say where it is, and the list goes there by the usual reads. Once they say it shows, or
      // none of them is on the picture (the part of the list that shows is among the rest too), or nothing says
      // where the row is, the window is read whole, from here on
      if (now.capped && !whole && !its.row && (its.blind || (!its.found && (its.at === undefined || inView(now, its.at))))) {
        whole = true;
        now = await look();
        its = placed(now);
      }
      const { g, rows, size, same, apiece } = now;
      const shown = (at: number): boolean => inView(now, at);
      const { row, lo, at } = its;
      if (row && shown(row.at)) return turn ? `"${label}" shows now.` : `"${label}" already shows.`;
      // nothing to find the row by, however far the window is scrolled
      if (!its.found && listsNothing(g)) throw new Error(NOTHING_LISTED);
      // the rows around it show and it is not among them, twice: there is no such row
      if (!its.found && at !== undefined && shown(at) && ++missing > 1) break;
      const far = at === undefined ? undefined : at - size / 2;
      const back = far === undefined ? d.direction === 'up' || d.direction === 'left' : far < 0;
      // a first short turn to measure by (a longer one when the first moved nothing)
      const lines = !perLine ? 3 + 7 * still : Math.max(1, Math.min(400, Math.round((far === undefined ? 0.8 * (shows ?? size / 3) : Math.abs(far)) / perLine)));
      // where to scroll: the point the bot gave; else on a row of the list that shows (one of the row's numbered
      // neighbours, or one in line with it), the nearest to the picture's middle; else in line with the row, in the
      // picture's middle the other way; else the picture's middle
      const { wide } = now;
      const mid = sideways ? { x: 0.5 * size, y: 0.5 * wide } : { x: 0.5 * wide, y: 0.5 * size };
      const inList = (same.length ? apiece : row ? rows.filter((r) => Math.abs(r.across - row.across) <= 4 * now.kAcross) : [])
        .filter((r) => shown(r.at) && r.across >= 0 && r.across <= wide).sort((x, y) => Math.abs(x.at - size / 2) - Math.abs(y.at - size / 2))[0];
      const across = row?.across ?? lo?.across;
      const aim = inList ? (sideways ? { x: inList.at, y: inList.across } : { x: inList.across, y: inList.at })
        : across !== undefined && across >= 0 && across <= wide ? (sideways ? { x: mid.x, y: across } : { x: across, y: mid.y }) : mid;
      // (in pixels of the newest look's picture, where the step places it)
      const point = where ? { x: Math.round(where.x * g.shotWidth), y: Math.round(where.y * g.shotHeight) } : { x: Math.round(aim.x / now.kx), y: Math.round(aim.y / now.ky) };
      const before = glance ? await glance().catch(() => undefined) : undefined;
      // the pointer a wheel turn needs where it was sent stays there until the watch below has seen the window at rest
      let rest = (): void => undefined;
      const rested = new Promise<void>((done) => { rest = done; });
      // a step scrolls 50 lines at most: a longer way goes as several, back to back. A list scrolled by whole pages
      // moves by the pages nearest each step's lines: what the list is measured against is the lines they came to
      let went = 0;
      try {
        for (let left = lines; left > 0; left -= 50) {
          const amount = Math.min(50, left);
          const r = await this.step({ type: 'scroll', pid, windowId, ...point, front: a.front, detail: JSON.stringify({ direction: sideways ? (back ? 'left' : 'right') : back ? 'up' : 'down', amount }) }, threadId, false, call, { placed: true, rested });
          if (!r.ok) throw new Error(r.text ?? 'the scroll failed');
          went += r.lines ?? amount;
        }
      } catch (e) { rest(); throw e; }
      scrolledAt = Date.now();
      // the list is read again once the window has stopped moving (its picture, watched), not after a fixed time
      // (a list that is still gliding when it is read looks nearer or further than it will be, and the next scroll
      // goes too far: so the wait is for a picture that has stayed the same a moment, for as long as a glide may take)
      let drew: boolean | undefined;
      if (glance && before !== undefined) {
        drew = false;
        let prev = before;
        let changedAt = 0;
        for (const from = Date.now(); ;) {
          if (Date.now() - from >= (this.settleMs ?? (drew ? SCROLL_REST_MS : SCROLL_WATCH_MS))) break;
          await sleep(Math.min(SCROLL_GAP_MS, this.settleMs ?? SCROLL_GAP_MS));
          const now = await glance().catch(() => undefined);
          if (now === undefined) break;
          if (now !== prev) { drew = true; changedAt = Date.now(); }
          else if (drew && Date.now() - changedAt >= SCROLL_STILL_MS) break;
          prev = now;
        }
      } else await sleep(this.settleMs ?? SETTLE.scroll!);
      rest();
      last = { places: now.places, lines: went, drew, far: !!perLine && far !== undefined, web: isWeb(g) };
    }
    throw new Error(`Scrolled, but "${label}" did not come into view. Scroll yourself and look.`);
  }

  /** A covered page shows for a moment so its list is current (see ComputerBackend.showAgain); in background mode once the user pauses. */
  private async showAgain(pid: number, windowId: number, threadId: string | undefined, call: { waited: number }): Promise<boolean> {
    if (!this.backend?.showAgain) return false;
    const app = this.windows.get(`${pid}:${windowId}`)?.target.app;
    const borrow: Borrow | undefined = threadId && this.background ? <T>(send: () => Promise<T>) => this.borrowScreen(threadId, app, send, call) : undefined;
    return this.backend.showAgain(pid, windowId, { desktop: !threadId, ...(borrow ? { borrow } : {}) }).catch((e) => { this.ctx.log.debug('showing a covered window again failed', errMsg(e)); return false; });
  }

  /**
   * An element given by its accessibility label, or by its number in the window's snapshot, as a token of that
   * snapshot. A label comes from the latest snapshot, or a fresh one when it isn't there (none yet, or the window has
   * changed since). A label that is further along a list or a page (see labelBeyond) is scrolled into view first, the
   * way a scroll_to step would (`scrolled` hears of it).
   */
  private async resolveElement(a: ComputerAction, key: string | undefined, threadId: string | undefined, patient: boolean, call: { waited: number }, scrolled: () => void, fresh = false): Promise<ComputerAction> {
    if (a.pid === undefined || a.windowId === undefined || !key) throw new Error('Aiming by label or element number needs the window: give pid and window_id.');
    // after a scroll the window's elements are somewhere else than its last snapshot has them
    const movedAt = this.moved.get(key);
    // a bot goes by its own looks at the window this turn: with none (a first step aimed by label, a new turn), the
    // snapshot at hand is an earlier turn's or another bot's, of a window that may have moved on since
    // (`fresh`: a read in this same call, of the window as the steps before left it, is as good)
    const mine = !threadId || fresh || !!this.views.get(key)?.has(threadId);
    if (!mine) this.view(threadId, key);
    const known = movedAt === undefined && mine ? this.windows.get(key) : undefined;
    // a page that was just scrolled: the browser needs a moment before it has the new places (see WEB_PLACES_MS)
    if (movedAt !== undefined && isWeb(this.windows.get(key))) await sleep(Math.max(0, movedAt + WEB_PLACES_MS - Date.now()));
    if (a.label === undefined) {
      const g = known ?? (await this.snapshot(a.pid, a.windowId)).geometry;
      // the number as this bot read it: its row may carry another one in the driver's newest walk
      const v = this.views.get(key)?.get(threadId ?? '');
      const token = v?.rows ? v.tokens.get(a.element!) : `${g.snapshotId ?? ''}:${a.element}`;
      if (!token || !g.elements.has(token)) throw new Error(`There is no element [${a.element}] in the latest computer_window snapshot of this window.`);
      return { ...a, element: token };
    }
    let g = known;
    let hit = g ? findLabel(g, a.label, process.platform) : null;
    if (!hit && this.backend?.windowSnapshot) {
      // not in the last look: in the window as it is now, and in a batch, where the step before may still be
      // bringing it up, for a moment longer. On screen the window comes forward first (the step brings it there
      // anyway): a browser brings the list of a covered page's elements up to date only once the page shows again,
      // so a window that was behind gets that moment too
      const label = a.label;
      const raised = threadId ? await this.raiseFor(a) : false;
      const found = (s: WindowSnapshot) => findLabel(s.geometry, label, process.platform) ?? (labelBeyond(s.geometry, label, true) ? ('beyond' as const) : undefined);
      let seen = await this.watch(a.pid, a.windowId, {}, patient || raised ? this.labelWaitMs ?? LABEL_WAIT_MS : 0, found);
      // a window with more elements than a read lists: the label may be among the rest, so it is read whole
      if (seen.hit === undefined && seen.snap.capped) {
        const snap = await this.snapshot(a.pid, a.windowId, { maxElements: MOST_ELEMENTS, timeoutMs: MOST_ELEMENTS_MS });
        seen = { snap, hit: found(snap) };
      }
      g = seen.snap.geometry;
      // listed out of sight: scrolled to at once. One of a numbered run that shows: once the wait for it to come up
      // by itself is over (the step before may be bringing it up beside the others)
      if (seen.hit === 'beyond' || (!seen.hit && labelBeyond(g, label))) {
        await this.scrollTo({ type: 'scroll', pid: a.pid, windowId: a.windowId, front: a.front }, {}, label, undefined, threadId, call);
        scrolled();
        g = this.windows.get(key) ?? g;
        hit = findLabel(g, label, process.platform);
      } else hit = seen.hit ?? null;
    }
    if (g && !hit && listsNothing(g)) throw new Error(NOTHING_LISTED);
    if (!hit || !g) throw new Error(`Nothing labelled "${a.label}" in this window.${g ? ` Labels there: ${someLabels(g, a.label)}` : ''} If it is further down a list or a page, {do:"scroll_to", label:"${a.label}"} in a batch brings it into view.`);
    return { ...a, label: undefined, element: hit.token };
  }

  /**
   * One action, with the computer already this caller's. `look`: wait for the app to draw and return a view of the
   * window after it (see Look; a batch only looks at the end). `call`: the call's budget for waiting until the user
   * pauses (background mode). `o.patient`: a label that isn't in the window yet is waited for a moment (a batch's
   * later steps). `o.placed`: x/y are pixels of the window's newest snapshot already, not of the bot's picture.
   * Never throws: a failure comes back as `ok: false`.
   */
  private async step(action: ComputerAction, threadId: string | undefined, look: false | Exclude<Look, 'none' | 'auto'>, call: { waited: number }, o: { patient?: boolean; placed?: boolean; rested?: Promise<unknown> } = {}): Promise<{ ok: boolean; frame?: ComputerFrame; text?: string; ev: ComputerAction; opened?: Opened; waited?: boolean; lines?: number }> {
    if (action.pid === undefined && action.windowId === undefined && action.app && !NOT_IN_A_WINDOW.has(action.type)) {
      try { action = await this.named(action); } catch (e) { return { ok: false, text: errMsg(e), ev: action }; }
    }
    const d = parseDetail(action.detail);
    const key = action.pid !== undefined && action.windowId !== undefined ? `${action.pid}:${action.windowId}` : undefined;
    let ev: ComputerAction = action;
    let point: { x: number; y: number } | undefined;
    let opened: Opened | undefined;
    let lines: number | undefined;
    let waited = false;
    try {
      const backend = this.ensureUsable();
      backend.restacked?.();
      let text: string | undefined;
      let frame: ComputerFrame | undefined;
      const until = d.until && typeof d.until === 'object' ? (d.until as Until) : undefined;
      if (action.type === 'screenshot') {
        const mw = Number(d.value ?? 0);
        this.cursor.look(action, threadId);
        frame = await this.capture(mw >= 320 ? mw : undefined, threadId, action);
      } else if (action.type === 'window') {
        if (action.pid === undefined || action.windowId === undefined) throw new Error('computer_window needs pid and window_id (see computer_list_windows)');
        if (!backend.windowSnapshot) throw new Error(`This ${machineName(process.platform)}'s computer-use backend cannot look at single windows; use computer_screenshot.`);
        if (threadId) await this.raiseFor(action);
        this.cursor.look(action, threadId);
        const maxElements = Math.min(1500, Math.max(20, Number(d.max_elements ?? 300) || 300));
        // asked for only what changed since this bot last read the window (as long a list as then): the whole list the first time
        const v = this.view(threadId, key!);
        if (d.changes === true && v.rows && v.maxElements === maxElements) {
          ({ frame, text } = await this.lookBack('changes', { pid: action.pid, windowId: action.windowId }, threadId, action, true));
          ev = { ...action, app: this.windows.get(key!)?.target.app };
        } else {
          const snap = await this.snapshot(action.pid, action.windowId, { maxElements });
          this.readAll(threadId, key!, snap, maxElements);
          ev = { ...action, app: snap.geometry.target.app };
          frame = this.toFrame(snap.shot, threadId, ev, snap.geometry.target);
          text = snap.text;
        }
      } else if (action.type === 'wait' && until) {
        // a wait for something to show in the window, instead of a guessed time
        if (!key) throw new Error('Waiting for something to show needs the window: give pid and window_id.');
        if (!backend.windowSnapshot) throw new Error(`This ${machineName(process.platform)}'s computer-use backend cannot read a window's elements: wait a fixed time instead.`);
        const ms = Math.min(WAIT_FOR_MAX_MS, Math.max(0, Number(d.ms ?? WAIT_FOR_MS) || WAIT_FOR_MS));
        text = await this.hop('wait', () => this.waitFor(action.pid!, action.windowId!, until, ms, threadId));
        waited = true;
        if (look) ({ frame, text } = await this.lookBack(look === 'picture' ? 'changes' : look, { pid: action.pid!, windowId: action.windowId! }, threadId, action).then((r) => ({ frame: r.frame, text: r.text ? `${text}\n${r.text}` : text })));
      } else if (action.type === 'wait') {
        const ms = Math.min(15_000, Math.max(0, Number(d.value ?? d.ms ?? 1000) || 1000));
        // the window may change meanwhile: its snapshot before the wait is not what a look after it shows
        const had = key ? this.recent.get(key) : undefined;
        if (key) this.recent.delete(key);
        // a pause right after a look (the bot waits for what that look didn't have yet): it ends as soon as the window's
        // elements show something new, and that read is the look after it
        if (had?.snap.list && backend.windowSnapshot) {
          // new to the bot: what its own last read of the window didn't have (else, what the look before the wait didn't)
          const v = this.views.get(key!)?.get(threadId ?? '');
          const was = listShows(had.snap.list);
          await this.hop('pause', () => this.news(action.pid!, action.windowId!, had.snap, { maxElements: had.maxElements, maxWidth: had.maxWidth }, ms, (list) => (v?.rows ? !asRead(v, list) : listShows(list) !== was)));
        }
        else await this.hop('pause', () => (key && backend.glance ? this.changeOrTime(action.pid!, action.windowId!, ms) : sleep(ms)));
        if (look) frame = key ? await this.captureWindow(action.pid!, action.windowId!, threadId, action) : await this.capture(undefined, threadId, action);
      } else if (action.type === 'scroll' && until?.label !== undefined) {
        if (!key) throw new Error('Scrolling until something shows needs the window: give pid and window_id.');
        if (!backend.windowSnapshot) throw new Error(`This ${machineName(process.platform)}'s computer-use backend cannot read a window's elements: scroll and look instead.`);
        const pic = this.views.get(key)?.get(threadId ?? '')?.picture ?? (this.windows.get(key) && { width: this.windows.get(key)!.shotWidth, height: this.windows.get(key)!.shotHeight });
        const where = action.x !== undefined && action.y !== undefined && pic ? { x: action.x / (pic.width || 1), y: action.y / (pic.height || 1) } : undefined;
        const label = until.label;
        text = await this.hop('wait', () => this.scrollTo(action, d, label, where, threadId, call));
        waited = true;
        if (look) ({ frame, text } = await this.lookBack(look, { pid: action.pid!, windowId: action.windowId! }, threadId, action).then((r) => ({ frame: r.frame, text: r.text ? `${text}\n${r.text}` : text })));
      } else {
        // background mode: the user keeps working meanwhile, so the bot's window stays where it is (see borrowScreen)
        const bg = !!threadId && this.background;
        // a read of the window in this same call (a scroll_to's last one): what the window is after the steps before
        const fresh = !!key && this.recent.get(key)?.call === this.call;
        if (key) this.recent.delete(key);
        // x/y from the bot are pixels of the newest picture it has of the window, which after a step is a smaller one
        // than the snapshot its elements are placed in: the same point of the window in the snapshot's pixels
        const g0 = key ? this.windows.get(key) : undefined;
        const pic = key && !o.placed && threadId ? this.views.get(key)?.get(threadId)?.picture : undefined;
        if (g0 && pic && action.label === undefined && action.element === undefined && (pic.width !== g0.shotWidth || pic.height !== g0.shotHeight)) {
          const kx = g0.shotWidth / (pic.width || 1);
          const ky = g0.shotHeight / (pic.height || 1);
          ev = action = {
            ...action,
            ...(action.x !== undefined ? { x: Math.round(action.x * kx) } : {}), ...(action.y !== undefined ? { y: Math.round(action.y * ky) } : {}),
            ...(action.toX !== undefined ? { toX: Math.round(action.toX * kx) } : {}), ...(action.toY !== undefined ? { toY: Math.round(action.toY * ky) } : {}),
          };
        }
        // a label further along a list was scrolled into view for this step: the bot hears of it
        let broughtUp = false;
        const aimed = action.label;
        if (action.label !== undefined || (action.element !== undefined && /^\d+$/.test(action.element))) ev = action = await this.resolveElement(action, key, threadId, !!o.patient, call, () => { broughtUp = true; }, fresh);
        // bots act on app windows only; whole-screen pointer events would move the user's own mouse
        if (threadId && NEEDS_WINDOW.has(action.type) && !key && !action.element) throw new Error(NEEDS_WINDOW_HINT);
        // typing and keys with no window go to the app in front, which is the user's own in background mode
        if (bg && KEYBOARD.has(action.type) && !key && !action.element) throw new Error(NO_WINDOW_IN_BACKGROUND);
        if (threadId && NEEDS_WINDOW.has(action.type) && action.element) ev = action = this.atElement(action, key);
        const g = key ? this.windows.get(key) : undefined;
        if (threadId && key && !g && backend.windowSnapshot && NEEDS_WINDOW.has(action.type) && action.type !== 'move') throw new Error('Call computer_window for this window first, then aim with x/y pixels of its image (or by label).');
        const loc = this.locate(action);
        point = loc.norm;
        if (g?.target.app) ev = { ...action, app: g.target.app };
        // bring the window forward while the cursor glides to the point (both before the input goes out)
        // (in a batch the short hop runs alongside the input rather than before it). In background mode the cursor is
        // only drawn where the user can see the bot's window, never over what they are doing.
        const shown = !bg || (key !== undefined && (await backend.visibleAt?.(action.pid!, action.windowId!, loc.global).catch(() => false)) === true);
        const glide = shown ? this.cursor.before(action, threadId, loc.global ?? null, !look) : this.cursor.away(threadId);
        await Promise.all([threadId ? this.raiseFor(action) : undefined, look ? glide : undefined]);
        if (shown && action.type === 'drag' && loc.endGlobal) this.cursor.follow(loc.endGlobal, Number(d.value ?? 500) || 500);
        const px = action.x !== undefined && action.y !== undefined ? { x: action.x, y: action.y } : undefined;
        const web = !!threadId && isWeb(g, POINTER_TYPES.has(action.type) ? px : undefined);
        // the cursor hears how it went either way, so typing never outlives a failed action
        let acted = false;
        try {
          const borrow: Borrow | undefined = bg ? <T>(send: () => Promise<T>) => this.borrowScreen(threadId!, g?.target.app ?? action.app, send, call) : undefined;
          if (key) this.touched.set(key, 'input');
          const r = await this.hop('input', () => backend.act(action, { desktop: !threadId, web, pt: loc.global, front: !!threadId && !bg, ...(borrow ? { borrow } : {}), ...(threadId && this.onScreenOnly ? { real: true } : {}), ...(o.rested ? { rested: o.rested } : {}) }));
          text = broughtUp ? `Scrolled until "${aimed}" showed. ${r.text ?? ''}`.trim() : r.text || undefined;
          opened = r.opened;
          lines = r.lines;
          acted = true;
        } finally { this.cursor.after(action, threadId, acted); }
        // what a scroll, a drag or a paging key moved is no longer where the window's last snapshot has it
        if (key && (action.type === 'scroll' || action.type === 'drag' || (action.type === 'key' && /(^|\+)(page_?up|page_?down|home|end|space)$/i.test(action.key ?? '')))) this.moved.set(key, Date.now());
        if (opened?.windowId !== undefined) {
          // the app's window, ready to act on: saves the agent a computer_window call
          ev = { ...action, pid: opened.pid, windowId: opened.windowId };
          if (look && backend.windowSnapshot) {
            try {
              const snap = await this.snapshot(opened.pid, opened.windowId, { maxElements: 300 });
              this.readAll(threadId, `${opened.pid}:${opened.windowId}`, snap);
              frame = this.toFrame(snap.shot, threadId, { ...ev, type: 'window', app: snap.geometry.target.app }, snap.geometry.target);
              text = `${text ?? 'Opened.'}\n\n${snap.text}`;
            } catch (e) {
              text = `${text ?? 'Opened.'}\n(could not look at its window yet: ${errMsg(e)}; use computer_window)`;
            }
          }
        }
        const settle = SETTLE[action.type];
        if (settle !== undefined && look) {
          await this.settled(key ? { pid: action.pid!, windowId: action.windowId! } : undefined, this.settleMs ?? settle);
          try {
            const back = await this.lookBack(look, key ? { pid: action.pid!, windowId: action.windowId! } : undefined, threadId, ev, false, submits(ev));
            frame = back.frame;
            if (back.text) text = text && !/^(Clicked\.|ok|Typed\.?)$/i.test(text.trim()) ? `${text}\n${back.text}` : back.text;
          } catch (e) { text = `${text ? text + '\n' : ''}(screenshot failed: ${this.screenshotHint(errMsg(e))})`; }
        } else if (!look) {
          const gap = STEP_GAP[action.type];
          if (gap) await this.hop('pause', () => sleep(this.settleMs ?? gap));
        }
      }
      this.ctx.bus.emit('computer.action', { threadId, action: masked(ev), ts: Date.now(), ok: true, summary: summarizeAction(ev, t), ...(point ? { point } : {}), ...(key ? { target: { pid: action.pid!, windowId: action.windowId! } } : {}) });
      return { ok: true, frame, text, ev, opened, ...(waited ? { waited } : {}), ...(lines !== undefined ? { lines } : {}) };
    } catch (e) {
      const msg = action.type === 'screenshot' || action.type === 'wait' ? this.screenshotHint(errMsg(e)) : errMsg(e);
      this.ctx.bus.emit('computer.action', { threadId, action: masked(ev), ts: Date.now(), ok: false, summary: msg.slice(0, 300) });
      return { ok: false, text: msg, ev };
    }
  }

  /**
   * A window the bot named (`app`: its title or its app's name) instead of giving its pid and window_id: the window on
   * screen that name means, so a bot can go to work in a window without listing the windows first.
   */
  private async named(a: ComputerAction): Promise<ComputerAction> {
    const backend = this.ensureUsable();
    if (!backend.findWindow) throw new Error('Give the window\'s pid and window_id (computer_list_windows lists them).');
    const w = await backend.findWindow(a.app!);
    if (!w) throw new Error(`No window called "${a.app}" is on the screen. computer_list_windows lists the windows that are, with their pid and window_id.`);
    return { ...a, pid: w.pid, windowId: w.windowId };
  }

  /** A bot's own screen going to sleep (its display stops): its backend ends, and `init` starts it again on the next use. */
  async sleep(): Promise<void> {
    await this.whenReady(5000);
    for (const stop of this.gateStops.values()) stop();
    this.cursor.hide();
    await this.backend?.shutdown().catch(() => undefined);
    this.backend = null;
    this.windows.clear();
    this.views.clear();
    this.fullSize.clear();
    this.moved.clear();
    this.touched.clear();
    this.recent.clear();
    this.emitStatus();
  }

  async shutdown(): Promise<void> {
    // a backend still starting is stopped once it is up, not left running
    await this.whenReady(5000);
    this.control.shutdown();
    for (const stop of this.gateStops.values()) stop();
    this.cursor.hide();
    await this.backend?.shutdown().catch(() => undefined);
    this.backend = null;
    this.helperT?.close();
    this.helperT = null;
  }
}
