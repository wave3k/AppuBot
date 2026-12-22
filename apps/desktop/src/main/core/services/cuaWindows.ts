/** Computer use on Windows: what the last look at a window tells a step (the element under its point), and the routes that window refused. */
import type { Rect } from './computerBackend';

/** An element as Cua's UI Automation walk gives it (the fields a route is chosen by). */
export interface WalkedElement {
  element_index?: number; element_token?: string; role?: string; label?: string; parent_index?: number;
  frame?: Rect; screenshot_frame?: Rect; in_web_content?: boolean; actions?: string[];
}

interface Seen { index?: number; token: string; role?: string; label?: string; parent?: number; rect: Rect; height: number; actions: string[]; web: boolean }

/** How far one line of a wheel scroll moves a list, in screen pixels (three text lines, as Windows scrolls by default). */
const LINE_PX = 120;

/**
 * One app window as AppuBot knows it on Windows: where its elements were at the bot's last look, and which kinds of
 * input it refused in the background. A step whose point lands on a button or a scrolling list goes straight to that
 * element through UI Automation (a few ms, no pointer, no focus), where a pixel makes Cua search the whole window
 * again first (as long as a look: a second in a window of 200 controls).
 *
 * The elements only stand for what the bot aims at while its newest picture is the look's own. Any input to the
 * window, or a newer picture of it (a wait, a screenshot), ends that: a menu may have opened over a button since.
 * Scrolling ends it for pressing only (the rows moved, the list did not).
 */
export class WindowsWindow {
  private seen: Seen[] = [];
  private pressFresh = false;
  private scrollFresh = false;
  /** the next picture of the window is the one a step takes of its own result */
  private ownPicture = false;
  /** Cua tools this window refused in the background (its kind of surface drops them): not asked again */
  readonly refused = new Set<string>();
  /** the newest picture of the window that went to the bot, and the size it was asked for at */
  picture?: { data: string; maxWidth: number };
  /** the picture a wait for the window to settle ended on, with what came with it */
  settled?: { at: number; maxWidth: number; shot: unknown };
  /**
   * The app's own text field the bot last wrote into by name. The text went in through UI Automation, which leaves
   * the keyboard where it was, so a key that follows (Enter) would go to another control: it is sent to this field.
   */
  private field?: Seen;

  /** A look at the window: its elements replace the ones known. */
  looked(elements: WalkedElement[]): void {
    this.seen = [];
    for (const e of elements) {
      const rect = e.screenshot_frame;
      if (!e.element_token || !rect || rect.w <= 0 || rect.h <= 0) continue;
      this.seen.push({
        index: e.element_index, token: e.element_token, role: e.role, label: e.label, parent: e.parent_index, rect, height: e.frame?.h ?? rect.h,
        actions: e.actions ?? [], web: e.in_web_content === true,
      });
    }
    // the field the bot works in, as this look names it (the nearest one of its kind and label)
    const was = this.field;
    if (was) {
      this.field = this.seen.filter((e) => !e.web && e.role === was.role && e.label === was.label)
        .sort((a, b) => Math.hypot(a.rect.x - was.rect.x, a.rect.y - was.rect.y) - Math.hypot(b.rect.x - was.rect.x, b.rect.y - was.rect.y))[0];
    }
    this.pressFresh = true;
    this.scrollFresh = true;
    this.ownPicture = false;
  }

  /** Text went into the window: into the element with this token, or wherever the keyboard is (no token). */
  typed(token?: string): void {
    this.field = token ? this.seen.find((e) => e.token === token && !e.web) : undefined;
  }

  /** A click or a drag went to the window: the keyboard is wherever that put it. */
  pointed(): void {
    this.field = undefined;
  }

  /** The token of the field a key with no target of its own belongs to, if the bot just wrote into one. */
  keyField(): string | undefined {
    return this.field?.token;
  }

  /** Input went to the window (`scrolled`: only a scroll through its list's own element). */
  acted(scrolled = false): void {
    this.pressFresh = false;
    if (!scrolled) this.scrollFresh = false;
    this.ownPicture = true;
  }

  /** A picture of the window was taken: a step's own, or a newer one for the bot to aim by. */
  pictured(): void {
    if (this.ownPicture) { this.ownPicture = false; return; }
    this.stale();
  }

  /** The elements no longer stand for what the bot sees. */
  stale(): void {
    this.pressFresh = false;
    this.scrollFresh = false;
    this.ownPicture = false;
  }

  /** The elements at a point of the window's picture, smallest first. */
  private at(px: { x: number; y: number }): Seen[] {
    return this.seen.filter((e) => px.x >= e.rect.x && px.x < e.rect.x + e.rect.w && px.y >= e.rect.y && px.y < e.rect.y + e.rect.h)
      .sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h);
  }

  /**
   * The element a plain click at this point presses, when pressing it by token does the same as the click: a control
   * UI Automation can invoke (a button, a menu item, a link; also when the point is on its text or icon), or a text
   * field aimed at its middle (Cua posts a token's click to the element's middle: the same click, and the caret lands
   * where the point put it). Undefined for anything else, on web content, and once the look is no longer fresh.
   */
  pressAt(px: { x: number; y: number }): string | undefined {
    if (!this.pressFresh) return undefined;
    const top = this.at(px)[0];
    if (!top || top.web) return undefined;
    if (top.actions.includes('invoke')) return top.token;
    if (top.role === 'Edit' && Math.abs(px.x - (top.rect.x + top.rect.w / 2)) <= 1 && Math.abs(px.y - (top.rect.y + top.rect.h / 2)) <= 1) return top.token;
    if (top.role === 'Text' || top.role === 'Image') {
      const parent = top.parent === undefined ? undefined : this.seen.find((e) => e.index === top.parent);
      if (parent && !parent.web && parent.actions.includes('invoke')) return parent.token;
    }
    return undefined;
  }

  /**
   * The scrolling area a point is in (the innermost one), and how many of its pages make up a wheel scroll of
   * `lines`: UI Automation scrolls an area by whole pages, never past what a wheel turn of that many lines would.
   * `moved`: how many lines of a wheel those pages come to (a page is the area's height).
   */
  scrollAt(px: { x: number; y: number }, lines: number): { token: string; pages: number; moved: number } | undefined {
    if (!this.scrollFresh) return undefined;
    const area = this.at(px).find((e) => e.actions.includes('scroll'));
    if (!area || area.web) return undefined;
    const height = Math.max(1, area.height);
    const pages = Math.max(1, Math.min(lines, Math.round((lines * LINE_PX) / height)));
    return { token: area.token, pages, moved: (pages * height) / LINE_PX };
  }
}

/** The windows AppuBot has looked at, by "pid:windowId" (the newest 64). */
export class WindowsWindows {
  private windows = new Map<string, WindowsWindow>();

  get(pid: unknown, windowId: unknown): WindowsWindow | undefined {
    return typeof pid === 'number' && typeof windowId === 'number' ? this.windows.get(`${pid}:${windowId}`) : undefined;
  }

  looked(pid: number, windowId: number, elements: WalkedElement[]): void {
    const key = `${pid}:${windowId}`;
    const w = this.windows.get(key) ?? new WindowsWindow();
    this.windows.delete(key);
    this.windows.set(key, w);
    if (this.windows.size > 64) this.windows.delete(this.windows.keys().next().value!);
    w.looked(elements);
  }

  /** A picture of the whole screen went to the bot: no window's elements are its newest view any more. */
  staleAll(): void {
    for (const w of this.windows.values()) w.stale();
  }
}

/** Two pictures count as one that stayed the same when they were taken at least this far apart (ms). */
export const SETTLE_GAP_MS = 50;

/**
 * The wait before a step's picture, ended by the window instead of the clock: done as soon as two pictures in a row
 * are the same after the window was seen to differ from the picture the bot had before the step (`before`), so what
 * the step changed is drawn and has stopped moving. That covers a window that changed and came back to how it was (a
 * button that lit up for the press). A window that shows no change, or never stops changing, gets the whole `ms`, as
 * without the watch; so does one with no picture to compare with. Returns the picture it settled on, if it did.
 */
export async function watchSettle<P extends { data: string }>(o: {
  before: string | undefined; ms: number; shoot: () => Promise<P>;
  sleep: (ms: number) => Promise<void>; now?: () => number;
}): Promise<P | undefined> {
  const now = o.now ?? Date.now;
  const until = now() + o.ms;
  const rest = async (): Promise<undefined> => { const left = until - now(); if (left > 0) await o.sleep(left); return undefined; };
  if (o.before === undefined) return rest();
  let prev: string | undefined;
  let changed = false;
  for (;;) {
    const started = now();
    let p: P;
    try { p = await o.shoot(); } catch { return rest(); }
    changed ||= p.data !== o.before;
    if (changed && p.data === prev) return p;
    prev = p.data;
    const took = now() - started;
    const next = Math.max(now(), started + SETTLE_GAP_MS);
    // no time for another picture: the rest is plain waiting, never longer than the fixed time
    if (next + took > until) return rest();
    if (next > now()) await o.sleep(next - now());
  }
}

/** Cua's answer for a token of a look that a newer one replaced: nothing was sent. */
export function staleToken(e: unknown): boolean {
  const err = e as { code?: string; message?: string } | undefined;
  return err?.code === 'stale_element_token' || /element_token is stale/i.test(err?.message ?? '');
}

/**
 * Cua's other way of refusing background input on Windows: the point is covered by another window, so input posted
 * there can't reach it (`background_occluded`; nothing was sent). It climbs to the foreground like `background_unavailable`.
 */
export function coveredInBackground(r: unknown): boolean {
  const code = 'background_occluded';
  if (r instanceof Error) return (r as Error & { code?: string }).code === code || r.message.includes(code);
  if (!r || typeof r !== 'object') return false;
  const res = r as { errorCode?: string; structuredJson?: string };
  return res.errorCode === code || (res.structuredJson ?? '').includes(`"code":"${code}"`);
}
