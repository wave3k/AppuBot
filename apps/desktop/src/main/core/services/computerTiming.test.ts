import { describe, expect, it } from 'vitest';
import { CallTimer, timingLine } from './computerTiming';
import { pickWindow } from './cuaBackend';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('where a computer call spends its time', () => {
  it('counts each part only for its own time: a part inside another is not counted twice', async () => {
    const t = new CallTimer('batch');
    t.waited(40);
    await t.time('wait', async () => {
      await sleep(30);
      await t.time('look', () => sleep(60));
    });
    t.call('get_window_state', 55);
    t.call('get_window_state', 25);
    const r = t.done(3);
    expect(r.hops.look).toBeGreaterThanOrEqual(55);
    expect(r.hops.wait).toBeGreaterThanOrEqual(25);
    // the wait's own time, not the look inside it
    expect(r.hops.wait).toBeLessThan(55);
    expect(r.hops.gate).toBe(40);
    // the time before the call had the computer is in its total
    expect(r.totalMs).toBeGreaterThanOrEqual(130);
    expect(r.calls.get_window_state).toEqual({ n: 2, ms: 80 });
  });

  it('says it in one line, the biggest parts first', () => {
    const line = timingLine({ kind: 'batch', steps: 2, totalMs: 900, hops: { look: 600, input: 100, settle: 0, other: 200 }, calls: { get_window_state: { n: 2, ms: 580 }, click: { n: 1, ms: 40 } } });
    expect(line).toBe('batch of 2 in 900 ms: look 600, other 200, input 100 · get_window_state 2× 580 ms, click 1× 40 ms');
    expect(timingLine({ kind: 'click', steps: 1, totalMs: 120, hops: {}, calls: {} })).toBe('click in 120 ms');
  });
});

describe('a window by its name', () => {
  const windows = [
    { title: 'Inbox - Mail', app: 'Mail', z_index: 1 },
    { title: 'Bench Tasks', app: 'Chromium-browser', z_index: 5 },
    { title: 'Notes', app: 'gnome-text-editor', z_index: 2 },
    { title: 'Report.txt - Notepad', app: 'notepad.exe', z_index: 3 },
    { title: 'Bench Tasks old', app: 'Chromium-browser', z_index: 9 },
  ];

  it('is a whole title first, then a whole app name, then one that has the name in it', () => {
    expect(pickWindow(windows, 'bench tasks')?.z_index).toBe(5);
    expect(pickWindow(windows, 'Mail')?.title).toBe('Inbox - Mail');
    expect(pickWindow(windows, 'notepad')?.title).toBe('Report.txt - Notepad');
    expect(pickWindow(windows, 'gnome text editor')?.title).toBe('Notes');
    // among windows that only have it in their names, the frontmost
    expect(pickWindow(windows, 'chromium')?.title).toBe('Bench Tasks old');
  });

  it('is none for a name no window has, or no name', () => {
    expect(pickWindow(windows, 'Calculator')).toBeUndefined();
    expect(pickWindow(windows, '  ')).toBeUndefined();
  });
});
