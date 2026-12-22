/**
 * Linux (X11) routes for the Cua backend: the quickest way each of a bot's steps really arrives.
 *
 * Cua's own ladder on X11 goes background first (an accessibility action, about 0.3 s) and, refused, to its foreground
 * delivery, which takes about a second per call. Three things are quicker and land better:
 *  - A window already in front (on-screen mode) takes real input at once: a click, a wheel turn or a key through the
 *    desktop scope is 10-50 ms. A window behind is brought forward by the window manager in a few ms, so a step that
 *    needs the front (a web page, a key) sends the same real input there, inside the caller's borrow.
 *  - A click on a text field must give it the keyboard. In the background Cua would press the field's accessibility
 *    action, which is "activate": Enter, not focus. So no input goes out for that click: the field is remembered as
 *    where this window's typing goes, text is then written into it through accessibility (20 ms, nothing comes to
 *    the front), Enter is its own activate action, and the first key that has to go out for real clicks it first.
 *  - A wheel turn in the background has no route of its own, but the scroll bar beside the point takes a position.
 *    How far one wheel tick moves it differs per toolkit, so it is learned: the first scroll of a bar goes out for
 *    real, the next look at the window shows how far the bar went, and from then on that bar scrolls in place.
 *  - Text for a named field of a web page: Cua's foreground typing into an element takes about a tenth of a second
 *    per character. A real click on the field and real keystrokes take a fifth of a second for a line.
 *
 * Real keystrokes only go out once the window list shows the window on top; where the stacking order can't be read
 * the step is left to Cua's own delivery.
 */
import type { ComputerAction } from '@appubot/protocol';
import { errMsg, sleep, type Logger } from '../util';
import type { ActOptions } from './computerBackend';
import { cuaModifier, isTextField, parseDetail } from './computerHelpers';

/** An element of a window's latest snapshot, as the routes use it (`box` in pixels of the window's picture). */
export interface SeenElement { token: string; role?: string; label?: string; value?: string; actions?: string[]; box?: { x: number; y: number; w: number; h: number }; web?: boolean }

interface Said { text: string; isError?: boolean; structuredJson?: string }
type Px = { x: number; y: number };

/**
 * After a real wheel turn the pointer stays where the turn was sent until the window has taken it in, then goes back
 * to where the user had it: what an app has not taken in by the time the pointer leaves is lost (of 50 lines sent to a
 * GTK list on a slow desktop, as few as 4 arrived with the pointer put back at once). The window's picture tells when
 * (see RouteHost.turnWatch); where it can't be watched, the pointer stays this long.
 */
const WHEEL_HOLD_MS = 80;
/**
 * A wheel turn to a page goes out this many lines at a time, a moment apart. A browser that gets many lines at once
 * takes them as one page of the list under the pointer, now and then, and drops the rest (of 50 lines sent to a list
 * 709 pixels high, 709 pixels arrived in about half the turns, and all 6000 in the others): a few lines are less
 * than a page of any list but a very short one, so they all arrive either way.
 */
export const WEB_WHEEL_LINES = 3;
const WEB_WHEEL_GAP_MS = 25;
/** The watch for a window to take a wheel turn in ends after this at the latest: its picture showed no change (a list at its end), or never stopped changing. */
export const WHEEL_REST_MS = 300;

/** What the routes need of the backend they belong to. */
export interface RouteHost {
  call(name: string, args: Record<string, unknown>): Promise<Said>;
  /** Did Cua refuse this in the background (nothing was sent)? */
  refused(e: unknown): boolean;
  /** can the windows' stacking order be read here? (where it can't, nothing can be shown to be in front) */
  ordered(): Promise<boolean>;
  isFront(pid: number, windowId: number): Promise<boolean>;
  visibleAt(pid: number, windowId: number, pt: Px): Promise<boolean>;
  /** the window list is out of date (something was raised or clicked) */
  restacked(): void;
  /** a global screen point as desktop-scope input takes it, or null when it can't be given */
  desktopPx(pt: Px): Px | null;
  /** where a point of a window's latest picture is on the screen, or null when the window was never looked at */
  screenPoint(key: string, px: Px): Px | null;
  /** text in full, the rest sent again when Cua only got part of it through */
  typeAll(text: string, at: Record<string, unknown>): Promise<Said>;
  /**
   * Before a real wheel turn on a window: the window's picture as it is, and a watch to start once the turn is sent,
   * which ends when the window has taken the turn in (its picture changed and then stayed the same), at the latest
   * after a cap; it stops early once `stopped` says another step has taken the pointer over. Undefined where the
   * window can't be watched.
   */
  turnWatch?(pid: number, windowId: number): Promise<((stopped: () => boolean) => Promise<unknown>) | undefined>;
  log: Logger;
}

/** The element a point of the picture lands on: the smallest one around it. */
export function elementAt(elements: SeenElement[], px: Px): SeenElement | undefined {
  let hit: SeenElement | undefined;
  for (const e of elements) {
    const b = e.box;
    if (!b || px.x < b.x || px.y < b.y || px.x > b.x + b.w || px.y > b.y + b.h) continue;
    if (!hit?.box || b.w * b.h < hit.box.w * hit.box.h) hit = e;
  }
  return hit;
}

/** The scroll bar that moves what is under a point along `axis`: the nearest one past the point that spans it. */
export function scrollBarFor(elements: SeenElement[], px: Px, axis: 'x' | 'y'): SeenElement | undefined {
  let best: SeenElement | undefined;
  let gap = Infinity;
  for (const e of elements) {
    const b = e.box;
    if (e.role !== 'scroll bar' || !b || e.value === undefined) continue;
    const upright = b.h > b.w;
    if (upright !== (axis === 'y')) continue;
    const spans = upright ? px.y >= b.y && px.y <= b.y + b.h : px.x >= b.x && px.x <= b.x + b.w;
    const past = upright ? b.x + b.w - px.x : b.y + b.h - px.y;
    if (!spans || past < 0 || past >= gap) continue;
    best = e;
    gap = past;
  }
  return best;
}

const centre = (e: SeenElement): Px => ({ x: Math.round(e.box!.x + e.box!.w / 2), y: Math.round(e.box!.y + e.box!.h / 2) });
const boxKey = (e: SeenElement): string => (e.box ? [e.box.x, e.box.y, e.box.w, e.box.h].map(Math.round).join(',') : '');
const CLICKED = { text: 'Clicked.' };
/** how long the window manager gets to bring a window forward, and to hand it the keyboard once it is there (ms) */
const RAISE_MS = 250;
const KEYBOARD_MS = 40;

type Bounds = { x: number; y: number; width: number; height: number };

/**
 * Is the window at `at` of a front-first list of the windows on screen the one in front? A desktop's panel or dock
 * (XFCE's, KDE's, the one of an AppuBot Cloud computer) stays above every window, so the top of the stack is never
 * an app's window there. Such a window does not count: one above the window that covers none of it and is a strip
 * along an edge of the screen, no thicker than a panel (64 px, or 8% of the screen's shorter side). Any other window
 * above it does: it may cover the window or hold the keyboard.
 */
export function frontPastPanels(windows: { bounds?: Bounds }[], at: number, screen: { width: number; height: number } | null): boolean {
  const b = windows[at]?.bounds;
  if (at < 0 || !b) return false;
  if (at === 0) return true;
  if (!screen?.width || !screen.height) return false;
  const thin = Math.max(64, 0.08 * Math.min(screen.width, screen.height));
  return windows.slice(0, at).every((w) => {
    const o = w.bounds;
    if (!o) return false;
    const apart = o.x >= b.x + b.width || o.x + o.width <= b.x || o.y >= b.y + b.height || o.y + o.height <= b.y;
    const strip = (o.height <= thin && (o.y <= 1 || o.y + o.height >= screen.height - 1)) || (o.width <= thin && (o.x <= 1 || o.x + o.width >= screen.width - 1));
    return apart && strip;
  });
}

export class LinuxRoutes {
  /** each window's elements at its latest snapshot */
  private seen = new Map<string, SeenElement[]>();
  /** the text field a background click picked in a window; `focused` once a real click gave it the keyboard */
  private fields = new Map<string, SeenElement & { focused?: boolean }>();
  /** windows whose background keys or typing Cua refused: the refusal isn't paid for again */
  private refusedKeys = new Set<string>();
  /** how far one wheel tick moves a scroll bar (by window and the bar's place), once seen */
  private perTick = new Map<string, number>();
  /** a real wheel turn whose effect on its scroll bar the next look will show */
  private turned = new Map<string, { bar: string; from: number; ticks: number } | null>();
  /** the user's pointer, held after a wheel turn: where it goes back to, `cancel` to take that over, `gone` once it is back */
  private held: { to: Px; cancel: () => void; gone: Promise<void> } | undefined;
  /** a fixed hold after a wheel turn instead of the watch for the window to take it in (tests) */
  wheelHoldMs: number | null = null;
  /** the moment between the parts of a wheel turn to a page (tests) */
  wheelGapMs: number | null = null;
  constructor(private host: RouteHost) {}

  /** A fresh snapshot of a window: its elements replace the old ones, and what was remembered is found again in them. */
  looked(key: string, elements: SeenElement[]): void {
    this.seen.set(key, elements);
    const field = this.fields.get(key);
    if (field) {
      const again = elements.filter((e) => e.role === field.role && e.label === field.label && e.box)
        .sort((a, b) => Math.hypot(a.box!.x - field.box!.x, a.box!.y - field.box!.y) - Math.hypot(b.box!.x - field.box!.x, b.box!.y - field.box!.y))[0];
      if (again) this.fields.set(key, { ...again, focused: field.focused });
      else this.fields.delete(key);
    }
    const turn = this.turned.get(key);
    this.turned.delete(key);
    if (!turn) return;
    const now = Number(elements.find((e) => e.role === 'scroll bar' && boxKey(e) === turn.bar)?.value);
    const step = (now - turn.from) / turn.ticks;
    // a turn that ran into the end of the list moved the bar less than a full one: the longest seen is the tick's size
    const id = `${key}:${turn.bar}`;
    if (Number.isFinite(step) && step > 0) this.perTick.set(id, Math.max(step, this.perTick.get(id) ?? 0));
  }

  /** A bot's step on a window: its result when one of these routes took it, undefined to leave it to Cua's ladder. */
  async act(a: ComputerAction, o: ActOptions): Promise<{ text: string } | undefined> {
    if (a.pid === undefined || a.windowId === undefined) return undefined;
    const win = { pid: a.pid, windowId: a.windowId, key: `${a.pid}:${a.windowId}` };
    if (a.element) return a.type === 'type' ? this.typeInto(a, o, win).finally(() => this.host.restacked()) : undefined;
    const d = parseDetail(a.detail);
    const px = a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : undefined;
    try {
      switch (a.type) {
        case 'click':
          if (Array.isArray(d.modifiers) && d.modifiers.length) return undefined;
          return await this.click(a, o, win, px, { button: (d.button as string) ?? 'left', count: Number(d.count ?? 1) });
        case 'double_click': return await this.click(a, o, win, px, { button: 'left', count: 2 });
        case 'right_click': return await this.click(a, o, win, px, { button: 'right', count: 1 });
        case 'type': return await this.type(a, o, win);
        case 'key': case 'hotkey': return await this.key(a, o, win);
        case 'scroll': return await this.scroll(a, o, win, px, (d.direction as string) ?? 'down', Number(d.amount ?? 5));
        default: return undefined;
      }
    } finally {
      this.host.restacked();
    }
  }

  /** Is the window on top (on-screen mode raised it), so real input reaches it as it is? */
  private async onTop(o: ActOptions, win: { pid: number; windowId: number }): Promise<boolean> {
    return !o.borrow && (await this.host.isFront(win.pid, win.windowId).catch(() => false));
  }

  /**
   * Bring the window forward and run `send` once the window list shows it on top; false (nothing sent) when that
   * can't be shown. `keyboard`: the input is keystrokes, which follow the keyboard focus a moment after the restack.
   */
  private async inFront(win: { pid: number; windowId: number }, keyboard: boolean, send: () => Promise<unknown>): Promise<boolean> {
    let front = await this.host.isFront(win.pid, win.windowId).catch(() => false);
    if (!front) {
      await this.host.call('bring_to_front', { pid: win.pid, window_id: win.windowId });
      for (const end = Date.now() + RAISE_MS; !front && Date.now() < end;) {
        await sleep(8);
        this.host.restacked();
        front = await this.host.isFront(win.pid, win.windowId).catch(() => false);
      }
      if (!front) {
        this.host.log.debug('the window never showed on top: leaving foreground input to Cua');
        return false;
      }
      if (keyboard) await sleep(KEYBOARD_MS);
    }
    await send();
    return true;
  }

  /** A step that needs the front: in background mode inside the caller's borrow, which puts the user back after it. */
  private async fronted(o: ActOptions, win: { pid: number; windowId: number }, keyboard: boolean, send: () => Promise<unknown>): Promise<boolean> {
    // a borrow notes where the pointer is: the user's place, once a wheel turn has let go of it
    await this.held?.gone;
    if (!(await this.host.ordered().catch(() => false))) return false;
    const go = (): Promise<boolean> => this.inFront(win, keyboard, send);
    return o.borrow ? o.borrow(go) : go();
  }

  /**
   * Real input from the pointer at a screen point, the user's pointer put back after it (a borrow does that itself).
   * `hold`: made before the input, it gives what the pointer waits for after it before going back, without the step
   * waiting (a wheel turn, see WHEEL_HOLD_MS). Input that follows sooner goes out from where the pointer is, and the
   * user's place is still the one it goes back to.
   */
  private async pointer(o: ActOptions, send: () => Promise<unknown>, hold?: () => Promise<((stopped: () => boolean) => Promise<unknown>) | undefined>): Promise<void> {
    if (o.borrow) await this.held?.gone;
    const held = this.held;
    held?.cancel();
    const was = o.borrow || held ? undefined : this.parse<Px>(await this.host.call('get_cursor_position', {}).catch(() => undefined));
    const to = o.borrow ? null : held?.to ?? (was?.x !== undefined && was.y !== undefined ? this.host.desktopPx(was) : null);
    const put = async (): Promise<void> => { if (to) await this.host.call('move_cursor', { ...to, scope: 'desktop' }).catch(() => undefined); };
    const wait = to && hold ? await hold().catch(() => undefined) : undefined;
    try {
      await send();
    } catch (e) {
      await put();
      throw e;
    }
    if (!to || !wait) return put();
    let over = false;
    const mine = { to, cancel: (): void => undefined, gone: Promise.resolve() };
    mine.gone = new Promise<void>((done) => {
      mine.cancel = () => { over = true; if (this.held === mine) this.held = undefined; done(); };
      void wait(() => over).catch(() => undefined).then(async () => {
        if (over) return;
        over = true;
        if (this.held === mine) this.held = undefined;
        await put();
        done();
      });
    });
    this.held = mine;
  }

  private parse<T>(r: Said | undefined): T | undefined {
    try { return r?.structuredJson ? (JSON.parse(r.structuredJson) as T) : undefined; } catch { return undefined; }
  }

  private async click(a: ComputerAction, o: ActOptions, win: { pid: number; windowId: number; key: string }, px: Px | undefined, click: { button: string; count: number }): Promise<{ text: string } | undefined> {
    const at = o.pt ? this.host.desktopPx(o.pt) : null;
    if (!px || !o.pt || !at) return undefined;
    const real = async (): Promise<void> => {
      await this.pointer(o, () => this.host.call('click', { ...at, ...click, scope: 'desktop' }));
      // the keyboard is where the click landed now: in the field the bot works in, in another one or in a page (it
      // works there from here on), or on a control beside its field (which gets its click back before the next key)
      const field = this.fields.get(win.key);
      if (!field) return;
      const on = elementAt([field], px) === field;
      if (!on && (o.web || isTextField('linux', elementAt(this.seen.get(win.key) ?? [], px)?.role))) this.fields.delete(win.key);
      else this.fields.set(win.key, { ...field, focused: on });
    };
    const reaches = (): Promise<boolean> => this.host.visibleAt(win.pid, win.windowId, o.pt!).catch(() => false);
    if ((await this.onTop(o, win)) && (await reaches())) {
      await real();
      return CLICKED;
    }
    const hit = elementAt(this.seen.get(win.key) ?? [], px);
    const field = !o.web && !a.front && hit && !hit.web && isTextField('linux', hit.role) && click.button === 'left' && click.count === 1 ? hit : undefined;
    if (o.borrow && field) {
      this.fields.set(win.key, { ...field });
      return CLICKED;
    }
    // a native control behind the user's windows: its accessibility press, where the app has one
    if (o.borrow && !o.web && !a.front) {
      try {
        const r = await this.host.call('click', { x: px.x, y: px.y, ...click, pid: win.pid, window_id: win.windowId, delivery_mode: 'background' });
        if (!this.host.refused(r)) return CLICKED;
      } catch (e) {
        if (!this.host.refused(e)) throw e;
      }
    }
    return (await this.fronted(o, win, false, async () => { if (await reaches()) await real(); else throw new Error('Another window covers that point even with this one in front.'); })) ? CLICKED : undefined;
  }

  /** The remembered field gets the keyboard for real (a real click on it), once, before keystrokes that need it. */
  private async focusField(o: ActOptions, win: { pid: number; windowId: number; key: string }): Promise<void> {
    const field = this.fields.get(win.key);
    if (!field?.box || field.focused) return;
    const pt = this.host.screenPoint(win.key, centre(field));
    const at = pt && (await this.host.visibleAt(win.pid, win.windowId, pt).catch(() => false)) ? this.host.desktopPx(pt) : null;
    if (!at) return;
    await this.pointer(o, () => this.host.call('click', { ...at, button: 'left', count: 1, scope: 'desktop' }));
    this.fields.set(win.key, { ...field, focused: true });
  }

  private async type(a: ComputerAction, o: ActOptions, win: { pid: number; windowId: number; key: string }): Promise<{ text: string } | undefined> {
    const text = a.text ?? '';
    const field = this.fields.get(win.key);
    const keystrokes = (): Promise<unknown> => this.focusField(o, win).then(() => this.host.typeAll(text, { scope: 'desktop' }));
    if (await this.host.isFront(win.pid, win.windowId).catch(() => false)) {
      // typing into a window in front is the backend's own (real keystrokes, borrowed in background mode); only a
      // field picked while it was behind needs its click first
      if (!field || field.focused) return undefined;
      return (await this.fronted(o, win, true, keystrokes)) ? { text: 'Typed.' } : undefined;
    }
    if (!o.borrow) return undefined;
    // plain text into the field the bot picked: written straight into it, nothing comes forward
    if (field && !o.web && !a.front && !/[\n\t]/.test(text)) {
      try {
        await this.host.typeAll(text, { element_token: field.token, delivery_mode: 'background' });
        return { text: 'Typed.' };
      } catch (e) {
        this.host.log.debug('writing into the field failed, typing in front', errMsg(e));
      }
    } else if (!field && !o.web && !a.front && !this.refusedKeys.has(win.key)) {
      try {
        await this.host.typeAll(text, { pid: win.pid, window_id: win.windowId, delivery_mode: 'background' });
        return { text: 'Typed.' };
      } catch (e) {
        if (!this.host.refused(e)) throw e;
        this.refusedKeys.add(win.key);
      }
    }
    return (await this.fronted(o, win, true, keystrokes)) ? { text: 'Typed.' } : undefined;
  }

  /**
   * Text for a named field of a web page. A page only takes real keystrokes, and Cua's own foreground typing into an
   * element takes about a tenth of a second per character: the field is clicked for real and typed into instead.
   */
  private async typeInto(a: ComputerAction, o: ActOptions, win: { pid: number; windowId: number; key: string }): Promise<{ text: string } | undefined> {
    const seen = this.seen.get(win.key) ?? [];
    const el = seen.find((e) => e.token === a.element);
    if (!el?.box) return undefined;
    const mid = centre(el);
    if (!seen.some((e) => e.role === 'document web' && elementAt([e], mid))) {
      // An app's own field: the text is written straight into it (the common route), which leaves the keyboard where
      // it was. It is the field the bot is working in now, so a key that follows (Enter) is its: see focusField.
      this.fields.set(win.key, { ...el, focused: false });
      return undefined;
    }
    if (a.front) return undefined;
    const pt = this.host.screenPoint(win.key, mid);
    const at = pt ? this.host.desktopPx(pt) : null;
    if (!pt || !at) return undefined;
    let sent = false;
    const send = async (): Promise<void> => {
      if (!(await this.host.visibleAt(win.pid, win.windowId, pt).catch(() => false))) return;
      await this.pointer(o, () => this.host.call('click', { ...at, button: 'left', count: 1, scope: 'desktop' }));
      // the click gave this field the keyboard: it is the one the bot works in now
      this.fields.set(win.key, { ...el, focused: true });
      await this.host.typeAll(a.text ?? '', { scope: 'desktop' });
      sent = true;
    };
    if (await this.onTop(o, win)) await send();
    else await this.fronted(o, win, true, send);
    return sent ? { text: 'Typed.' } : undefined;
  }

  private async key(a: ComputerAction, o: ActOptions, win: { pid: number; windowId: number; key: string }): Promise<{ text: string } | undefined> {
    const keys = (a.key ?? '').split('+').map((s) => s.trim()).filter(Boolean).map((k, i, all) => (i < all.length - 1 ? cuaModifier(k, 'linux') : k));
    if (!keys.length) return undefined;
    const field = this.fields.get(win.key);
    const press = (): Promise<unknown> => this.focusField(o, win).then(() => (keys.length < 2
      ? this.host.call('press_key', { key: keys[0], scope: 'desktop' })
      : this.host.call('hotkey', { keys, scope: 'desktop' })));
    if (await this.onTop(o, win)) {
      if (!field || field.focused) return undefined;
      await press();
      return { text: 'ok' };
    }
    if (!o.borrow) return undefined;
    // Enter in the picked field is the field's own "activate": Cua presses that action for a click on it
    if (field?.box && !a.front && keys.length === 1 && /^(enter|return)$/i.test(keys[0]!) && field.actions?.includes('activate')) {
      const at = centre(field);
      const r = await this.host.call('click', { ...at, button: 'left', count: 1, pid: win.pid, window_id: win.windowId, delivery_mode: 'background' }).catch(() => undefined);
      if (r && !r.isError && /action=activate/.test(r.text)) return { text: 'ok' };
    }
    if (!field && !a.front && !this.refusedKeys.has(win.key)) {
      try {
        const where = { pid: win.pid, window_id: win.windowId, delivery_mode: 'background' };
        const r = await (keys.length < 2 ? this.host.call('press_key', { key: keys[0], ...where }) : this.host.call('hotkey', { keys, ...where }));
        if (!this.host.refused(r)) return { text: 'ok' };
      } catch (e) {
        if (!this.host.refused(e)) throw e;
      }
      this.refusedKeys.add(win.key);
    }
    return (await this.fronted(o, win, true, press)) ? { text: 'ok' } : undefined;
  }

  private async scroll(a: ComputerAction, o: ActOptions, win: { pid: number; windowId: number; key: string }, px: Px | undefined, direction: string, amount: number): Promise<{ text: string } | undefined> {
    const at = o.pt ? this.host.desktopPx(o.pt) : null;
    if (!px || !o.pt || !at) return undefined;
    const ticks = (direction === 'up' || direction === 'left' ? -1 : 1) * amount;
    const bar = o.web ? undefined : scrollBarFor(this.seen.get(win.key) ?? [], px, direction === 'left' || direction === 'right' ? 'x' : 'y');
    const id = bar ? `${win.key}:${boxKey(bar)}` : '';
    const fixed = this.wheelHoldMs ?? WHEEL_HOLD_MS;
    // (a caller that watches the window come to rest itself says when: nothing more is watched for it here)
    const rested = o.rested;
    const hold = async (): Promise<((stopped: () => boolean) => Promise<unknown>) | undefined> =>
      (rested ? () => rested : undefined)
      ?? (this.wheelHoldMs === null ? await this.host.turnWatch?.(win.pid, win.windowId) : undefined) ?? (fixed ? () => sleep(fixed) : undefined);
    const real = async (): Promise<void> => {
      const send = (lines: number): Promise<Said> => this.host.call('scroll', { ...at, direction, amount: lines, scope: 'desktop' });
      // (a page: a few lines at a time, see WEB_WHEEL_LINES)
      const turn = async (): Promise<void> => {
        for (let left = amount; left > 0; left -= WEB_WHEEL_LINES) {
          if (left < amount) await sleep(this.wheelGapMs ?? WEB_WHEEL_GAP_MS);
          await send(Math.min(WEB_WHEEL_LINES, left));
        }
      };
      await this.pointer(o, o.web ? turn : () => send(amount), hold);
      // one turn of one bar since the last look tells how far a tick moves it; anything more is left unlearned
      const from = Number(bar?.value);
      this.turned.set(win.key, bar && !this.turned.has(win.key) && Number.isFinite(from) ? { bar: boxKey(bar), from, ticks } : null);
    };
    if ((await this.onTop(o, win)) && (await this.host.visibleAt(win.pid, win.windowId, o.pt).catch(() => false))) {
      await real();
      return { text: 'ok' };
    }
    const step = this.perTick.get(id);
    // behind the user's windows: the scroll bar's own position, when this bar's step is known and nothing moved it since the look
    if (o.borrow && bar && step && !a.front && !this.turned.has(win.key)) {
      const to = Math.max(0, Number(bar.value) + ticks * step);
      const r = await this.host.call('set_value', { element_token: bar.token, value: String(Math.round(to)) }).catch(() => undefined);
      if (r && !r.isError) {
        const read = /read back '(-?[\d.]+)'/.exec(r.text);
        bar.value = read ? read[1]! : String(to);
        return { text: 'ok' };
      }
    }
    return (await this.fronted(o, win, false, real)) ? { text: 'ok' } : undefined;
  }
}
