import { describe, expect, it } from 'vitest';
import type { ComputerAction } from '@appubot/protocol';
import { silentLogger, sleep } from '../util';
import type { ActOptions, Borrow } from './computerBackend';
import { LinuxRoutes, elementAt, frontPastPanels, scrollBarFor, type RouteHost, type SeenElement } from './cuaLinux';

/* The Linux (X11) routes: what goes out for a bot's step on a window in front, and on one behind the user's. */

type Call = { name: string; args: Record<string, unknown> };
type Said = { text: string; isError?: boolean; structuredJson?: string };

const KEY = '7:9';
const AT = { pid: 7, windowId: 9 };
const BUTTON: SeenElement = { token: 's1:1', role: 'push button', label: 'Go', actions: ['click'], box: { x: 40, y: 10, w: 60, h: 20 } };
const FIELD: SeenElement = { token: 's1:2', role: 'text', label: 'Name', actions: ['activate'], box: { x: 40, y: 50, w: 200, h: 20 } };
const BAR: SeenElement = { token: 's1:9', role: 'scroll bar', value: '0.0', box: { x: 300, y: 100, w: 6, h: 300 } };

/** The routes over a pretend desktop: `front` is whether the bot's window is on top (bring_to_front puts it there). */
function desk(o: { front?: boolean; ordered?: boolean; on?: Record<string, (args: Record<string, unknown>) => Said> } = {}) {
  const calls: Call[] = [];
  const order: string[] = [];
  let front = !!o.front;
  const host: RouteHost = {
    call: async (name, args) => {
      calls.push({ name, args });
      if (name === 'bring_to_front') front = true;
      if (o.on?.[name]) return o.on[name]!(args);
      return name === 'get_cursor_position' ? { text: 'ok', structuredJson: JSON.stringify({ x: 5, y: 6 }) } : { text: 'ok' };
    },
    refused: (r) => /refused/.test(r instanceof Error ? r.message : (r as Said | undefined)?.text ?? ''),
    ordered: async () => o.ordered !== false,
    isFront: async () => front,
    visibleAt: async () => front,
    restacked: () => undefined,
    desktopPx: (pt) => pt,
    screenPoint: (_key, px) => ({ x: px.x + 100, y: px.y + 50 }),
    typeAll: async (text, at) => { calls.push({ name: 'type_text', args: { text, ...at } }); return { text: 'ok' }; },
    log: silentLogger,
  };
  // background mode's borrow: the user's window is back on top after it
  const borrow: Borrow = async (send) => {
    order.push('wait');
    try { return await send(); } finally { front = false; order.push('back'); }
  };
  const routes = new LinuxRoutes(host);
  const names = (): string[] => calls.map((c) => (c.args.scope === 'desktop' ? `${c.name} desktop` : c.args.delivery_mode ? `${c.name} ${String(c.args.delivery_mode)}` : c.name));
  return { routes, calls, order, names, toBack: () => { front = false; }, behind: { desktop: false, borrow } as ActOptions, onScreen: { desktop: false, front: true } as ActOptions };
}
const act = (a: Partial<ComputerAction> & { type: ComputerAction['type'] }): ComputerAction => ({ ...AT, ...a }) as ComputerAction;
const at = (el: SeenElement): { x: number; y: number } => ({ x: el.box!.x + 10, y: el.box!.y + 10 });
const pt = (el: SeenElement): { x: number; y: number } => ({ x: at(el).x + 100, y: at(el).y + 50 });

describe('finding elements in a window snapshot', () => {
  it('takes the smallest element around a point', () => {
    const pane: SeenElement = { token: 's1:0', role: 'panel', box: { x: 0, y: 0, w: 400, h: 400 } };
    expect(elementAt([pane, FIELD, BUTTON], { x: 50, y: 60 })).toBe(FIELD);
    expect(elementAt([pane, FIELD, BUTTON], { x: 350, y: 350 })).toBe(pane);
    expect(elementAt([FIELD, BUTTON], { x: 350, y: 350 })).toBeUndefined();
  });

  it('takes the nearest scroll bar past the point that runs along the turn', () => {
    const far: SeenElement = { ...BAR, token: 's1:8', box: { x: 600, y: 0, w: 6, h: 500 } };
    const flat: SeenElement = { ...BAR, token: 's1:7', box: { x: 0, y: 400, w: 300, h: 6 } };
    expect(scrollBarFor([far, flat, BAR], { x: 100, y: 200 }, 'y')).toBe(BAR);
    expect(scrollBarFor([far, flat, BAR], { x: 100, y: 200 }, 'x')).toBe(flat);
    // beside no bar: above the nearer one, the one that spans the point is the far one
    expect(scrollBarFor([far, BAR], { x: 100, y: 50 }, 'y')).toBe(far);
    expect(scrollBarFor([{ ...BAR, value: undefined }], { x: 100, y: 200 }, 'y')).toBeUndefined();
  });
});

describe('a window in front (on-screen mode)', () => {
  it('clicks and scrolls with real input, and puts the pointer back', async () => {
    const d = desk({ front: true });
    d.routes.looked(KEY, [BUTTON, FIELD, BAR]);
    expect(await d.routes.act(act({ type: 'click', ...at(BUTTON) }), { ...d.onScreen, pt: pt(BUTTON) })).toEqual({ text: 'Clicked.' });
    expect(d.names()).toEqual(['get_cursor_position', 'click desktop', 'move_cursor desktop']);
    expect(d.calls[1]!.args).toMatchObject({ ...pt(BUTTON), button: 'left', count: 1 });
    expect(d.calls[2]!.args).toMatchObject({ x: 5, y: 6 });
    d.calls.length = 0;
    d.routes.wheelHoldMs = 0;
    expect(await d.routes.act(act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction: 'up', amount: 2 }) }), { ...d.onScreen, pt: { x: 200, y: 250 } })).toEqual({ text: 'ok' });
    expect(d.names()).toEqual(['get_cursor_position', 'scroll desktop', 'move_cursor desktop']);
    expect(d.calls[1]!.args).toMatchObject({ x: 200, y: 250, direction: 'up', amount: 2 });
  });

  it('leaves the pointer on the list a moment after a wheel turn (an app drops what it has not taken in when the pointer leaves), without the step waiting', async () => {
    const d = desk({ front: true });
    d.routes.looked(KEY, [BUTTON, FIELD, BAR]);
    d.routes.wheelHoldMs = 30;
    const turn = act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction: 'down', amount: 50 }) });
    await d.routes.act(turn, { ...d.onScreen, pt: { x: 200, y: 250 } });
    expect(d.names()).toEqual(['get_cursor_position', 'scroll desktop']);
    // a turn that follows at once goes out from where the pointer is: nothing is read or put back in between
    await d.routes.act(turn, { ...d.onScreen, pt: { x: 200, y: 250 } });
    expect(d.names()).toEqual(['get_cursor_position', 'scroll desktop', 'scroll desktop']);
    await sleep(80);
    expect(d.names()).toEqual(['get_cursor_position', 'scroll desktop', 'scroll desktop', 'move_cursor desktop']);
    expect(d.calls[3]!.args).toMatchObject({ x: 5, y: 6 });
  });

  it('sends a wheel turn to a page a few lines at a time (a browser takes many at once as one page, now and then), and to an app at once', async () => {
    const d = desk({ front: true });
    d.routes.looked(KEY, [BUTTON, FIELD, BAR]);
    d.routes.wheelHoldMs = 0;
    d.routes.wheelGapMs = 0;
    const turn = act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction: 'down', amount: 10 }) });
    await d.routes.act(turn, { ...d.onScreen, web: true, pt: { x: 200, y: 250 } });
    const sent = (): unknown[] => d.calls.filter((c) => c.name === 'scroll').map((c) => c.args.amount);
    expect(sent()).toEqual([3, 3, 3, 1]);
    // (one pointer for the whole turn: read before its first part, put back after its last)
    expect(d.names().filter((n) => n !== 'scroll desktop')).toEqual(['get_cursor_position', 'move_cursor desktop']);
    d.calls.length = 0;
    await d.routes.act(turn, { ...d.onScreen, pt: { x: 200, y: 250 } });
    expect(sent()).toEqual([10]);
  });

  it('puts the pointer back once the window has taken a wheel turn in, read from the window before the turn', async () => {
    const d = desk({ front: true });
    d.routes.looked(KEY, [BUTTON, FIELD, BAR]);
    let taken = (): void => undefined;
    const stops: (() => boolean)[] = [];
    (d.routes as unknown as { host: RouteHost }).host.turnWatch = async () => {
      d.calls.push({ name: 'picture', args: {} });
      return (stopped) => { stops.push(stopped); return new Promise<void>((done) => { taken = done; }); };
    };
    const turn = act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction: 'down', amount: 50 }) });
    await d.routes.act(turn, { ...d.onScreen, pt: { x: 200, y: 250 } });
    expect(d.names()).toEqual(['get_cursor_position', 'picture', 'scroll desktop']);
    await sleep(150);
    expect(d.names()).toHaveLength(3);
    taken();
    await sleep(5);
    expect(d.names()).toEqual(['get_cursor_position', 'picture', 'scroll desktop', 'move_cursor desktop']);
    expect(d.calls[3]!.args).toMatchObject({ x: 5, y: 6 });
    // a turn that follows at once takes the pointer over: the watch before it stops, and only the newest one puts it back
    d.calls.length = 0;
    await d.routes.act(turn, { ...d.onScreen, pt: { x: 200, y: 250 } });
    const first = taken;
    await d.routes.act(turn, { ...d.onScreen, pt: { x: 200, y: 250 } });
    expect(stops.map((s) => s())).toEqual([true, true, false]);
    first();
    await sleep(5);
    expect(d.names()).toEqual(['get_cursor_position', 'picture', 'scroll desktop', 'picture', 'scroll desktop']);
    taken();
    await sleep(5);
    expect(d.names().at(-1)).toBe('move_cursor desktop');
    expect(d.calls.at(-1)!.args).toMatchObject({ x: 5, y: 6 });
  });

  it('leaves the pointer on the list until a caller that watches the window itself has seen it at rest', async () => {
    const d = desk({ front: true });
    d.routes.looked(KEY, [BUTTON, FIELD, BAR]);
    let watched = false;
    (d.routes as unknown as { host: RouteHost }).host.turnWatch = async () => { watched = true; return () => Promise.resolve(); };
    let rest = (): void => undefined;
    const rested = new Promise<void>((done) => { rest = done; });
    await d.routes.act(act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction: 'down', amount: 50 }) }), { ...d.onScreen, pt: { x: 200, y: 250 }, rested });
    await sleep(120);
    expect(d.names()).toEqual(['get_cursor_position', 'scroll desktop']);
    expect(watched).toBe(false);
    rest();
    await sleep(5);
    expect(d.names()).toEqual(['get_cursor_position', 'scroll desktop', 'move_cursor desktop']);
  });

  it("puts the pointer back where the user had it after a click that follows a wheel turn at once, not where the turn left it", async () => {
    const d = desk({ front: true });
    d.routes.looked(KEY, [BUTTON, FIELD, BAR]);
    d.routes.wheelHoldMs = 30;
    await d.routes.act(act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction: 'down', amount: 5 }) }), { ...d.onScreen, pt: { x: 200, y: 250 } });
    await d.routes.act(act({ type: 'click', ...at(BUTTON) }), { ...d.onScreen, pt: pt(BUTTON) });
    expect(d.names()).toEqual(['get_cursor_position', 'scroll desktop', 'click desktop', 'move_cursor desktop']);
    expect(d.calls[3]!.args).toMatchObject({ x: 5, y: 6 });
    await sleep(80);
    expect(d.names()).toHaveLength(4);
  });

  it("lets a wheel turn's pointer go back before a step that borrows the front", async () => {
    const d = desk({ front: true });
    d.routes.looked(KEY, [BUTTON, FIELD, BAR]);
    d.routes.wheelHoldMs = 30;
    await d.routes.act(act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction: 'down', amount: 5 }) }), { ...d.onScreen, pt: { x: 200, y: 250 } });
    d.toBack();
    await d.routes.act(act({ type: 'click', ...at(BUTTON) }), { ...d.behind, web: true, pt: pt(BUTTON) });
    expect(d.names().slice(0, 4)).toEqual(['get_cursor_position', 'scroll desktop', 'move_cursor desktop', 'bring_to_front']);
  });

  it("leaves typing and keys to the backend's own real keystrokes", async () => {
    const d = desk({ front: true });
    d.routes.looked(KEY, [BUTTON, FIELD]);
    expect(await d.routes.act(act({ type: 'type', text: 'hi' }), d.onScreen)).toBeUndefined();
    expect(await d.routes.act(act({ type: 'key', key: 'enter' }), d.onScreen)).toBeUndefined();
    expect(d.calls).toEqual([]);
  });

  it('types into a named field of a page by clicking it for real first', async () => {
    const d = desk({ front: true });
    const page: SeenElement = { token: 's1:0', role: 'document web', box: { x: 0, y: 0, w: 800, h: 600 } };
    const search: SeenElement = { token: 's1:5', role: 'entry', label: 'Search', box: { x: 100, y: 100, w: 200, h: 30 } };
    d.routes.looked(KEY, [page, search, { ...FIELD, box: { x: 0, y: 700, w: 200, h: 20 } }]);
    expect(await d.routes.act(act({ type: 'type', element: 's1:5', text: 'cats' }), d.onScreen)).toEqual({ text: 'Typed.' });
    expect(d.names()).toEqual(['get_cursor_position', 'click desktop', 'move_cursor desktop', 'type_text desktop']);
    expect(d.calls[1]!.args).toMatchObject({ x: 300, y: 165 });
    expect(d.calls[3]!.args).toMatchObject({ text: 'cats' });
    // a native field takes text through accessibility: the backend's own
    d.calls.length = 0;
    expect(await d.routes.act(act({ type: 'type', element: 's1:2', text: 'cats' }), d.onScreen)).toBeUndefined();
    expect(d.calls).toEqual([]);
  });

  it("makes a named field of an app the one the keys that follow go to: Enter after typing into it gets the field's click first", async () => {
    const d = desk({ front: true });
    d.routes.looked(KEY, [BUTTON, FIELD]);
    // the text is written straight into the field (the backend's own), which leaves the keyboard where it was
    expect(await d.routes.act(act({ type: 'type', element: 's1:2', text: 'cats' }), d.onScreen)).toBeUndefined();
    expect(await d.routes.act(act({ type: 'key', key: 'enter' }), d.onScreen)).toEqual({ text: 'ok' });
    expect(d.names()).toEqual(['get_cursor_position', 'click desktop', 'move_cursor desktop', 'press_key desktop']);
    expect(d.calls[1]!.args).toMatchObject({ x: 240, y: 110 });
    expect(d.calls[3]!.args).toMatchObject({ key: 'enter' });
    // it has the keyboard now: the next key is the backend's own again
    d.calls.length = 0;
    expect(await d.routes.act(act({ type: 'key', key: 'tab' }), d.onScreen)).toBeUndefined();
    expect(d.calls).toEqual([]);
  });

  it('types where a click went after typing into another field by name: a page, or another field of an app', async () => {
    const d = desk({ front: true });
    const page: SeenElement = { token: 's1:0', role: 'document web', box: { x: 0, y: 0, w: 800, h: 600 } };
    const name: SeenElement = { token: 's1:5', role: 'entry', label: 'Name', box: { x: 100, y: 100, w: 200, h: 30 } };
    const email: SeenElement = { token: 's1:6', role: 'entry', label: 'Email', box: { x: 100, y: 200, w: 200, h: 30 } };
    d.routes.looked(KEY, [page, name, email]);
    await d.routes.act(act({ type: 'type', element: 's1:5', text: 'Ada' }), d.onScreen);
    expect(await d.routes.act(act({ type: 'click', ...at(email) }), { ...d.onScreen, web: true, pt: pt(email) })).toEqual({ text: 'Clicked.' });
    d.calls.length = 0;
    // the keyboard is in Email: the text is the backend's own real keystrokes, with no click back on Name
    expect(await d.routes.act(act({ type: 'type', text: 'ada@example.com' }), d.onScreen)).toBeUndefined();
    expect(d.calls).toEqual([]);

    const other: SeenElement = { ...FIELD, token: 's1:3', label: 'City', box: { x: 40, y: 90, w: 200, h: 20 } };
    const app = desk({ front: true });
    app.routes.looked(KEY, [BUTTON, FIELD, other]);
    await app.routes.act(act({ type: 'type', element: 's1:2', text: 'Ada' }), app.onScreen);
    await app.routes.act(act({ type: 'click', ...at(other) }), { ...app.onScreen, pt: pt(other) });
    app.calls.length = 0;
    expect(await app.routes.act(act({ type: 'type', text: 'Pune' }), app.onScreen)).toBeUndefined();
    expect(app.calls).toEqual([]);
    // a click on a button beside the field leaves the field the bot's: its click comes back before the next key
    await app.routes.act(act({ type: 'type', element: 's1:2', text: 'Ada' }), app.onScreen);
    await app.routes.act(act({ type: 'click', ...at(BUTTON) }), { ...app.onScreen, pt: pt(BUTTON) });
    app.calls.length = 0;
    expect(await app.routes.act(act({ type: 'key', key: 'enter' }), app.onScreen)).toEqual({ text: 'ok' });
    expect(app.names()).toEqual(['get_cursor_position', 'click desktop', 'move_cursor desktop', 'press_key desktop']);
  });

  it('knows a page field it typed into has the keyboard: the keys that follow go out as they are', async () => {
    const d = desk({ front: true });
    const page: SeenElement = { token: 's1:0', role: 'document web', box: { x: 0, y: 0, w: 800, h: 600 } };
    const search: SeenElement = { token: 's1:5', role: 'entry', label: 'Search', box: { x: 100, y: 100, w: 200, h: 30 } };
    d.routes.looked(KEY, [page, search, FIELD]);
    // another field was typed into before
    await d.routes.act(act({ type: 'type', element: 's1:2', text: 'Ada' }), d.onScreen);
    await d.routes.act(act({ type: 'type', element: 's1:5', text: 'cats' }), d.onScreen);
    d.calls.length = 0;
    expect(await d.routes.act(act({ type: 'key', key: 'enter' }), d.onScreen)).toBeUndefined();
    expect(d.calls).toEqual([]);
  });
});

describe("a window behind the user's (background mode)", () => {
  it('holds a click on a text field: the typing goes into that field, and Enter is its own action', async () => {
    const d = desk({ on: { click: () => ({ text: 'hit: text "Name" action=activate' }) } });
    d.routes.looked(KEY, [BUTTON, FIELD]);
    expect(await d.routes.act(act({ type: 'click', ...at(FIELD) }), { ...d.behind, pt: pt(FIELD) })).toEqual({ text: 'Clicked.' });
    expect(d.calls).toEqual([]);
    expect(await d.routes.act(act({ type: 'type', text: 'hi' }), d.behind)).toEqual({ text: 'Typed.' });
    expect(d.calls).toEqual([{ name: 'type_text', args: { text: 'hi', element_token: 's1:2', delivery_mode: 'background' } }]);
    d.calls.length = 0;
    expect(await d.routes.act(act({ type: 'key', key: 'enter' }), d.behind)).toEqual({ text: 'ok' });
    expect(d.calls).toEqual([{ name: 'click', args: { x: 140, y: 60, button: 'left', count: 1, pid: 7, window_id: 9, delivery_mode: 'background' } }]);
    // nothing came to the front for any of it
    expect(d.order).toEqual([]);
  });

  it("presses Enter in a field of an app it typed into by name as the field's own action", async () => {
    const d = desk({ on: { click: () => ({ text: 'hit: text "Name" action=activate' }) } });
    d.routes.looked(KEY, [BUTTON, FIELD]);
    expect(await d.routes.act(act({ type: 'type', element: 's1:2', text: 'hi' }), d.behind)).toBeUndefined();
    expect(await d.routes.act(act({ type: 'key', key: 'enter' }), d.behind)).toEqual({ text: 'ok' });
    expect(d.calls).toEqual([{ name: 'click', args: { x: 140, y: 60, button: 'left', count: 1, pid: 7, window_id: 9, delivery_mode: 'background' } }]);
    expect(d.order).toEqual([]);
  });

  it('finds the picked field again in the next snapshot, by its role, name and place', async () => {
    const d = desk();
    d.routes.looked(KEY, [BUTTON, FIELD]);
    await d.routes.act(act({ type: 'click', ...at(FIELD) }), { ...d.behind, pt: pt(FIELD) });
    d.routes.looked(KEY, [{ ...FIELD, token: 's2:4', box: { x: 40, y: 54, w: 200, h: 20 } }, { ...FIELD, token: 's2:6', box: { x: 40, y: 300, w: 200, h: 20 } }]);
    await d.routes.act(act({ type: 'type', text: 'hi' }), d.behind);
    expect(d.calls.at(-1)!.args).toMatchObject({ element_token: 's2:4' });
  });

  it('gives a field picked behind its real click before a key that must go out for real', async () => {
    const d = desk();
    d.routes.looked(KEY, [BUTTON, FIELD]);
    await d.routes.act(act({ type: 'click', ...at(FIELD) }), { ...d.behind, pt: pt(FIELD) });
    expect(await d.routes.act(act({ type: 'key', key: 'cmd+a' }), d.behind)).toEqual({ text: 'ok' });
    expect(d.names()).toEqual(['bring_to_front', 'click desktop', 'hotkey desktop']);
    expect(d.calls[1]!.args).toMatchObject({ x: 240, y: 110 });
    expect(d.calls[2]!.args).toMatchObject({ keys: ['ctrl', 'a'] });
    expect(d.order).toEqual(['wait', 'back']);
  });

  it("presses a native control through accessibility, and for real inside the borrow when that is refused", async () => {
    const d = desk();
    d.routes.looked(KEY, [BUTTON, FIELD]);
    expect(await d.routes.act(act({ type: 'click', ...at(BUTTON) }), { ...d.behind, pt: pt(BUTTON) })).toEqual({ text: 'Clicked.' });
    expect(d.names()).toEqual(['click background']);
    expect(d.order).toEqual([]);

    const no = desk({ on: { click: (a) => (a.delivery_mode === 'background' ? { text: 'refused in the background' } : { text: 'ok' }) } });
    no.routes.looked(KEY, [BUTTON, FIELD]);
    expect(await no.routes.act(act({ type: 'click', ...at(BUTTON) }), { ...no.behind, pt: pt(BUTTON) })).toEqual({ text: 'Clicked.' });
    expect(no.names()).toEqual(['click background', 'bring_to_front', 'click desktop']);
    expect(no.order).toEqual(['wait', 'back']);
  });

  it('clicks a page for real inside the borrow, once the window shows on top', async () => {
    const d = desk();
    d.routes.looked(KEY, [BUTTON]);
    expect(await d.routes.act(act({ type: 'click', ...at(BUTTON) }), { ...d.behind, web: true, pt: pt(BUTTON) })).toEqual({ text: 'Clicked.' });
    expect(d.names()).toEqual(['bring_to_front', 'click desktop']);
    expect(d.order).toEqual(['wait', 'back']);
  });

  it("sends nothing where the windows' order can't be read", async () => {
    const d = desk({ ordered: false });
    d.routes.looked(KEY, [BUTTON]);
    expect(await d.routes.act(act({ type: 'click', ...at(BUTTON) }), { ...d.behind, web: true, pt: pt(BUTTON) })).toBeUndefined();
    expect(d.calls).toEqual([]);
  });

  it("scrolls a list by its scroll bar once a real turn has shown how far a tick moves it", async () => {
    const d = desk({ on: { set_value: () => ({ text: "set the value, read back '500.0'" }) } });
    const down = act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction: 'down', amount: 5 }) });
    const o = { ...d.behind, pt: { x: 200, y: 250 } };
    d.routes.looked(KEY, [BUTTON, BAR]);
    // the first turn of this bar goes out for real, inside the borrow
    expect(await d.routes.act(down, o)).toEqual({ text: 'ok' });
    expect(d.names()).toEqual(['bring_to_front', 'scroll desktop']);
    expect(d.order).toEqual(['wait', 'back']);
    // the next look shows the bar 250 further: 50 a tick
    d.routes.looked(KEY, [BUTTON, { ...BAR, token: 's2:9', value: '250.0' }]);
    d.calls.length = 0;
    expect(await d.routes.act(down, o)).toEqual({ text: 'ok' });
    expect(d.calls).toEqual([{ name: 'set_value', args: { element_token: 's2:9', value: '500' } }]);
    // and again from where the bar said it is now, without another look
    await d.routes.act(act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction: 'up', amount: 2 }) }), o);
    expect(d.calls.at(-1)).toEqual({ name: 'set_value', args: { element_token: 's2:9', value: '400' } });
    expect(d.order).toEqual(['wait', 'back']);
  });

  it('keeps the longest turn seen as the size of a tick (a turn into the end of a list is shorter)', async () => {
    const d = desk({ front: true });
    const turn = (direction: string, amount: number): ComputerAction => act({ type: 'scroll', x: 100, y: 200, detail: JSON.stringify({ direction, amount }) });
    const where = { x: 200, y: 250 };
    d.routes.looked(KEY, [BAR]);
    await d.routes.act(turn('down', 5), { ...d.onScreen, pt: where });
    d.routes.looked(KEY, [{ ...BAR, value: '250.0' }]);
    // this one runs into the end of the list
    await d.routes.act(turn('down', 5), { ...d.onScreen, pt: where });
    d.routes.looked(KEY, [{ ...BAR, value: '260.0' }]);
    d.toBack();
    d.calls.length = 0;
    await d.routes.act(turn('up', 2), { ...d.behind, pt: where });
    expect(d.calls).toEqual([{ name: 'set_value', args: { element_token: 's1:9', value: '160' } }]);
  });
});

describe('which window is in front on Linux', () => {
  const screen = { width: 1440, height: 900 };
  const app = { bounds: { x: 100, y: 80, width: 900, height: 600 } };
  const panel = { bounds: { x: 0, y: 840, width: 1440, height: 60 } };
  const other = { bounds: { x: 1010, y: 80, width: 400, height: 600 } };

  it('is the top of the stack', () => {
    expect(frontPastPanels([app, other], 0, screen)).toBe(true);
    expect(frontPastPanels([other, app], 1, screen)).toBe(false);
    expect(frontPastPanels([other], -1, screen)).toBe(false);
  });

  it("looks past a desktop's panel or dock: a strip along an edge of the screen that covers none of the window", () => {
    expect(frontPastPanels([panel, app, other], 1, screen)).toBe(true);
    expect(frontPastPanels([{ bounds: { x: 0, y: 0, width: 1440, height: 28 } }, { bounds: { x: 1380, y: 28, width: 60, height: 812 } }, panel, app], 3, screen)).toBe(true);
    // a window that fills the screen down to the panel
    expect(frontPastPanels([panel, { bounds: { x: 0, y: 0, width: 1440, height: 840 } }], 1, screen)).toBe(true);
  });

  it('does not look past another window above it, though it covers none of it (it may hold the keyboard)', () => {
    expect(frontPastPanels([other, app], 1, screen)).toBe(false);
    expect(frontPastPanels([panel, other, app], 2, screen)).toBe(false);
  });

  it('does not look past a strip that covers part of the window, nor past anything while the screen is not known', () => {
    expect(frontPastPanels([panel, { bounds: { x: 100, y: 300, width: 900, height: 600 } }], 1, screen)).toBe(false);
    expect(frontPastPanels([panel, app], 1, null)).toBe(false);
  });
});
