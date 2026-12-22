import { describe, expect, it } from 'vitest';
import type { ComputerAction } from '@appubot/protocol';
import { silentLogger } from '../util';
import { CuaBackend, type Borrow } from './computer';
import { WindowsWindow, coveredInBackground, staleToken, watchSettle } from './cuaWindows';

/* Computer use on Windows: the quick routes a look at a window opens, and what stays in the background. */

type Call = { name: string; args: Record<string, unknown> };
interface Res { text: string; images: { mimeType: string; dataBase64: string }[]; isError: boolean; structuredJson?: string; errorCode?: string }
const ok = (structured?: unknown, text = 'ok'): Res => ({ text, images: [], isError: false, structuredJson: structured === undefined ? undefined : JSON.stringify(structured) });
const refusal = (code: string): Res => ({ text: code + ': no input was sent', images: [], isError: true, errorCode: code });
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const AT = { pid: 42, windowId: 7 };

/** A native window as Cua walks it: a button, a text field, and a list of rows with a scroll bar. */
const NATIVE = [
  { element_index: 0, element_token: 's1:0', role: 'Button', label: 'Press', actions: ['invoke'], frame: { x: 84, y: 159, w: 120, h: 30 }, screenshot_frame: { x: 16, y: 68, w: 120, h: 30 } },
  { element_index: 1, element_token: 's1:1', role: 'Pane', label: 'Rows', actions: ['scroll'], frame: { x: 84, y: 233, w: 572, h: 292 }, screenshot_frame: { x: 16, y: 142, w: 572, h: 292 } },
  { element_index: 2, element_token: 's1:2', role: 'Button', label: 'Row 0', parent_index: 1, actions: ['invoke'], frame: { x: 92, y: 233, w: 200, h: 26 }, screenshot_frame: { x: 24, y: 142, w: 200, h: 26 } },
  { element_index: 3, element_token: 's1:3', role: 'Edit', label: 'Field', actions: ['set_value'], frame: { x: 84, y: 199, w: 300, h: 20 }, screenshot_frame: { x: 16, y: 108, w: 300, h: 20 } },
];
/** A page in a browser window: everything is web content. */
const PAGE = [
  { element_index: 0, element_token: 's1:0', role: 'Document', label: 'Bench Page', in_web_content: true, actions: ['set_value', 'text', 'scroll'], frame: { x: 0, y: 30, w: 604, h: 421 }, screenshot_frame: { x: 0, y: 30, w: 604, h: 421 } },
  { element_index: 1, element_token: 's1:1', role: 'Button', label: 'Press', in_web_content: true, parent_index: 0, actions: ['invoke'], frame: { x: 12, y: 64, w: 580, h: 36 }, screenshot_frame: { x: 12, y: 64, w: 580, h: 36 } },
  { element_index: 2, element_token: 's1:2', role: 'Edit', label: 'Field', in_web_content: true, parent_index: 0, actions: ['set_value', 'text'], frame: { x: 12, y: 112, w: 580, h: 36 }, screenshot_frame: { x: 12, y: 112, w: 580, h: 36 } },
];

const win = (pid: number, window_id: number, z: number) => ({ pid, window_id, z_index: z, layer: 0, is_on_screen: true, title: '', bounds: { x: 0, y: 0, width: 1000, height: 800 } });
/** the user's window over the bot's */
const COVERED = { list_windows: () => ok({ windows: [win(9, 1, 90), win(42, 7, 50)] }) };

async function windows(elements: unknown[], on: Record<string, (args: Record<string, unknown>) => Res> = {}, app = 'bench.exe') {
  const calls: Call[] = [];
  const driver = {
    callTool: async (name: string, json: string) => {
      const args = JSON.parse(json) as Record<string, unknown>;
      calls.push({ name, args });
      if (on[name]) return on[name]!(args);
      if (name === 'health_report') return ok({ checks: [] });
      if (name === 'get_screen_size') return ok({ width: 1024, height: 768, scale_factor: 1 });
      if (name === 'get_window_state') {
        return { ...ok({ app_name: app, snapshot_id: 's1', window_bounds: { x: 68, y: 91, width: 604, height: 451 }, screenshot_width: 604, screenshot_height: 451, elements: args.include_accessibility_tree === false ? [] : elements }), images: [{ mimeType: 'image/png', dataBase64: PNG }] };
      }
      return ok({ route: 'accessibility', effect: 'unverifiable' });
    },
    shutdown: async () => undefined,
  };
  const backend = new CuaBackend({ log: silentLogger, defaultDim: () => 2048, os: 'win32', load: async () => ({ CuaDriver: { create: () => driver } }) });
  await backend.init();
  const look = async () => { await backend.windowSnapshot({ ...AT, maxElements: 300, maxWidth: 2048 }); calls.length = 0; };
  await look();
  const sent = (...names: string[]) => calls.filter((c) => names.includes(c.name));
  return { backend, calls, look, sent };
}

function borrowing(calls: Call[]) {
  const log: string[] = [];
  const borrow: Borrow = async (send) => {
    log.push('wait');
    const from = calls.length;
    try { return await send(); }
    finally { log.push(...calls.slice(from).filter((c) => c.name !== 'list_windows').map((c) => (c.name + ' ' + String(c.args.delivery_mode ?? c.args.scope ?? '')).trim()), 'back'); }
  };
  return { borrow, log };
}

const click = (x: number, y: number): ComputerAction => ({ type: 'click', ...AT, x, y });
const scroll = (x: number, y: number, amount = 5): ComputerAction => ({ type: 'scroll', ...AT, x, y, detail: JSON.stringify({ direction: 'down', amount }) });

describe('what a look at a window stands for (Windows)', () => {
  const looked = () => { const w = new WindowsWindow(); w.looked(NATIVE); return w; };

  it('finds the control a click presses: a button anywhere on it, a text field only at its middle', () => {
    const w = looked();
    expect(w.pressAt({ x: 20, y: 70 })).toBe('s1:0');
    expect(w.pressAt({ x: 100, y: 150 })).toBe('s1:2');
    expect(w.pressAt({ x: 166, y: 118 })).toBe('s1:3');
    expect(w.pressAt({ x: 30, y: 118 })).toBeUndefined();
    // the list itself is no control to press, and nothing is outside every element
    expect(w.pressAt({ x: 400, y: 300 })).toBeUndefined();
    expect(w.pressAt({ x: 600, y: 10 })).toBeUndefined();
  });

  it('presses a button whose text or icon the point is on', () => {
    const w = new WindowsWindow();
    w.looked([
      { element_index: 0, element_token: 's1:0', role: 'Button', actions: ['invoke'], screenshot_frame: { x: 0, y: 0, w: 100, h: 30 } },
      { element_index: 1, element_token: 's1:1', role: 'Text', parent_index: 0, actions: ['text'], screenshot_frame: { x: 10, y: 5, w: 60, h: 20 } },
      { element_index: 2, element_token: 's1:2', role: 'Group', actions: [], screenshot_frame: { x: 0, y: 40, w: 100, h: 30 } },
      { element_index: 3, element_token: 's1:3', role: 'Text', parent_index: 2, actions: ['text'], screenshot_frame: { x: 10, y: 45, w: 60, h: 20 } },
    ]);
    expect(w.pressAt({ x: 20, y: 10 })).toBe('s1:0');
    expect(w.pressAt({ x: 20, y: 50 })).toBeUndefined();
  });

  it('never presses web content by token', () => {
    const w = new WindowsWindow();
    w.looked(PAGE);
    expect(w.pressAt({ x: 100, y: 80 })).toBeUndefined();
    expect(w.scrollAt({ x: 100, y: 300 }, 5)).toBeUndefined();
  });

  it('turns a wheel scroll of some lines into pages of the list under the point, at least one and never more than a wheel would', () => {
    const w = looked();
    // (and how many lines of a wheel those pages come to: a page is the list's height, 292 here)
    expect(w.scrollAt({ x: 100, y: 150 }, 5)).toEqual({ token: 's1:1', pages: 2, moved: (2 * 292) / 120 });
    expect(w.scrollAt({ x: 100, y: 150 }, 1)).toEqual({ token: 's1:1', pages: 1, moved: 292 / 120 });
    expect(w.scrollAt({ x: 100, y: 150 }, 50)).toEqual({ token: 's1:1', pages: 21, moved: (21 * 292) / 120 });
    expect(w.scrollAt({ x: 20, y: 70 }, 5)).toBeUndefined();
  });

  it('ends with input to the window: at once for pressing, for scrolling only when something else than a scroll went', () => {
    const w = looked();
    w.acted(true);
    expect(w.pressAt({ x: 20, y: 70 })).toBeUndefined();
    expect(w.scrollAt({ x: 100, y: 150 }, 5)).toBeDefined();
    w.acted();
    expect(w.scrollAt({ x: 100, y: 150 }, 5)).toBeUndefined();
    w.looked(NATIVE);
    expect(w.pressAt({ x: 20, y: 70 })).toBe('s1:0');
  });

  it("ends with a newer picture of the window, but not with a step's own", () => {
    const w = looked();
    w.acted(true);
    w.pictured();
    expect(w.scrollAt({ x: 100, y: 150 }, 5)).toBeDefined();
    w.pictured();
    expect(w.scrollAt({ x: 100, y: 150 }, 5)).toBeUndefined();
  });

  it("reads Cua's stale-token and covered-window answers", () => {
    expect(staleToken(Object.assign(new Error('nope'), { code: 'stale_element_token' }))).toBe(true);
    expect(staleToken(new Error('element_token is stale; call get_window_state again to refresh'))).toBe(true);
    expect(staleToken(new Error('target_occluded'))).toBe(false);
    expect(coveredInBackground(Object.assign(new Error('x'), { code: 'background_occluded' }))).toBe(true);
    expect(coveredInBackground(refusal('background_occluded'))).toBe(true);
    expect(coveredInBackground(refusal('background_unavailable'))).toBe(false);
  });
});

describe('a step right after a look goes to the element under its point (Windows)', () => {
  it('presses a button by its token, with no pixel search of the window', async () => {
    const { backend, sent } = await windows(NATIVE);
    expect(await backend.act(click(76, 83), { desktop: false })).toEqual({ text: 'Clicked.' });
    expect(sent('click')).toEqual([{ name: 'click', args: { element_token: 's1:0', delivery_mode: 'background' } }]);
  });

  it('goes by pixel once input went to the window since the look, and by token again after the next look', async () => {
    const { backend, sent, look } = await windows(NATIVE);
    await backend.act(click(76, 83), { desktop: false });
    await backend.act(click(76, 83), { desktop: false });
    expect(sent('click')[1]!.args).toEqual({ x: 76, y: 83, button: 'left', count: 1, pid: 42, window_id: 7, delivery_mode: 'background' });
    await look();
    await backend.act(click(76, 83), { desktop: false });
    expect(sent('click')[0]!.args).toEqual({ element_token: 's1:0', delivery_mode: 'background' });
  });

  it('goes by pixel after a newer picture of the window or of the screen reached the bot', async () => {
    const shown = { get_desktop_state: () => ({ ...ok({ width: 1024, height: 768 }), images: [{ mimeType: 'image/png', dataBase64: PNG }] }) };
    const a = await windows(NATIVE);
    await a.backend.windowShot({ ...AT, maxWidth: 2048 });
    await a.backend.act(click(76, 83), { desktop: false });
    expect(a.sent('click')[0]!.args.element_token).toBeUndefined();
    const b = await windows(NATIVE, shown);
    await b.backend.screenshot({ maxWidth: 1024 });
    await b.backend.act(click(76, 83), { desktop: false });
    expect(b.sent('click')[0]!.args.element_token).toBeUndefined();
  });

  it('keeps double, right and modified clicks, and clicks elsewhere, as pixels', async () => {
    const { backend, sent } = await windows(NATIVE);
    await backend.act({ type: 'double_click', ...AT, x: 76, y: 83 }, { desktop: false });
    expect(sent('click')[0]!.args).toMatchObject({ x: 76, y: 83, count: 2, delivery_mode: 'background' });
    const other = await windows(NATIVE);
    await other.backend.act(click(400, 300), { desktop: false });
    expect(other.sent('click')[0]!.args).toMatchObject({ x: 400, y: 300, delivery_mode: 'background' });
    const mod = await windows(NATIVE);
    await mod.backend.act({ ...click(76, 83), detail: JSON.stringify({ modifiers: ['shift'] }) }, { desktop: false });
    expect(mod.sent('click')[0]!.args).toMatchObject({ x: 76, y: 83, modifier: ['shift'], delivery_mode: 'foreground' });
  });

  it('goes by pixel when Cua says the token is stale (nothing was sent)', async () => {
    let n = 0;
    const { backend, sent } = await windows(NATIVE, { click: () => (n++ === 0 ? refusal('stale_element_token') : ok({ route: 'accessibility', effect: 'unverifiable' })) });
    expect(await backend.act(click(76, 83), { desktop: false })).toEqual({ text: 'Clicked.' });
    expect(sent('click').map((c) => c.args.element_token ?? 'pixel')).toEqual(['s1:0', 'pixel']);
  });

  it('does not send a press again that failed for another reason', async () => {
    const { backend, sent } = await windows(NATIVE, { click: () => ({ text: 'the provider hung', images: [], isError: true }) });
    await expect(backend.act(click(76, 83), { desktop: false })).rejects.toThrow('the provider hung');
    expect(sent('click')).toHaveLength(1);
  });

  it('gives a text field the keyboard by its token when aimed at its middle', async () => {
    const { backend, sent } = await windows(NATIVE);
    await backend.act(click(166, 118), { desktop: false });
    expect(sent('click')[0]!.args).toEqual({ element_token: 's1:3', delivery_mode: 'background' });
  });
});

describe('scrolling on Windows', () => {
  it("scrolls the list under the point through its own element, by pages, and keeps doing so scroll after scroll", async () => {
    const { backend, sent } = await windows(NATIVE);
    expect(await backend.act(scroll(124, 239), { desktop: false })).toEqual({ text: 'Scrolled down 2 pages.', lines: (2 * 292) / 120 });
    await backend.windowShot({ ...AT, maxWidth: 2048 });
    expect(await backend.act(scroll(124, 239, 1), { desktop: false })).toEqual({ text: 'Scrolled down 1 page.', lines: 292 / 120 });
    expect(sent('scroll').map((c) => c.args)).toEqual([
      { element_token: 's1:1', direction: 'down', amount: 2, by: 'page', delivery_mode: 'background' },
      { element_token: 's1:1', direction: 'down', amount: 1, by: 'page', delivery_mode: 'background' },
    ]);
    expect(sent('bring_to_front', 'move_cursor')).toEqual([]);
  });

  it('turns the wheel after a click went to the window since the look', async () => {
    const { backend, sent } = await windows(NATIVE);
    await backend.act(click(400, 300), { desktop: false });
    await backend.act(scroll(124, 239), { desktop: false });
    expect(sent('scroll')[0]!.args).toEqual({ x: 124, y: 239, direction: 'down', amount: 5, pid: 42, window_id: 7, delivery_mode: 'background' });
  });

  it('brings a covered window forward for a real wheel turn, inside the borrow, and does not ask that window for a posted scroll again', async () => {
    const { backend, calls, sent } = await windows(NATIVE, { ...COVERED, scroll: (a) => (a.delivery_mode === 'background' && !a.element_token ? refusal('background_unavailable') : ok({})) });
    await backend.act(click(400, 300), { desktop: false });
    calls.length = 0;
    const { borrow, log } = borrowing(calls);
    await backend.act(scroll(124, 239), { desktop: false, borrow });
    expect(log).toEqual(['wait', 'bring_to_front', 'scroll foreground', 'back']);
    expect(sent('bring_to_front')[0]!.args).toEqual({ pid: 42, window_id: 7 });
    calls.length = 0;
    await backend.act(scroll(124, 239), { desktop: false, borrow });
    expect(sent('scroll').map((c) => c.args.delivery_mode)).toEqual(['foreground']);
  });

  it('scrolls a page with a real wheel turn, its window brought forward only when it is not in front', async () => {
    const behind = await windows(PAGE, COVERED, 'chrome.exe');
    const b = borrowing(behind.calls);
    await behind.backend.act(scroll(300, 300), { desktop: false, web: true, borrow: b.borrow });
    expect(b.log).toEqual(['wait', 'bring_to_front', 'scroll foreground', 'back']);
    const front = await windows(PAGE, { list_windows: () => ok({ windows: [win(42, 7, 90), win(9, 1, 50)] }) }, 'chrome.exe');
    await front.backend.act(scroll(300, 300), { desktop: false, web: true, front: true });
    expect(front.sent('scroll', 'bring_to_front').map((c) => c.name + ' ' + String(c.args.delivery_mode ?? ''))).toEqual(['scroll foreground']);
  });
});

describe('web content in a looked-at window (Windows)', () => {
  it("posts a click to the page at the bot's own pixel: no real pointer, no borrow", async () => {
    const { backend, calls, sent } = await windows(PAGE, COVERED, 'chrome.exe');
    const { borrow, log } = borrowing(calls);
    expect(await backend.act(click(302, 82), { desktop: false, web: true, pt: { x: 370, y: 173 }, borrow })).toEqual({ text: 'Clicked.' });
    expect(sent('click')).toEqual([{ name: 'click', args: { x: 302, y: 82, button: 'left', count: 1, pid: 42, window_id: 7, delivery_mode: 'background' } }]);
    expect(log).toEqual([]);
    expect(sent('get_cursor_position', 'move_cursor', 'bring_to_front')).toEqual([]);
  });

  it('sends a click the covered page cannot take in the background again in the foreground, once the user paused', async () => {
    const { backend, calls } = await windows(PAGE, { ...COVERED, click: (a) => (a.delivery_mode === 'background' ? refusal('background_occluded') : ok({ route: 'global_input', effect: 'unverifiable' })) }, 'chrome.exe');
    const { borrow, log } = borrowing(calls);
    await backend.act({ type: 'double_click', ...AT, x: 302, y: 82 }, { desktop: false, web: true, borrow });
    expect(log).toEqual(['wait', 'click foreground', 'back']);
    // being covered is of the moment: the next click is posted again
    calls.length = 0;
    await backend.act(click(302, 82), { desktop: false, web: true, borrow });
    expect(calls.filter((c) => c.name === 'click')[0]!.args.delivery_mode).toBe('background');
  });

  it('sets the value of a named field of a page inside the borrow, where posted text and foreground typing both fail', async () => {
    const { backend, calls } = await windows(PAGE, { ...COVERED, type_text: (a) => (a.delivery_mode === 'background' ? refusal('background_unavailable') : { text: 'foreground_unavailable: no input was sent', images: [], isError: true }) }, 'chrome.exe');
    const { borrow, log } = borrowing(calls);
    await backend.act({ type: 'type', ...AT, element: 's1:2', text: 'hello' }, { desktop: false, web: true, borrow });
    expect(log).toEqual(['wait', 'set_value', 'back']);
    expect(calls.find((c) => c.name === 'set_value')!.args).toEqual({ element_token: 's1:2', value: 'hello' });
    // the refusal is remembered: the next one goes straight to the value
    calls.length = 0;
    await backend.act({ type: 'type', ...AT, element: 's1:2', text: 'again' }, { desktop: false, web: true, borrow });
    expect(calls.filter((c) => c.name === 'type_text')).toEqual([]);
  });

  it('types real keystrokes into an editor that has no value to set, after a posted click gave it the keyboard', async () => {
    const { backend, calls } = await windows(PAGE, {
      ...COVERED,
      type_text: (a) => (a.delivery_mode === 'background' ? refusal('background_unavailable') : ok({})),
      set_value: () => ({ text: 'element does not implement ValuePattern', images: [], isError: true }),
    }, 'chrome.exe');
    const { borrow, log } = borrowing(calls);
    await backend.act({ type: 'type', ...AT, element: 's1:2', text: 'hello' }, { desktop: false, web: true, borrow });
    expect(log).toEqual(['wait', 'set_value', 'click background', 'type_text foreground', 'back']);
    expect(calls.filter((c) => c.name === 'type_text').pop()!.args).toEqual({ text: 'hello', pid: 42, window_id: 7, delivery_mode: 'foreground', delay_ms: 5 });
  });

  it('does not ask a page again for keys it refused in the background', async () => {
    const { backend, calls, sent } = await windows(PAGE, { ...COVERED, press_key: (a) => (a.delivery_mode === 'background' ? refusal('background_unavailable') : ok({})) }, 'chrome.exe');
    const { borrow, log } = borrowing(calls);
    await backend.act({ type: 'key', key: 'enter', ...AT }, { desktop: false, borrow });
    await backend.act({ type: 'key', key: 'enter', ...AT }, { desktop: false, borrow });
    expect(sent('press_key').map((c) => c.args.delivery_mode)).toEqual(['background', 'foreground', 'foreground']);
    expect(log).toEqual(['wait', 'press_key foreground', 'back', 'wait', 'press_key foreground', 'back']);
  });
});

describe('typing behind the user (Windows, background mode)', () => {
  it("posts the characters to the window's focused field 5 ms apart", async () => {
    const { backend, calls, sent } = await windows(NATIVE, COVERED);
    const { borrow, log } = borrowing(calls);
    await backend.act({ type: 'type', ...AT, text: 'hi' }, { desktop: false, borrow });
    expect(sent('type_text')[0]!.args).toEqual({ text: 'hi', pid: 42, window_id: 7, delivery_mode: 'background', delay_ms: 5 });
    expect(log).toEqual([]);
  });

  it('writes a named native field through its element, with no borrow', async () => {
    const { backend, calls, sent } = await windows(NATIVE, COVERED);
    const { borrow, log } = borrowing(calls);
    await backend.act({ type: 'type', ...AT, element: 's1:3', text: 'hi' }, { desktop: false, borrow });
    expect(sent('type_text', 'set_value')).toEqual([{ name: 'type_text', args: { text: 'hi', pid: 42, window_id: 7, element_token: 's1:3', delivery_mode: 'background' } }]);
    expect(log).toEqual([]);
  });
});

describe('a key after text written into a named field (Windows)', () => {
  const type: ComputerAction = { type: 'type', ...AT, element: 's1:3', text: 'hi' };
  const enter: ComputerAction = { type: 'key', ...AT, key: 'enter' };

  it('goes to that field, which gets the keyboard for it, with the window left behind', async () => {
    const { backend, calls, sent } = await windows(NATIVE, COVERED);
    const { borrow, log } = borrowing(calls);
    await backend.act(type, { desktop: false, borrow });
    await backend.act(enter, { desktop: false, borrow });
    expect(sent('press_key')).toEqual([{ name: 'press_key', args: { key: 'enter', pid: 42, window_id: 7, element_token: 's1:3', delivery_mode: 'background' } }]);
    expect(log).toEqual([]);
  });

  it('finds the field again in a newer look, by its kind and label', async () => {
    const { backend, sent, look } = await windows(NATIVE, { ...COVERED, get_window_state: () => ({ ...ok({ app_name: 'bench.exe', snapshot_id: 's2', window_bounds: { x: 68, y: 91, width: 604, height: 451 }, screenshot_width: 604, screenshot_height: 451, elements: NATIVE.map((e) => ({ ...e, element_token: 's2:' + e.element_index })) }), images: [{ mimeType: 'image/png', dataBase64: PNG }] }) });
    await backend.act({ ...type, element: 's2:3' }, { desktop: false });
    await look();
    await backend.act(enter, { desktop: false });
    expect(sent('press_key')[0]!.args).toMatchObject({ key: 'enter', element_token: 's2:3' });
  });

  it('goes to the window as before once a click went to it, for key combinations, and when nothing was written', async () => {
    const { backend, calls, sent } = await windows(NATIVE, COVERED);
    await backend.act(enter, { desktop: false });
    await backend.act(type, { desktop: false });
    await backend.act({ type: 'hotkey', ...AT, key: 'ctrl+a' }, { desktop: false });
    await backend.act(click(500, 300), { desktop: false });
    await backend.act(enter, { desktop: false });
    expect(sent('press_key', 'hotkey').map((c) => c.args.element_token)).toEqual([undefined, undefined, undefined]);
    expect(calls.some((c) => c.name === 'press_key' && c.args.element_token)).toBe(false);
  });

  it('goes to the window when Cua says the field is from an older look', async () => {
    const { backend, sent } = await windows(NATIVE, { ...COVERED, press_key: (args) => (args.element_token ? { text: 'element_token is stale', images: [], isError: true, errorCode: 'stale_element_token' } : ok()) });
    await backend.act(type, { desktop: false });
    await backend.act(enter, { desktop: false });
    expect(sent('press_key').map((c) => c.args.element_token)).toEqual(['s1:3', undefined]);
  });
});

describe('waiting for a window to settle (Windows)', () => {
  /** a clock that only moves when something waits or a picture is taken (30 ms each) */
  const watch = (before: string | undefined, pictures: (string | Error)[], ms = 250) => {
    let t = 0;
    const taken: number[] = [];
    const shoot = async (): Promise<{ data: string }> => {
      taken.push(t);
      t += 30;
      const p = pictures[Math.min(taken.length - 1, pictures.length - 1)]!;
      if (p instanceof Error) throw p;
      return { data: p };
    };
    return { taken, time: () => t, done: watchSettle({ before, ms, shoot, now: () => t, sleep: async (w) => { t += w; } }) };
  };

  it('ends once two pictures in a row are the same and differ from the one before the step', async () => {
    const w = watch('old', ['old', 'new', 'new']);
    expect(await w.done).toEqual({ data: 'new' });
    expect(w.taken).toEqual([0, 50, 100]);
    expect(w.time()).toBe(130);
  });

  it('does not take the first changed picture for the settled one', async () => {
    const w = watch('old', ['half', 'new', 'new']);
    expect(await w.done).toEqual({ data: 'new' });
    expect(w.taken).toHaveLength(3);
  });

  it('ends on a window that changed and came back to how it was (a button that lit up for the press)', async () => {
    const w = watch('old', ['lit', 'old', 'old']);
    expect(await w.done).toEqual({ data: 'old' });
    expect(w.taken).toHaveLength(3);
  });

  it('gives a window that shows no change the whole time, and never more', async () => {
    const w = watch('old', ['old']);
    expect(await w.done).toBeUndefined();
    expect(w.time()).toBe(250);
    expect(w.taken).toEqual([0, 50, 100, 150, 200]);
  });

  it('gives a window that never stops changing the whole time', async () => {
    const w = watch('old', ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(await w.done).toBeUndefined();
    expect(w.time()).toBe(250);
  });

  it('just waits when there is no picture from before the step, or none can be taken', async () => {
    const none = watch(undefined, ['new']);
    expect(await none.done).toBeUndefined();
    expect(none.taken).toEqual([]);
    expect(none.time()).toBe(250);
    const broken = watch('old', [new Error('no picture')]);
    expect(await broken.done).toBeUndefined();
    expect(broken.taken).toEqual([0]);
    expect(broken.time()).toBe(250);
  });

  const pic = (i: number): string => Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.from([i])]).toString('base64');
  const state = (elements: unknown[], i: number): Res => ({
    ...ok({ app_name: 'bench.exe', snapshot_id: 's1', window_bounds: { x: 68, y: 91, width: 604, height: 451 }, screenshot_width: 604, screenshot_height: 451, elements }),
    images: [{ mimeType: 'image/png', dataBase64: pic(i) }],
  });
  /** the window shows picture 0 at the look, then these, the last one for good */
  const showing = (after: number[]) => {
    let i = 0;
    return { get_window_state: (a: Record<string, unknown>) => (a.include_accessibility_tree === false ? state([], after[Math.min(i++, after.length - 1)]!) : state(NATIVE, 0)) };
  };

  it("ends the wait when the window's picture changed and stayed, and that picture is the step's own", async () => {
    const { backend, sent } = await windows(NATIVE, showing([1, 2, 2, 3]));
    const from = Date.now();
    expect(await backend.settle({ ...AT, capMs: 3000 })).toBe(true);
    expect(Date.now() - from).toBeLessThan(1500);
    expect(sent('get_window_state')).toHaveLength(3);
    expect(sent('get_window_state')[0]!.args).toEqual({ pid: 42, window_id: 7, include_accessibility_tree: false, display_only: true, max_image_dimension: 2048 });
    expect((await backend.windowShot({ ...AT, maxWidth: 2048 })).shot.data).toBe(pic(2));
    expect(sent('get_window_state')).toHaveLength(3);
    // only the step's own picture: the next one is taken anew
    expect((await backend.windowShot({ ...AT, maxWidth: 2048 })).shot.data).toBe(pic(3));
  });

  it('compares with the picture the step before ended on', async () => {
    const { backend, sent } = await windows(NATIVE, showing([1, 1, 1, 1, 1, 2, 2]));
    await backend.settle({ ...AT, capMs: 3000 });
    await backend.windowShot({ ...AT, maxWidth: 2048 });
    expect(sent('get_window_state')).toHaveLength(2);
    // nothing changed yet after the next step: it keeps watching until something does
    await backend.settle({ ...AT, capMs: 3000 });
    expect((await backend.windowShot({ ...AT, maxWidth: 2048 })).shot.data).toBe(pic(2));
  });

  it('waits the fixed time for a window whose picture stays as it was, then takes its picture as before', async () => {
    const { backend, sent } = await windows(NATIVE, showing([0]));
    const from = Date.now();
    expect(await backend.settle({ ...AT, capMs: 120 })).toBe(true);
    expect(Date.now() - from).toBeGreaterThanOrEqual(110);
    const polls = sent('get_window_state').length;
    await backend.windowShot({ ...AT, maxWidth: 2048 });
    expect(sent('get_window_state')).toHaveLength(polls + 1);
  });

  it('leaves the wait to the caller for a window the bot has not looked at', async () => {
    const { backend, sent } = await windows(NATIVE);
    const from = Date.now();
    expect(await backend.settle({ pid: 1, windowId: 2, capMs: 500 })).toBe(false);
    expect(Date.now() - from).toBeLessThan(200);
    expect(sent('get_window_state')).toEqual([]);
  });

  it('keeps the quick routes of a look through the pictures it watches by', async () => {
    const { backend, sent } = await windows(NATIVE, showing([1, 1]));
    await backend.settle({ ...AT, capMs: 3000 });
    await backend.act(click(20, 70), { desktop: false });
    expect(sent('click')[0]!.args).toEqual({ element_token: 's1:0', delivery_mode: 'background' });
  });
});

describe('putting the user back (Windows)', () => {
  const FRONT_AFTER_CLICK = () => {
    let clicked = false;
    return {
      list_windows: () => ok({ windows: clicked ? [win(42, 7, 90), win(9, 1, 50)] : [win(9, 1, 90), win(42, 7, 50)] }),
      click: () => { clicked = true; return ok({ route: 'accessibility', effect: 'unverifiable' }); },
    };
  };

  it('gives the user the front back when a posted click made the browser bring itself forward', async () => {
    const { backend, calls, sent } = await windows(PAGE, FRONT_AFTER_CLICK(), 'chrome.exe');
    const { borrow, log } = borrowing(calls);
    expect(await backend.visibleAt(42, 7, { x: 100, y: 100 })).toBe(false);
    await backend.act(click(302, 82), { desktop: false, web: true, borrow });
    expect(sent('click').map((c) => c.args.delivery_mode)).toEqual(['background']);
    expect(sent('bring_to_front').map((c) => c.args)).toEqual([{ pid: 9, window_id: 1 }]);
    expect(log).toEqual([]);
  });

  it('leaves the windows alone after a posted click that kept the page behind', async () => {
    const { backend, calls, sent } = await windows(PAGE, COVERED, 'chrome.exe');
    const { borrow } = borrowing(calls);
    await backend.visibleAt(42, 7, { x: 100, y: 100 });
    await backend.act(click(302, 82), { desktop: false, web: true, borrow });
    expect(sent('bring_to_front')).toEqual([]);
    expect(sent('list_windows')).toHaveLength(2);
  });

  it('does not look at the windows again after a click on a window that was in front already', async () => {
    const { backend, sent } = await windows(PAGE, { list_windows: () => ok({ windows: [win(42, 7, 90), win(9, 1, 50)] }) }, 'chrome.exe');
    await backend.visibleAt(42, 7, { x: 100, y: 100 });
    await backend.act(click(302, 82), { desktop: false, web: true, front: true });
    expect(sent('list_windows')).toHaveLength(1);
    expect(sent('bring_to_front')).toEqual([]);
  });

  it('knows from the list the step just read whether a wheel turn needs the window brought forward', async () => {
    const { backend, calls, sent } = await windows(PAGE, COVERED, 'chrome.exe');
    const { borrow, log } = borrowing(calls);
    await backend.visibleAt(42, 7, { x: 100, y: 100 });
    await backend.act(scroll(300, 300), { desktop: false, web: true, borrow });
    expect(log).toEqual(['wait', 'bring_to_front', 'scroll foreground', 'back']);
    expect(sent('list_windows')).toHaveLength(1);
  });

  it("puts the user's window and pointer back after a borrowed step that failed half way", async () => {
    let order = [win(9, 1, 90), win(42, 7, 50)];
    let pointer = { x: 860, y: 620 };
    const { backend, sent } = await windows(PAGE, {
      list_windows: () => ok({ windows: order }),
      get_cursor_position: () => ok(pointer),
      bring_to_front: (a) => { order = a.pid === 42 ? [win(42, 7, 90), win(9, 1, 50)] : [win(9, 1, 90), win(42, 7, 50)]; return ok({}); },
      scroll: () => { pointer = { x: 300, y: 300 }; return { text: 'the wheel never turned', images: [], isError: true }; },
      move_cursor: (a) => { pointer = { x: Number(a.x), y: Number(a.y) }; return ok({}); },
    }, 'chrome.exe');
    // the service's borrow: note where the user is, send, put them back whatever happened
    const borrow: Borrow = async (send) => {
      const place = await backend.userPlace();
      try { return await send(); } finally { await place.restore(); }
    };
    await expect(backend.act(scroll(300, 300), { desktop: false, web: true, borrow })).rejects.toThrow();
    expect(sent('bring_to_front').map((c) => c.args.pid)).toEqual([42, 9]);
    expect(order[0]!.pid).toBe(9);
    expect(pointer).toEqual({ x: 860, y: 620 });
  });

  it('sends every kind of input as one whole call, so no button or key is down between two calls', async () => {
    const { backend, calls } = await windows(PAGE, COVERED, 'chrome.exe');
    const { borrow } = borrowing(calls);
    const steps: ComputerAction[] = [
      click(302, 82), { type: 'double_click', ...AT, x: 302, y: 82 }, { type: 'right_click', ...AT, x: 302, y: 82 },
      { type: 'drag', ...AT, x: 20, y: 80, toX: 200, toY: 120 }, { type: 'type', ...AT, text: 'hi' }, { type: 'key', ...AT, key: 'enter' },
      { type: 'hotkey', ...AT, key: 'ctrl+a' }, scroll(300, 300),
    ];
    for (const front of [false, true]) {
      for (const a of steps) await backend.act(a, { desktop: false, web: true, ...(front ? { front: true } : { borrow }) });
    }
    const names = new Set(calls.map((c) => c.name));
    expect([...names].filter((name) => /down|up$|hold|release/.test(name))).toEqual([]);
    expect(names.has('click') && names.has('drag') && names.has('scroll')).toBe(true);
  });

  it('takes the window in front from the list the step just read, and reads it again only to put the user back', async () => {
    const { backend, sent } = await windows(NATIVE, COVERED);
    expect(await backend.visibleAt(42, 7, { x: 100, y: 100 })).toBe(false);
    const place = await backend.userPlace();
    expect(sent('list_windows')).toHaveLength(1);
    await place.restore();
    expect(sent('list_windows')).toHaveLength(2);
    expect(sent('bring_to_front')).toEqual([]);
  });
});
