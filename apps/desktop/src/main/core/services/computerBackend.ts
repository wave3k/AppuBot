/** What a computer-use backend is to ComputerService (computer.ts): the pictures, window snapshots and input it gives. */
import type { ComputerAction, ComputerTarget } from '@appubot/protocol';

export interface Perms { accessibility: boolean; screenRecording: boolean; inputMonitoring?: boolean }
export interface ScreenInfo { width: number; height: number; scale: number }
export interface Shot { data: string; mimeType: string; width: number; height: number }

export interface Rect { x: number; y: number; w: number; h: number }

/** Where things are in an app window's last snapshot: element centres in snapshot pixels and in screen points. */
export interface WindowGeometry {
  target: ComputerTarget & { bounds: NonNullable<ComputerTarget['bounds']> };
  shotWidth: number;
  shotHeight: number;
  elements: Map<string, { px: { x: number; y: number }; pt: { x: number; y: number }; role?: string; label?: string }>;
  /** Cua's snapshot id: element N of this snapshot is the token "<snapshotId>:N" */
  snapshotId?: string;
  /** web content in the picture (AXWebArea frames, snapshot pixels) */
  web: Rect[];
  /** a web browser: its page may be missing from the tree (another tab, a truncated walk), so treat it as web */
  browser: boolean;
}
/** One row of a window's element list as the bot reads it: the driver's number and token for it, and what it is. */
export interface ElementRow { index: number; token: string; role: string; label: string; value: string }
/** A window's element list in parts (the `text` of a snapshot is made of them): what a later look is compared with. */
export interface WindowList { title: string; app: string; rows: ElementRow[]; /** the text the window shows */ shown: string }
export interface WindowSnapshot {
  shot: Shot; geometry: WindowGeometry; text: string; list?: WindowList;
  /** the window has more elements than this snapshot lists (the read was cut short: at the number asked for, or by its time) */
  capped?: boolean;
}

export interface ActOptions {
  /** the user taking over (no bot): whole-screen coordinates are allowed, and they do move the real pointer */
  desktop: boolean;
  /**
   * The action aims at web content (a browser page, an Electron app). Pages only react to real input: a background
   * pixel click there becomes an accessibility press on whatever element sits under the point, which custom buttons
   * (a cart's "+") ignore. So the backend clicks and types for real, then puts the user's pointer back.
   */
  web?: boolean;
  /** where a pointer action lands, in global screen points (from the window's last snapshot) */
  pt?: { x: number; y: number };
  /**
   * The window was brought to the front for the user to watch (on-screen mode): while it is still the frontmost
   * window, keys and typing go to it as real keystrokes (tens of ms) rather than Cua's background route, which
   * waits about a second per call to read back an effect. Keystrokes never move the user's pointer.
   */
  front?: boolean;
  /**
   * Background mode (a bot's action, with the user working meanwhile): input that needs the window in front (a real
   * click or typing on a web page, a modified click, a drag, what the app refused in the background, a step the bot
   * asked to send in front) goes out through this. It waits until the user pauses, then `send` brings the window
   * forward for a moment, and the user's app or window and pointer are put back if they moved (see
   * CuaBackend.userPlace). Absent on screen, where the window is in front already.
   */
  borrow?: Borrow;
  /**
   * The screen is the bots' own (your AppuBot computer): their input goes out for real, in the foreground (real pointer
   * and keystrokes on the display, the window raised), never through the background routes that exist so a person can
   * keep working beside them.
   */
  real?: boolean;
  /**
   * A wheel turn whose caller watches the window come to rest itself (a scroll to a row): where the pointer has to
   * stay where the turn was sent for it to arrive whole (Linux), it stays until this settles, or the next input.
   */
  rested?: Promise<unknown>;
}

/** Sends input that needs the window in front without getting in the user's way (see ActOptions.borrow). */
export type Borrow = <T>(send: () => Promise<T>) => Promise<T>;

/** Where the user was before a borrowed step: put them back (their pointer, the app they were in) if it moved them. */
export interface UserPlace { restore(): Promise<void> }

/** What opening an app gave: its pid and the window to work in (absent when it has none on screen yet). */
export interface Opened { pid: number; windowId?: number }

export interface ComputerBackend {
  readonly name: 'cua-driver' | 'native';
  init(): Promise<void>;
  permissions(): Promise<Perms>;
  requestPermissions(): Promise<void>;
  screenSize(): Promise<ScreenInfo>;
  /** Screenshot whose pixel space is the coordinate space for subsequent actions. */
  screenshot(o: { maxWidth: number; quality: number }): Promise<Shot>;
  /**
   * `lines`: a scroll that went by other units than the wheel lines asked for (Windows: a list's own pages), as the
   * lines of a wheel it came to.
   */
  act(a: ComputerAction, o?: ActOptions): Promise<{ text?: string; opened?: Opened; lines?: number }>;
  /** App window snapshot for the agent: screenshot + element tokens (replaces that window's previous tokens). */
  windowSnapshot?(o: { pid: number; windowId: number; maxElements: number; maxWidth: number; timeoutMs?: number }): Promise<WindowSnapshot>;
  /** Picture of an app window for the live view; leaves the agent's element tokens alone. */
  windowShot?(o: { pid: number; windowId: number; maxWidth: number }): Promise<{ shot: Shot; target: ComputerTarget }>;
  /** Bring an app window to the front (so the user can watch the bot work in it). */
  raise?(pid: number, windowId: number): Promise<void>;
  /** Is this the frontmost window on screen? (cheap: lets `raise`, which is slow, be skipped) */
  isFront?(pid: number, windowId: number): Promise<boolean>;
  /**
   * Can the user see this window at a point (global screen points: the topmost window there), or with no point, is it
   * the frontmost window? Background mode only draws the bot's cursor where its window shows.
   */
  visibleAt?(pid: number, windowId: number, pt?: { x: number; y: number }): Promise<boolean>;
  /**
   * Windows: a page that is behind other windows keeps its list of elements as it was when it last showed, so what a
   * wheel turn moved is in the list only once the window has shown again. This shows it for a moment, the way a wheel
   * turn to it does (in background mode through `o.borrow`, which gives the user's window the front back). False:
   * nothing was done (the window is in front, or the system's lists follow a covered window by themselves).
   */
  showAgain?(pid: number, windowId: number, o: ActOptions): Promise<boolean>;
  /**
   * A step is starting: which window is in front is read again for it, not taken from the step or look before (the
   * user may have brought another window forward since, and real input goes to whatever is on top).
   */
  restacked?(): void;
  /** Note where the user is (pointer, app in front) before a borrowed step, to put them back after it. */
  userPlace?(): Promise<UserPlace>;
  /**
   * A window on screen by its name: its title, or its app's name (a bot names the window it was asked to work in,
   * instead of listing the windows first). The frontmost of the best matches; undefined when none matches.
   */
  findWindow?(name: string): Promise<{ pid: number; windowId: number; app?: string; title?: string } | undefined>;
  /** The topmost window at a global screen point, named (teach mode says where a click landed). */
  windowAtPoint?(pt: { x: number; y: number }): Promise<{ app?: string; title?: string } | undefined>;
  /**
   * Wait for a window to stop changing after the input just sent to it, at most `capMs` (macOS: the native helper
   * watches the window's picture stream). False when nothing watched it: the caller waits the fixed time instead.
   */
  settle?(o: { pid: number; windowId: number; capMs: number }): Promise<boolean>;
  /**
   * A window's picture for comparing with the one before, nothing else: no elements are read and nothing is kept of
   * it. It costs a small part of a snapshot, so a wait for something to show reads the elements again only once the
   * picture has changed.
   */
  glance?(o: { pid: number; windowId: number; maxWidth: number }): Promise<string>;
  /**
   * Is the window still as it was in this picture of it (taken at `maxWidth`), in the same place on the screen? One
   * picture of the window, as a glance: whatever could have moved its elements (a scroll, a resize, a move, new
   * content) shows in one or the other.
   */
  unchanged?(o: { pid: number; windowId: number; maxWidth: number; picture: string; bounds: { x: number; y: number; width: number; height: number } }): Promise<boolean>;
  /** Let go of any key or button still held down and stop input that is still going out (macOS: the native helper). */
  release?(): Promise<void>;
  shutdown(): Promise<void>;
}
