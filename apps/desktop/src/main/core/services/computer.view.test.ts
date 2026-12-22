import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComputerAction } from '@appubot/protocol';
import { createCore, type Core } from '../app';
import { FakeRuntime } from '../testing/fakeRuntime';
import { silentLogger } from '../util';
import type { ComputerBackend } from './computer';
import type { WindowList } from './computerBackend';
import { parseDetail } from './computerHelpers';
import { follow, listText, newView, readChanges, readWhole, showsText } from './computerView';

/* ------------------------------------------------------------------ the list a bot has read */

const list = (rows: [role: string, label: string, value?: string][], walk = 's1', shown = ''): WindowList => ({
  title: 'Doc', app: 'Notes', shown,
  rows: rows.map(([role, label, value], index) => ({ index, token: `${walk}:${index}`, role, label, value: value ?? '' })),
});

describe('what a bot has read of a window', () => {
  it('lists a first look whole, under the numbers the walk gave', () => {
    expect(listText(list([['AXButton', 'Save'], ['AXTextField', 'Name', 'Ada']]))).toBe('[0] Button "Save"\n[1] TextField "Name" = "Ada"');
  });

  it('leaves out containers with no name of their own, in a whole list and in what changed', () => {
    const rows: [string, string, string?][] = [['panel', '\ufffc\ufffc'], ['section', ''], ['AXGroup', ''], ['Pane', ''], ['section', 'Results'], ['panel', '', '3 items'], ['push button', 'Save']];
    expect(listText(list(rows))).toBe('[4] section "Results"\n[5] panel = "3 items"\n[6] push button "Save"');
    expect(listText(list(rows), true).split('\n')).toHaveLength(7);
    const v = newView();
    readWhole(v, list([['push button', 'Save']]), 300);
    expect(readChanges(v, list([['push button', 'Save'], ['section', '\ufffc'], ['push button', 'Result 1']], 's2'))).toEqual(['+ [2] push button "Result 1"']);
  });

  it('says only what is new, changed or gone, and keeps the numbers of the rest', () => {
    const v = newView();
    readWhole(v, list([['button', 'Save'], ['entry', 'Name', ''], ['button', 'Cancel']]), 300);
    // a newer walk: "Cancel" is gone, a "Saved" label came first (so the walk numbers everything anew), Name has a value
    const lines = readChanges(v, list([['label', 'Saved'], ['button', 'Save'], ['entry', 'Name', 'Ada']], 's2', 'Saved'));
    expect(lines).toEqual(['+ [3] label "Saved"', '~ [1] entry "Name" = "Ada"', '- [2] button "Cancel"', 'Text shown now: Saved']);
    // the bot's [0] is still Save, wherever the walk has it now; the new row has a number no row had before
    expect(v.tokens.get('0')).toBe('s2:1');
    expect(v.tokens.get('1')).toBe('s2:2');
    expect(v.tokens.get('3')).toBe('s2:0');
    expect(v.tokens.has('2')).toBe(false);
    // nothing changed since: nothing to say
    expect(readChanges(v, list([['label', 'Saved'], ['button', 'Save'], ['entry', 'Name', 'Ada']], 's3', 'Saved'))).toEqual([]);
  });

  it('counts look-alikes whose number changed as gone and new: nobody can say which of them stayed', () => {
    const v = newView();
    readWhole(v, list([['button', 'Delete'], ['button', 'Delete'], ['button', 'Add']]), 300);
    expect(readChanges(v, list([['button', 'Delete'], ['button', 'Add']], 's2'))).toEqual(['+ [3] button "Delete"', '- [0] button "Delete"', '- [1] button "Delete"']);
    expect(v.tokens.get('2')).toBe('s2:1');
  });

  it('gives up on a window that changed mostly: the whole list is the shorter read', () => {
    const v = newView();
    readWhole(v, list(Array.from({ length: 30 }, (_, i) => ['button', `Old ${i}`])), 300);
    expect(readChanges(v, list(Array.from({ length: 30 }, (_, i) => ['button', `New ${i}`]), 's2'))).toBeNull();
    // and a bot that has only had pictures has no list to compare with
    expect(readChanges(newView(), list([['button', 'Save']]))).toBeNull();
  });

  it("lets the bot's numbers follow their rows into a walk it is not shown", () => {
    const v = newView();
    readWhole(v, list([['button', 'Save'], ['button', 'Cancel']]), 300);
    follow(v, list([['label', 'Saving'], ['button', 'Save']], 's2'));
    expect(v.tokens.get('0')).toBe('s2:1');
    expect(v.tokens.has('1')).toBe(false);
    // the list it has read is still the one a later look is compared with
    expect(readChanges(v, list([['label', 'Saving'], ['button', 'Save']], 's3'))).toEqual(['+ [2] label "Saving"', '- [1] button "Cancel"']);
  });

  it('finds text in labels, values and what the window shows, case aside', () => {
    const l = list([['entry', 'Name', 'Ada Lovelace'], ['button', 'Submit']], 's1', 'All changes saved');
    expect([showsText(l, 'saved'), showsText(l, 'lovelace'), showsText(l, 'SUBMIT'), showsText(l, 'missing'), showsText(l, ' ')]).toEqual([true, true, true, false, false]);
  });
});

/* ------------------------------------------------------------------ the service, with a window that changes */

interface El { role: string; label: string; value?: string; x: number; y: number; row?: boolean }
const win = {
  els: [] as El[], shown: '', pic: 'p0', w: 1000, h: 800,
  walks: 0, glances: 0,
  /** only what is on the picture is listed (a list that makes the rows it shows) */
  onlyShown: false,
  /** rows out of sight are listed where their list ends, not where they would be (a browser's page on some systems) */
  clipped: false,
  /** a scroll glides to its end over this long (ms), a twentieth of the way at a time; 0: it is there at once */
  glide: 0,
  /** how far a line of scrolling moves the rows (0: nothing scrolls) */
  perLine: 15,
  /** a list scrolled by whole pages this high, never by lines (Windows, through the list's own element); 0: by lines */
  page: 0,
  shots: [] as number[],
  /** is the window on top, how often it was brought there, and what that sets off */
  front: true, raises: 0, onRaise: undefined as (() => void) | undefined,
  /** what the backend last read of `front`, kept until a step starts */
  read: undefined as boolean | undefined,
  /**
   * a page behind other windows: its rows are listed where they were when the window last showed (`listed`), which a
   * wheel turn to it makes it do before it turns, and showing it again does (`shows` counts those)
   */
  covered: false, listed: undefined as number[] | undefined, shows: 0,
  /** how many elements each read was asked for, and how many nodes that are not listed a read walks as well */
  asked: [] as number[], unlisted: 0,
};
const showed = (): void => { win.listed = win.els.map((e) => e.y); };
const acted: ComputerAction[] = [];
const size = (maxWidth: number): { k: number; width: number; height: number } => {
  const k = Math.min(1, maxWidth / Math.max(win.w, win.h));
  return { k, width: Math.round(win.w * k), height: Math.round(win.h * k) };
};

/** A row 30 high as a list that clips gives it: the middle of the part that shows, or the list's end when none of it does. */
const clip = (y: number): number => {
  const top = Math.max(0, y - 15);
  const bottom = Math.min(win.h, y + 15);
  return bottom > top ? (top + bottom) / 2 : y < 0 ? 0 : win.h;
};

const backend: ComputerBackend = {
  name: 'native',
  init: async () => undefined,
  permissions: async () => ({ accessibility: true, screenRecording: true }),
  requestPermissions: async () => undefined,
  screenSize: async () => ({ width: 2560, height: 1440, scale: 1 }),
  screenshot: async () => ({ data: '', mimeType: 'image/png', width: 2560, height: 1440 }),
  act: async (a) => {
    acted.push(a);
    if (a.type === 'scroll') {
      if (win.covered) showed();
      const d = parseDetail(a.detail);
      const pages = win.page ? Math.max(1, Math.round((Number(d.amount ?? 5) * win.perLine) / win.page)) : 0;
      const by = (pages ? pages * win.page : Number(d.amount ?? 5) * win.perLine) * (d.direction === 'up' ? -1 : 1);
      const move = (part: number): void => {
        for (const e of win.els) if (e.row) e.y -= part;
        if (part) win.pic = `scrolled ${win.els.find((e) => e.row)?.y}`;
      };
      if (!win.glide) move(by);
      else for (let i = 0; i < 20; i++) setTimeout(() => move(by / 20), (i * win.glide) / 20);
      if (pages) return { text: 'ok', lines: (pages * win.page) / win.perLine };
    }
    return { text: 'ok' };
  },
  windowSnapshot: async ({ pid, windowId, maxWidth, maxElements }) => {
    const walk = `s${++win.walks}`;
    win.asked.push(maxElements);
    const { k, width, height } = size(maxWidth);
    if (win.covered && !win.listed) showed();
    const all = win.els.map((e, index) => ({ e: win.covered ? { ...e, y: win.listed![index] ?? e.y } : e, index })).filter(({ e }) => !win.onlyShown || (e.y >= 0 && e.y <= win.h));
    // (as the driver does: the first elements of the window. It counts every node it walks, so a read that was cut
    // short lists fewer elements than were asked for)
    const shown = all.slice(0, Math.max(1, maxElements - win.unlisted));
    return {
      shot: { data: win.pic, mimeType: 'image/png', width, height },
      geometry: {
        target: { pid, windowId, app: 'Notes', title: 'Doc', bounds: { x: 0, y: 0, width: win.w, height: win.h } },
        shotWidth: width, shotHeight: height, snapshotId: walk,
        elements: new Map(shown.map(({ e, index }) => { const y = win.clipped && e.row ? clip(e.y) : e.y; return [`${walk}:${index}`, { px: { x: e.x * k, y: y * k }, pt: { x: e.x, y }, role: e.role, label: e.label }]; })),
        web: [], browser: win.covered,
      },
      text: `the whole list (${shown.length})`,
      list: { title: 'Doc', app: 'Notes', shown: win.shown, rows: shown.map(({ e, index }) => ({ index, token: `${walk}:${index}`, role: e.role, label: e.label, value: e.value ?? '' })) },
      capped: shown.length < all.length,
    };
  },
  windowShot: async ({ pid, windowId, maxWidth }) => {
    win.shots.push(maxWidth);
    const { width, height } = size(maxWidth);
    return { shot: { data: win.pic, mimeType: 'image/png', width, height }, target: { pid, windowId, bounds: { x: 0, y: 0, width: win.w, height: win.h } } };
  },
  glance: async () => { win.glances++; return win.pic; },
  findWindow: async (name) => (name === 'Doc' ? { pid: at.pid, windowId: at.windowId, app: 'Notes', title: 'Doc' } : undefined),
  unchanged: async ({ picture, bounds }) => { win.glances++; return picture === win.pic && bounds.width === win.w && bounds.height === win.h; },
  showAgain: async () => { if (!win.covered) return false; win.shows++; showed(); return true; },
  raise: async () => { win.raises++; win.front = true; win.read = undefined; win.onRaise?.(); },
  restacked: () => { win.read = undefined; },
  isFront: async () => (win.read ??= win.front),
  shutdown: async () => undefined,
};

let core: Core;
let root: string;
let n = 0;
/** a window and a chat of its own for each test */
let at: { pid: number; windowId: number };
let chat: string;
const form = (): El[] => [
  { role: 'entry', label: 'Name', x: 200, y: 100 }, { role: 'entry', label: 'Email', x: 200, y: 150 },
  { role: 'button', label: 'Submit', x: 200, y: 200 }, { role: 'button', label: 'Cancel', x: 400, y: 200 },
];
const rows = (): El[] => Array.from({ length: 200 }, (_, i) => ({ role: 'button', label: `Row ${i}`, x: 300, y: 100 + i * 30, row: true }));
const look = () => core.services.computer.act({ type: 'window', ...at }, chat);
const waitFor = (until: { label?: string; text?: string; gone?: boolean }, ms = 2000): ComputerAction => ({ type: 'wait', detail: JSON.stringify({ ms, until }) });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'appubot-computer-view-'));
  core = createCore({
    paths: { dataDir: join(root, 'data'), botsRoot: join(root, 'bots'), filesDir: join(root, 'data', 'files'), logsDir: join(root, 'logs'), bridgePath: '/nonexistent/bridge.mjs' },
    runtime: (hooks) => new FakeRuntime(hooks),
    openExternal: () => undefined, openTerminal: () => undefined, nativeNotify: () => undefined,
    version: '0.0.0-test', hostName: 'test-mac', log: silentLogger, validate: true, port: 0, host: '127.0.0.1', quiet: true,
    computerBackends: () => [backend], helperTransport: () => null,
  });
  await core.start();
  core.services.computer.settleMs = 0;
  core.services.computer.labelWaitMs = 1500;
});

afterAll(async () => {
  await core.stop();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  n++;
  at = { pid: 500 + n, windowId: n };
  chat = `thr_view_${n}`;
  Object.assign(win, { els: form(), shown: '', pic: `p${n}`, w: 1000, h: 800, walks: 0, glances: 0, onlyShown: false, clipped: false, glide: 0, perLine: 15, page: 0, shots: [], front: true, raises: 0, onRaise: undefined, read: undefined, covered: false, listed: undefined, shows: 0, asked: [], unlisted: 0 });
  acted.length = 0;
});

describe('what comes back after acting', () => {
  it('is the picture alone for a single step, and the whole list for a batch, unless asked (as before)', async () => {
    await look();
    const one = await core.services.computer.act({ type: 'click', ...at, label: 'Submit' }, chat);
    expect(one.frame).toBeDefined();
    expect(one.text ?? '').not.toContain('whole list');
    const many = await core.services.computer.batch([{ type: 'click', ...at, label: 'Submit' }], 'window', chat);
    expect(many.text).toContain('the whole list (4)');
    expect(many.frame).toBeDefined();
  });

  it('is only what changed in the list (look: changes), and the numbers the bot read still aim at their rows', async () => {
    expect((await look()).text).toContain('the whole list (4)');
    // the click brings up a status line above everything, and fills a value in
    win.els = [{ role: 'label', label: 'Saved', x: 200, y: 60 }, ...form().map((e) => (e.label === 'Name' ? { ...e, value: 'Ada' } : e))];
    win.shown = 'Saved';
    win.pic = 'after the click';
    const r = await core.services.computer.act({ type: 'click', ...at, label: 'Submit' }, chat, 'changes');
    expect(r.frame).toBeDefined();
    expect(r.text).toContain('What changed in its elements since you last read them');
    expect(r.text).toContain('+ [4] label "Saved"');
    expect(r.text).toContain('~ [0] entry "Name" = "Ada"');
    expect(r.text).toContain('Text shown now: Saved');
    expect(r.text).not.toContain('Cancel');
    // [3] was Cancel in the bot's look; the newest walk has it as its fifth element
    acted.length = 0;
    await core.services.computer.act({ type: 'click', ...at, element: '3' }, chat, 'none');
    expect(acted.map((a) => [a.type, a.x, a.y])).toEqual([['click', 400, 200]]);
    // and the row that came up, under the number the bot was told
    await core.services.computer.act({ type: 'click', ...at, element: '4' }, chat, 'none');
    expect(acted.at(-1)).toMatchObject({ x: 200, y: 60 });
  });

  it('gives a batch the whole list back when the window has new rows, and only the changes when values changed (unless the changes were asked for)', async () => {
    await look();
    win.els = [...form(), { role: 'button', label: 'Result 1', x: 300, y: 500 }];
    win.pic = 'results';
    const grown = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }], 'auto', chat);
    expect(grown.text).toContain('the whole list (5)');
    expect(grown.text).not.toContain('What changed in its elements');
    win.els = win.els.map((e) => (e.label === 'Name' ? { ...e, value: 'Ada' } : e));
    win.pic = 'typed';
    const typed = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }], 'auto', chat);
    expect(typed.text).toContain('What changed in its elements since you last read them');
    expect(typed.text).toContain('= "Ada"');
    expect(typed.text).not.toContain('the whole list');
    win.els = [...win.els, { role: 'button', label: 'Result 2', x: 300, y: 540 }];
    win.pic = 'more results';
    const asked = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }], 'changes', chat);
    expect(asked.text).toContain('What changed in its elements since you last read them');
    expect(asked.text).toContain('button "Result 2"');
  });

  it('leaves the picture out when it is the one the bot has, and always with look: elements', async () => {
    await look();
    const same = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }], 'auto', chat);
    expect(same.frame).toBeUndefined();
    expect(same.text).toContain('Its elements are as you last read them.');
    expect(same.text).toContain('It looks the same as in your last picture of it.');
    win.pic = 'another';
    win.els = [...form(), { role: 'button', label: 'Undo', x: 600, y: 200 }];
    const lines = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }], 'elements', chat);
    expect(lines.frame).toBeUndefined();
    expect(lines.text).toContain('+ [4] button "Undo"');
  });

  it('is the whole list on a first look, whatever was asked', async () => {
    const r = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }], 'auto', chat);
    expect(r.text).toContain('the whole list (4)');
    expect(r.frame).toBeDefined();
  });

  it('forgets what a bot read when its turn ends: the next look lists the window whole', async () => {
    await look();
    // (the chat service tells its listeners when a turn is over)
    const listeners = (core.services.chat as unknown as { completedListeners: Set<(e: { threadId: string }) => void> }).completedListeners;
    // others among them want a whole turn of a real bot: only computer use's matters here
    for (const fn of listeners) { try { fn({ threadId: chat }); } catch { /* not ours */ } }
    const r = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }], 'auto', chat);
    expect(r.text).toContain('the whole list (4)');
    expect(r.text).not.toContain('as you last read them');
  });
});

describe('the picture after a step in a big window', () => {
  it('is no bigger than 1280 px, and x/y in it land on the same point of the window', async () => {
    Object.assign(win, { w: 2000, h: 1000 });
    const first = await look();
    expect([first.frame?.width, first.frame?.height]).toEqual([2000, 1000]);
    const after = await core.services.computer.act({ type: 'key', ...at, key: 'shift' }, chat);
    expect([after.frame?.width, after.frame?.height]).toEqual([1280, 640]);
    expect(win.shots.at(-1)).toBe(1280);
    // the middle of the small picture is the middle of the window, which the look's elements are placed in at full size
    acted.length = 0;
    await core.services.computer.act({ type: 'click', ...at, x: 640, y: 320 }, chat, 'none');
    await core.services.computer.act({ type: 'drag', ...at, x: 128, y: 64, toX: 1152, toY: 576 }, chat, 'none');
    expect(acted.map((a) => [a.x, a.y, a.toX, a.toY])).toEqual([[1000, 500, undefined, undefined], [200, 100, 1800, 900]]);
  });

  it('stays full size in a window that is no bigger than that anyway, and before the bot has looked', async () => {
    await look();
    await core.services.computer.act({ type: 'key', ...at, key: 'shift' }, chat);
    expect(win.shots.at(-1)).toBe(2048);
    acted.length = 0;
    await core.services.computer.act({ type: 'click', ...at, x: 640, y: 320 }, chat, 'none');
    expect(acted.map((a) => [a.x, a.y])).toEqual([[640, 320]]);
  });

  it('is at the same scale as the elements of a look at what changed, so its pixels need no scaling', async () => {
    Object.assign(win, { w: 2000, h: 1000 });
    await look();
    win.pic = 'changed';
    const r = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }], 'auto', chat);
    expect([r.frame?.width, r.frame?.height]).toEqual([1280, 640]);
    acted.length = 0;
    // by pixel: scaled to the newest walk's picture, which is this small one; by label: where that walk has it
    await core.services.computer.act({ type: 'click', ...at, x: 640, y: 320 }, chat, 'none');
    await core.services.computer.act({ type: 'click', ...at, label: 'Submit' }, chat, 'none');
    expect(acted.map((a) => [a.x, a.y])).toEqual([[640, 320], [128, 128]]);
  });
});

describe('waiting inside a batch', () => {
  it('waits for a text to show, as long as it takes, and reads the elements again only when the picture changed', async () => {
    await look();
    setTimeout(() => { win.shown = 'Saved Ada'; win.pic = 'saved'; }, 400);
    const r = await core.services.computer.batch([{ type: 'click', ...at, label: 'Submit' }, waitFor({ text: 'saved ada' })], 'auto', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(r.text).toMatch(/"saved ada" showed after 0\.\d s\./);
    expect(r.text).toContain('Text shown now: Saved Ada');
    // the look, one walk that did not have it, one that did (which is also the look at the end)
    expect(win.walks).toBe(3);
    expect(win.glances).toBeGreaterThan(1);
  });

  it('waits for a label, and the step after it lands on that element', async () => {
    await look();
    setTimeout(() => { win.els = [...form(), { role: 'link', label: 'Result 3 for fox', x: 500, y: 600 }]; win.pic = 'results'; }, 300);
    acted.length = 0;
    const r = await core.services.computer.batch([{ type: 'key', ...at, key: 'enter' }, waitFor({ label: 'Result 3 for fox' }), { type: 'click', label: 'Result 3 for fox' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 3 });
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 500, y: 600 });
  });

  it('waits for something to go', async () => {
    win.els = [...form(), { role: 'label', label: 'Loading…', x: 500, y: 400 }];
    await look();
    setTimeout(() => { win.els = form(); win.pic = 'loaded'; }, 250);
    const r = await core.services.computer.batch([{ ...waitFor({ text: 'Loading', gone: true }), ...at }], 'none', chat);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/"Loading" was gone after/);
  });

  it('fails when the time runs out, with the labels that are there, and stops the batch', async () => {
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...waitFor({ label: 'Results' }, 300), ...at }, { type: 'click', label: 'Submit' }], 'none', chat);
    expect(r).toMatchObject({ ok: false, done: 0 });
    expect(r.text).toMatch(/"Results" did not show within 0\.\d s\. Labels there: .*"Submit"/);
    expect(acted).toEqual([]);
  });

  it('reads the elements again after a second though the picture is the same (what is waited for may not show)', async () => {
    await look();
    setTimeout(() => { win.shown = 'Done'; }, 300);
    const r = await core.services.computer.batch([{ ...waitFor({ text: 'Done' }, 3000), ...at }], 'none', chat);
    expect(r.ok).toBe(true);
    expect(win.walks).toBe(3);
  });

  it("reads the window afresh for a bot's first step aimed by label when it has not looked at it this turn: the snapshot at hand shows the window as it was", async () => {
    win.els = rows();
    await look();
    // the list moves on without the bot (the person scrolls it, the app reloads it)
    win.els = rows().map((e) => ({ ...e, y: e.y - 60 }));
    acted.length = 0;
    const walks = win.walks;
    const other = `${chat}_other`;
    expect(await core.services.computer.act({ type: 'click', ...at, label: 'Row 5' }, other, 'none')).toMatchObject({ ok: true });
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 190 });
    expect(win.walks).toBe(walks + 1);
    // from here on it goes by that look, like any bot by its own
    expect(await core.services.computer.act({ type: 'click', ...at, label: 'Row 6' }, other, 'none')).toMatchObject({ ok: true });
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 220 });
    expect(win.walks).toBe(walks + 1);
  });

  it('waits a moment for a label the step before is still bringing up, in a batch only', async () => {
    await look();
    const open = (): void => { setTimeout(() => { win.els = [...form(), { role: 'menu item', label: 'Export', x: 700, y: 300 }]; win.pic = `menu ${Date.now()}`; }, 250); };
    open();
    acted.length = 0;
    const r = await core.services.computer.batch([{ type: 'click', ...at, label: 'Submit' }, { type: 'click', label: 'Export' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(acted.at(-1)).toMatchObject({ x: 700, y: 300 });
    // a single step has nothing before it to wait for: it says at once what is there
    win.els = form();
    await look();
    open();
    const alone = await core.services.computer.act({ type: 'click', ...at, label: 'Export' }, chat);
    expect(alone).toMatchObject({ ok: false, text: expect.stringContaining('Nothing labelled "Export"') });
    await new Promise((done) => setTimeout(done, 300));
  });

  it('brings a window that is behind forward before it reads it for a label, and gives it a moment (a covered page lists what is new only once it shows again)', async () => {
    await look();
    win.front = false;
    win.onRaise = () => { setTimeout(() => { win.els = [...form(), { role: 'menu item', label: 'Export', x: 700, y: 300 }]; win.pic = `shown ${Date.now()}`; }, 250); };
    acted.length = 0;
    const alone = await core.services.computer.act({ type: 'click', ...at, label: 'Export' }, chat);
    expect(alone).toMatchObject({ ok: true });
    expect(win.raises).toBe(1);
    expect(acted.at(-1)).toMatchObject({ x: 700, y: 300 });
    // a label the last look has needs no fresh read, and a window in front is not raised again
    acted.length = 0;
    expect(await core.services.computer.act({ type: 'click', ...at, label: 'Submit' }, chat)).toMatchObject({ ok: true });
    expect(win.raises).toBe(1);
  });

  it('asks again which window is in front for every step (the user may have brought another forward right after a look)', async () => {
    await look();
    expect(win.read).toBe(true);
    win.front = false;
    expect(await core.services.computer.act({ type: 'click', ...at, label: 'Submit' }, chat)).toMatchObject({ ok: true });
    expect(win.raises).toBe(1);
  });

  it('asks again which window is in front for every step of a batch (the user may bring another forward between two steps)', async () => {
    await look();
    const act = backend.act;
    backend.act = async (a, o) => {
      const r = await act(a, o);
      if (acted.length === 1) win.front = false;
      return r;
    };
    acted.length = 0;
    try {
      const r = await core.services.computer.batch([{ type: 'click', ...at, label: 'Submit' }, { type: 'click', label: 'Cancel' }], 'none', chat);
      expect(r).toMatchObject({ ok: true, done: 2 });
    } finally {
      backend.act = act;
    }
    expect(win.raises).toBe(1);
    expect(acted).toHaveLength(2);
  });

  it('takes a wait for something to show as a single step too (computer_wait with a label or text)', async () => {
    await look();
    setTimeout(() => { win.shown = 'Saved'; win.pic = 'saved'; }, 200);
    const r = await core.services.computer.act({ ...waitFor({ text: 'Saved' }), ...at }, chat);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(/"Saved" showed after[\s\S]*Text shown now: Saved/);
    // and a plain wait is a time, as before
    const t = Date.now();
    expect((await core.services.computer.act({ type: 'wait', ...at, detail: '120' }, chat)).ok).toBe(true);
    expect(Date.now() - t).toBeGreaterThanOrEqual(110);
  });
});

describe('scrolling until a row shows', () => {
  const scrollTo = (label: string, direction?: string): ComputerAction => ({ type: 'scroll', detail: JSON.stringify({ ...(direction ? { direction } : {}), until: { label } }) });
  const lines = (): number => acted.filter((a) => a.type === 'scroll').reduce((sum, a) => sum + Number(parseDetail(a.detail).amount) * (parseDetail(a.detail).direction === 'up' ? -1 : 1), 0);

  it('goes the whole way once a short turn has shown how far a line moves the list, then the next step lands on the row', async () => {
    win.els = rows();
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(r.text).toContain('"Row 150" shows now.');
    const scrolls = acted.filter((a) => a.type === 'scroll');
    // 3 lines to learn from, then the rest in steps of 50 at most; all at the rows' own place across the window
    expect(parseDetail(scrolls[0]!.detail).amount).toBe(3);
    expect(scrolls.every((a) => a.x === 300 && Number(parseDetail(a.detail).amount) <= 50)).toBe(true);
    expect(lines()).toBe(280);
    // the bot's look, then one read after each of the two turns (the look is where the list starts from)
    expect(win.walks).toBe(3);
    // the row is in the middle of the picture now, and that is where the click went
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 400 });
  });

  it('scrolls by itself for a step aimed at a row the app lists out of sight, or one of a numbered run that shows, and says so', async () => {
    win.els = rows();
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ type: 'click', ...at, label: 'Row 150' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 1 });
    expect(r.text).toContain('Scrolled until "Row 150" showed.');
    expect(lines()).toBe(280);
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 400 });
    // a list that only makes the rows it shows: the numbers that show say the row is further down
    win.els = rows();
    win.onlyShown = true;
    await look();
    acted.length = 0;
    const one = await core.services.computer.act({ type: 'click', ...at, label: 'Row 120' }, chat, 'none');
    expect(one).toMatchObject({ ok: true });
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 400 });
    // an app that lists a row out of sight on the edge of its picture: the row is not there to click, it is scrolled to
    win.els = rows();
    win.onlyShown = false;
    win.clipped = true;
    await look();
    acted.length = 0;
    const edge = await core.services.computer.act({ type: 'click', ...at, label: 'Row 150' }, chat, 'none');
    expect(edge).toMatchObject({ ok: true, text: expect.stringContaining('Scrolled until "Row 150" showed.') });
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: win.els[150]!.y });
    win.clipped = false;
    // nothing says a label that isn't there is further along: no scroll goes out for it
    acted.length = 0;
    const miss = await core.services.computer.act({ type: 'click', ...at, label: 'Export' }, chat, 'none');
    expect(miss).toMatchObject({ ok: false, text: expect.stringContaining('Nothing labelled "Export"') });
    expect(acted).toEqual([]);
  });

  it('shows a page that is behind other windows again after each turn: its list is as it was when it last showed', async () => {
    win.els = rows();
    win.covered = true;
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(r.text).toContain('"Row 150" shows now.');
    // the same two turns as for a window in front, each followed by one moment in front (the longer turn went as six
    // steps, and the list had only what the first five moved), and the click on the row
    expect(lines()).toBe(280);
    expect(win.shows).toBe(2);
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 400 });
    // a window whose list follows by itself is not shown again
    win.covered = false;
    win.els = rows();
    win.shows = 0;
    expect(await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }], 'none', chat)).toMatchObject({ ok: true });
    expect(win.shows).toBe(0);
  });

  it('reads a window whole when a look of it was cut short without the row, whose label may go on after its name', async () => {
    // a folder of 400 files, each row named by its file, date and size: a look lists the first 300 elements
    win.els = Array.from({ length: 400 }, (_, i) => ({ role: 'button', label: `report-${String(i).padStart(3, '0')}.pdf Nov ${1 + (i % 28)}, 2026 ${120 + i} KB`, x: 300, y: 100 + i * 30, row: true }));
    const folder = (): void => { win.els = Array.from({ length: 400 }, (_, i) => ({ role: 'button', label: `report-${String(i).padStart(3, '0')}.pdf Nov ${1 + (i % 28)}, 2026 ${120 + i} KB`, x: 300, y: 100 + i * 30, row: true })); };
    win.unlisted = 17;
    await look();
    expect(win.asked).toEqual([300]);
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('report-337.pdf'), ...at }, { type: 'click', label: 'report-337.pdf' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(r.text).toContain('"report-337.pdf" shows now.');
    // the rows that are listed say where the row is: the window is read whole once, when the list is there
    expect(win.asked.filter((n) => n > 300)).toEqual([4000]);
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 400 });
    // a list that only places the rows it shows (the others are listed where it ends, one on the other): the same
    folder();
    win.clipped = true;
    win.pic = 'a list that clips';
    win.asked.length = 0;
    acted.length = 0;
    await look();
    const clipped = await core.services.computer.batch([{ ...scrollTo('report-337.pdf'), ...at }, { type: 'click', label: 'report-337.pdf' }], 'none', chat);
    expect(clipped).toMatchObject({ ok: true, done: 2 });
    expect(win.asked.filter((n) => n > 300)).toEqual([4000]);
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 400 });
    // a row that is listed in the pile at the list's end is not one that shows: no step lands on the pile
    win.asked.length = 0;
    acted.length = 0;
    const back = await core.services.computer.batch([{ ...scrollTo('report-020.pdf'), ...at }, { type: 'click', label: 'report-020.pdf' }], 'none', chat);
    expect(back).toMatchObject({ ok: true, done: 2 });
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 400 });
    win.clipped = false;
    folder();
    for (const e of win.els) e.y -= 9810;
    // and a click on such a row by its name alone: found in the whole list, scrolled to, clicked
    for (const e of win.els) e.y += 9870;
    win.pic = 'back up';
    win.asked.length = 0;
    acted.length = 0;
    await look();
    const alone = await core.services.computer.act({ type: 'click', ...at, label: 'report-361.pdf' }, chat);
    expect(alone).toMatchObject({ ok: true });
    expect(alone.text).toContain('Scrolled until "report-361.pdf" showed.');
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300 });
    // a row beside rows numbered like it is one of their list, though their labels go on after the number
    win.els = win.els.slice(0, 200);
    win.onlyShown = true;
    for (const e of win.els) e.y = 100 + win.els.indexOf(e) * 30;
    win.pic = 'short list';
    await look();
    expect(await core.services.computer.act({ type: 'click', ...at, label: 'report-150.pdf' }, chat)).toMatchObject({ ok: true });
  });

  it('says at once that a window lists nothing of what it shows, without a scroll or a wait', async () => {
    // a page in a browser that gives assistive tools no tree: the window itself is all that is listed
    win.els = [{ role: 'window', label: 'Reports - Team files', x: 500, y: 400 }];
    const first = await look();
    expect(first.text).toContain('lists nothing of what it shows');
    acted.length = 0;
    const began = Date.now();
    const r = await core.services.computer.batch([{ ...scrollTo('report-337.pdf'), ...at }, { type: 'click', label: 'report-337.pdf' }], 'none', chat);
    expect(r).toMatchObject({ ok: false, done: 0 });
    expect(r.text).toContain('lists nothing of what it shows');
    expect(acted).toHaveLength(0);
    const alone = await core.services.computer.act({ type: 'click', ...at, label: 'report-337.pdf' }, chat);
    expect(alone).toMatchObject({ ok: false, text: expect.stringContaining('lists nothing of what it shows') });
    expect(alone.text).not.toContain('scroll_to');
    expect(acted).toHaveLength(0);
    expect(Date.now() - began).toBeLessThan(1000);
  });

  it('reads the window first when it is no longer as the look before saw it', async () => {
    win.els = rows();
    await look();
    win.pic = 'something else';
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(win.walks).toBe(4);
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 400 });
  });

  it('goes the whole way in one more turn in a list that scrolls by whole pages (measured by the lines the pages came to)', async () => {
    win.els = rows();
    win.page = 292;
    // a page shorter than the 3 lines of the turn that measures (Windows reckons a wheel line as 120 px)
    win.perLine = 120;
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(r.text).toContain('"Row 150" shows now.');
    // one turn to measure by, one the whole way: no third turn back, and no page more than each turn asked for
    expect(win.walks).toBe(3);
    expect(acted.filter((a) => a.type === 'scroll')).toHaveLength(2);
    expect(Math.abs(win.els[150]!.y - 400)).toBeLessThanOrEqual(292);
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: win.els[150]!.y });
  });

  it('works out where a numbered row is from the numbers that show, in a list that only makes the rows it shows', async () => {
    win.els = rows();
    win.onlyShown = true;
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: 400 });
    expect(win.walks).toBeLessThanOrEqual(5);
  });

  it('counts from the numbered rows on the picture when a row out of sight is listed where its list ends', async () => {
    // (a list scrolled part of the way, so that a row at its top or bottom edge is half out of sight in every look:
    // such a row is listed by the part of it that shows)
    win.els = rows().map((e) => ({ ...e, y: e.y - 593 }));
    win.clipped = true;
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(Math.abs(win.els[150]!.y - 400)).toBeLessThanOrEqual(8);
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: win.els[150]!.y });
    // as few looks as in a list that says where every row is
    expect(win.walks).toBe(3);
  });

  it('reads a list that glides to its place only once it has come to rest', async () => {
    win.els = rows();
    win.glide = 1200;
    await look();
    acted.length = 0;
    // with the waits as they are outside the tests
    const settle = core.services.computer.settleMs;
    core.services.computer.settleMs = null;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'none', chat).finally(() => { core.services.computer.settleMs = settle; });
    expect(r).toMatchObject({ ok: true, done: 2 });
    // one short turn to measure by and the way there (a line more or less to end on the row), none of it gone twice
    expect(Math.abs(lines() - 280)).toBeLessThanOrEqual(1);
    expect(acted.filter((a) => a.type === 'scroll').reduce((sum, a) => sum + Number(parseDetail(a.detail).amount), 0)).toBeLessThanOrEqual(282);
    expect(win.walks).toBeLessThanOrEqual(5);
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: Math.round(win.els[150]!.y) });
  }, 20_000);

  it('pages through a list that says nothing of where a row is, the way it is told', async () => {
    win.els = Array.from({ length: 80 }, (_, i) => ({ role: 'button', label: ['pear', 'fig', 'plum', 'kiwi'][i % 4] + ' ' + 'abcdefghijklmnopqrstuvwxyz'[i % 26] + String.fromCharCode(97 + Math.floor(i / 26)), x: 300, y: 100 + i * 30, row: true }));
    win.onlyShown = true;
    const want = win.els[60]!.label;
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo(want, 'down'), ...at }, { type: 'click', label: want }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    const click = acted.at(-1)!;
    expect(click.type).toBe('click');
    expect(win.els[60]).toMatchObject({ y: click.y });
    // never further in one go than what the list shows
    expect(Math.max(...acted.filter((a) => a.type === 'scroll').map((a) => Number(parseDetail(a.detail).amount) * 15))).toBeLessThanOrEqual(800);
  });

  it('scrolls back up to a row above', async () => {
    win.els = rows().map((e) => ({ ...e, y: e.y - 3000 }));
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 20'), ...at }], 'none', chat);
    expect(r.ok).toBe(true);
    expect(lines()).toBeLessThan(0);
    expect(win.els[20]!.y).toBeGreaterThan(40);
    expect(win.els[20]!.y).toBeLessThan(760);
  });

  it('says so when the row is there already, and gives up when nothing moves', async () => {
    win.els = rows();
    await look();
    acted.length = 0;
    expect((await core.services.computer.batch([{ ...scrollTo('Row 5'), ...at }], 'none', chat)).text).toContain('"Row 5" already shows.');
    expect(acted).toEqual([]);
    win.perLine = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'none', chat);
    expect(r).toMatchObject({ ok: false, done: 0 });
    expect(r.text).toContain('did not come into view');
    expect(acted.some((a) => a.type === 'click')).toBe(false);
  });
});

describe('reading a window less', () => {
  const scrollTo = (label: string): ComputerAction => ({ type: 'scroll', detail: JSON.stringify({ until: { label } }) });

  it("starts a scroll to a row from the bot's own look when the window is as it was then, and reads it again when it is not", async () => {
    win.els = rows();
    await look();
    expect((await core.services.computer.batch([{ ...scrollTo('Row 5'), ...at }], 'none', chat)).text).toContain('already shows');
    expect(win.walks).toBe(1);
    // another picture (the user scrolled, new content came): read again
    win.pic = 'moved by someone else';
    expect((await core.services.computer.batch([{ ...scrollTo('Row 5'), ...at }], 'none', chat)).text).toContain('already shows');
    expect(win.walks).toBe(2);
    // the same picture somewhere else on the screen: read again too (points on the screen moved)
    Object.assign(win, { w: 1000, h: 790 });
    await core.services.computer.batch([{ ...scrollTo('Row 5'), ...at }], 'none', chat);
    expect(win.walks).toBe(3);
    // and never after a step went to the window
    Object.assign(win, { w: 1000, h: 800 });
    await look();
    await core.services.computer.act({ type: 'key', ...at, key: 'shift' }, chat, 'none');
    await core.services.computer.batch([{ ...scrollTo('Row 5'), ...at }], 'none', chat);
    expect(win.walks).toBe(5);
  });

  it('looks at the end of a batch that ends on a scroll to a row with the read that found it', async () => {
    win.els = rows();
    await look();
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }], 'auto', chat);
    expect(r.ok).toBe(true);
    expect(r.text).toContain('"Row 150" shows now.');
    expect(r.text).toContain('Its elements are as you last read them.');
    expect(r.frame).toBeDefined();
    // the look, then a read after each of the two turns, the last of them the look at the end
    expect(win.walks).toBe(3);
  });

  it('waits for nothing after a batch that stopped on a label it read the window for: that read is the look', async () => {
    await look();
    const settle = core.services.computer.settleMs;
    core.services.computer.settleMs = null;
    core.services.computer.labelWaitMs = 100;
    const t = Date.now();
    const r = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }, { type: 'click', label: 'Missing' }], 'auto', chat)
      .finally(() => { core.services.computer.settleMs = settle; core.services.computer.labelWaitMs = 1500; });
    expect(r).toMatchObject({ ok: false, done: 1 });
    expect(r.text).toContain('Its elements are as you last read them.');
    // (a click's wait for the window to settle is a quarter second)
    expect(Date.now() - t).toBeLessThan(330);
    // the look, and two reads while the label was waited for, the last of them the look at the end
    expect(win.walks).toBe(3);
  });

  it("scrolls to a row of a big window from the bot's full-size look, and aims in a full-size read", async () => {
    Object.assign(win, { w: 2000, h: 1000 });
    win.els = rows();
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'auto', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    // straight there, as in a window whose pictures are all one size: 3 lines to measure by, then the rest (row 150 is
    // 4100 px below the window's middle, 15 px a line)
    expect(acted.filter((a) => a.type === 'scroll').reduce((sum, a) => sum + Number(parseDetail(a.detail).amount), 0)).toBe(273);
    // (in pixels of the newest read, at full size)
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: win.els[150]!.y });
    expect(win.walks).toBeLessThanOrEqual(4);
    expect(Math.abs(win.els[150]!.y - 500)).toBeLessThanOrEqual(15);
  });

  it('reads a big window for a label at the size of the whole look the batch ends with, so that read is the look', async () => {
    Object.assign(win, { w: 2000, h: 1000 });
    await look();
    core.services.computer.labelWaitMs = 100;
    const r = await core.services.computer.batch([{ type: 'key', ...at, key: 'shift' }, { type: 'click', label: 'Missing' }], 'window', chat).finally(() => { core.services.computer.labelWaitMs = 1500; });
    expect(r).toMatchObject({ ok: false, done: 1 });
    expect([r.frame?.width, r.frame?.height]).toEqual([2000, 1000]);
    expect(win.walks).toBe(3);
  });

  it('gives computer_window only what changed when asked (changes: true), the whole list the first time and as before otherwise', async () => {
    const window = (changes?: boolean) => core.services.computer.act({ type: 'window', ...at, detail: JSON.stringify({ max_elements: 300, ...(changes ? { changes } : {}) }) }, chat);
    const first = await window(true);
    expect(first.text).toContain('the whole list (4)');
    expect(first.frame).toBeDefined();
    win.els = [...form(), { role: 'button', label: 'Undo', x: 600, y: 200 }];
    win.pic = 'with undo';
    const again = await window(true);
    expect(again.text).toContain('+ [4] button "Undo"');
    expect(again.text).not.toContain('whole list');
    expect([again.frame?.width, again.frame?.height]).toEqual([1000, 800]);
    const same = await window(true);
    expect(same.frame).toBeUndefined();
    expect(same.text).toContain('Its elements are as you last read them.');
    expect((await window()).text).toContain('the whole list (5)');
  });
});

describe('after a scroll', () => {
  it('looks a label or an element number up where the row is now, not where the last look had it', async () => {
    win.els = rows();
    await look();
    acted.length = 0;
    await core.services.computer.act({ type: 'scroll', ...at, label: 'Row 3', detail: JSON.stringify({ direction: 'down', amount: 4 }) }, chat, 'none');
    const walks = win.walks;
    await core.services.computer.act({ type: 'click', ...at, label: 'Row 10' }, chat, 'none');
    await core.services.computer.act({ type: 'click', ...at, element: '12' }, chat, 'none');
    // 4 lines of 15 px up from where the look had them
    expect(acted.slice(1).map((a) => [a.x, a.y])).toEqual([[300, 340], [300, 400]]);
    // one fresh walk, for the first of them
    expect(win.walks).toBe(walks + 1);
  });
});

describe('an answer on its way', () => {
  const answer = (): void => { win.els = [...form(), { role: 'button', label: 'Result 1', x: 200, y: 300 }]; win.pic = 'with results'; };

  it('watches the window a moment after an Enter that changed nothing yet, and that read is the look', async () => {
    await look();
    const t = Date.now();
    setTimeout(answer, 300);
    const r = await core.services.computer.batch([{ type: 'key', ...at, key: 'enter' }], 'auto', chat);
    expect(r.ok).toBe(true);
    // (a new row: the whole list comes back)
    expect(r.text).toContain('the whole list (5)');
    expect(Date.now() - t).toBeLessThan(1200);
  });

  it('costs pictures, not reads, when the window stays as it was', async () => {
    await look();
    core.services.computer.quietWaitMs = 200;
    const walks = win.walks;
    const r = await core.services.computer.batch([{ type: 'click', ...at, label: 'Cancel' }], 'auto', chat).finally(() => { core.services.computer.quietWaitMs = null; });
    expect(r.text).toContain('Its elements are as you last read them.');
    // the look at the end, and no more
    expect(win.walks).toBe(walks + 1);
    expect(win.glances).toBeGreaterThan(1);
  });

  it('does not wait after a step that failed', async () => {
    await look();
    core.services.computer.labelWaitMs = 100;
    const t = Date.now();
    const r = await core.services.computer.batch([{ type: 'click', ...at, label: 'Missing' }], 'auto', chat).finally(() => { core.services.computer.labelWaitMs = 1500; });
    expect(r.ok).toBe(false);
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('ends a fixed wait after a look once the window shows something new', async () => {
    await look();
    const t = Date.now();
    setTimeout(answer, 200);
    const r = await core.services.computer.batch([{ type: 'wait', ...at, detail: '4000' }], 'auto', chat);
    expect(r.text).toContain('the whole list (5)');
    expect(Date.now() - t).toBeLessThan(1500);
  });

  it('ends a wait after a step once the window has changed and then stayed the same, and waits the whole time when it doesn\'t change', async () => {
    await look();
    let t = Date.now();
    setTimeout(answer, 300);
    const r = await core.services.computer.batch([{ type: 'click', ...at, label: 'Cancel' }, { type: 'wait', ...at, detail: '5000' }], 'none', chat);
    expect(r.ok).toBe(true);
    expect(Date.now() - t).toBeGreaterThanOrEqual(900);
    expect(Date.now() - t).toBeLessThan(2500);
    t = Date.now();
    await core.services.computer.batch([{ type: 'click', ...at, label: 'Cancel' }, { type: 'wait', ...at, detail: '600' }], 'none', chat);
    expect(Date.now() - t).toBeGreaterThanOrEqual(600);
  });

  it('waits the whole time when nothing changes', async () => {
    await look();
    const t = Date.now();
    const r = await core.services.computer.batch([{ type: 'wait', ...at, detail: '400' }], 'auto', chat);
    expect(r.ok).toBe(true);
    expect(Date.now() - t).toBeGreaterThanOrEqual(400);
  });

  it('finds a window by its name for a step that gives no pid or window id', async () => {
    await look();
    acted.length = 0;
    const r = await core.services.computer.batch([{ type: 'click', app: 'Doc', label: 'Submit' }, { type: 'click', label: 'Cancel' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(acted.map((a) => [a.pid, a.windowId])).toEqual([[at.pid, at.windowId], [at.pid, at.windowId]]);
    const none = await core.services.computer.batch([{ type: 'click', app: 'Calculator', label: 'Submit' }], 'none', chat);
    expect(none.ok).toBe(false);
    expect(none.text).toContain('No window called "Calculator"');
  });
});

describe('a batch that starts without a look', () => {
  const scrollTo = (label: string): ComputerAction => ({ type: 'scroll', detail: JSON.stringify({ until: { label } }) });

  it("aims a later step by the read a scroll_to before it just made, not by reading the window again", async () => {
    win.els = rows();
    const alone = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }], 'none', chat);
    expect(alone.ok).toBe(true);
    const scrollReads = win.walks;
    // the same in a window the bot hasn't read either, with a click on the row after it
    at = { pid: at.pid + 1000, windowId: at.windowId + 1000 };
    win.els = rows();
    win.walks = 0;
    acted.length = 0;
    const r = await core.services.computer.batch([{ ...scrollTo('Row 150'), ...at }, { type: 'click', label: 'Row 150' }], 'none', chat);
    expect(r).toMatchObject({ ok: true, done: 2 });
    expect(acted.at(-1)).toMatchObject({ type: 'click', x: 300, y: win.els[150]!.y });
    // the scroll's reads, and none for the click
    expect(win.walks).toBe(scrollReads);
  });
});
