/**
 * What a bot has read of a window's elements, so a later look can say only what changed.
 *
 * A look at a window lists up to a few hundred elements, each with a number the bot may aim at. Sent whole after
 * every step, that list is most of what a turn sends the model. So the list a bot has read is kept (per chat and
 * window), and a later look lists only the rows that are new, gone or carry another value. The rows it leaves out
 * keep the numbers the bot knows, whatever the driver numbers them in its newer walk: a number is looked up here.
 */
import { truncate } from '../util';
import type { ElementRow, WindowList } from './computerBackend';

export interface ViewRow extends ElementRow { id: string }

export interface WindowView {
  /** the rows as the bot last read them (null: it has had pictures of the window, but no list yet) */
  rows: ViewRow[] | null;
  /** where each number the bot knows points in the newest walk of the window */
  tokens: Map<string, string>;
  /** the text the window showed at that read */
  shown: string;
  /** how many elements that read listed at most: a later one lists as many */
  maxElements: number;
  /** numbers for rows that show up later start here, so one that left is never given out again */
  next: number;
  /** the newest picture of the window that went to the bot: its size, and the picture as the backend gave it */
  picture?: { width: number; height: number; data: string };
}

export const newView = (): WindowView => ({ rows: null, tokens: new Map(), shown: '', maxElements: 300, next: 0 });

const line = (r: { id: string; role: string; label: string; value: string }): string =>
  `[${r.id}] ${r.role.replace(/^AX/, '')}${r.label ? ` "${truncate(r.label, 80)}"` : ''}${r.value ? ` = "${truncate(r.value, 60)}"` : ''}`;

/** containers a window is built of, which a bot never aims at when they have no name of their own */
const HOLDERS = new Set(['panel', 'section', 'filler', 'landmark', 'grouping', 'generic', 'redundant object', 'group', 'unknown', 'layout area', 'split group', 'pane', 'custom', 'div', 'form']);

/** A row that only holds others: a container with no name (or only the marks a page puts for what it holds) and no value. */
export function bareHolder(r: { role: string; label: string; value: string }): boolean {
  const role = r.role.replace(/^AX/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return HOLDERS.has(role) && !r.label.replace(/[\ufffc\s]/g, '') && !r.value.trim();
}

/**
 * The whole list, as a first look gives it: each row under the number the driver gave it, the containers with no
 * name of their own left out (`all` keeps them).
 */
export function listText(list: WindowList, all = false): string {
  return list.rows.filter((r) => all || !bareHolder(r)).map((r) => line({ ...r, id: String(r.index) })).join('\n');
}

/** Rows that can't be told apart by what the bot reads of them (same role and label), in the walk's order. */
function groups<T extends { role: string; label: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const key = `${r.role}\u0000${r.label}`;
    const g = out.get(key);
    if (g) g.push(r); else out.set(key, [r]);
  }
  return out;
}

/** The bot has read this list whole: its rows carry the driver's own numbers. */
export function readWhole(view: WindowView, list: WindowList, maxElements: number): void {
  view.rows = list.rows.map((r) => ({ ...r, id: String(r.index) }));
  view.tokens = new Map(view.rows.map((r) => [r.id, r.token]));
  view.shown = list.shown;
  view.maxElements = maxElements;
  view.next = list.rows.reduce((max, r) => Math.max(max, r.index + 1), 0);
}

/**
 * A newer walk of the window that the bot is not shown (a label looked up, a wait for something to show): the numbers
 * it knows follow their rows into it. A row that is gone, or whose look-alikes changed in number, loses its number.
 */
export function follow(view: WindowView, list: WindowList): void {
  if (!view.rows) return;
  const now = groups(list.rows);
  view.tokens = new Map();
  for (const [key, known] of groups(view.rows)) {
    const same = now.get(key);
    if (!same || same.length !== known.length) continue;
    known.forEach((r, i) => view.tokens.set(r.id, same[i]!.token));
  }
}

/**
 * What changed between the list the bot read and this one, as lines for it to read: "+" a row that is new (with its
 * number), "~" a row whose value changed, "-" a row that is gone. Rows are matched by role and label, look-alikes in
 * the walk's order; when their number changed nobody can say which of them stayed, so all of them count as gone and
 * new. The view becomes this list. Null when so much changed that the whole list is the shorter read (the caller
 * sends that instead).
 */
export function readChanges(view: WindowView, list: WindowList): string[] | null {
  if (!view.rows) return null;
  const before = groups(view.rows);
  const now = groups(list.rows);
  const added: string[] = [];
  const changed: string[] = [];
  const gone: string[] = [];
  const rows: ViewRow[] = [];
  let next = view.next;
  for (const [key, same] of now) {
    const known = before.get(key);
    if (known && known.length === same.length) {
      same.forEach((r, i) => {
        const row = { ...r, id: known[i]!.id };
        rows.push(row);
        if (r.value !== known[i]!.value && !bareHolder(row)) changed.push(`~ ${line(row)}`);
      });
      continue;
    }
    for (const r of same) {
      const row = { ...r, id: String(next++) };
      rows.push(row);
      if (!bareHolder(row)) added.push(`+ ${line(row)}`);
    }
  }
  for (const [key, known] of before) {
    if (now.get(key)?.length === known.length) continue;
    for (const r of known) if (!bareHolder(r)) gone.push(`- ${line(r)}`);
  }
  const lines = [...added, ...changed, ...gone];
  if (lines.length > Math.max(20, list.rows.length / 2)) return null;
  // in the walk's order, as a whole list is
  const order = new Map(list.rows.map((r, i) => [r.token, i]));
  view.rows = rows.sort((a, b) => order.get(a.token)! - order.get(b.token)!);
  view.tokens = new Map(rows.map((r) => [r.id, r.token]));
  view.next = next;
  if (list.shown !== view.shown) lines.push(list.shown ? `Text shown now: ${list.shown}` : 'It shows no text now.');
  view.shown = list.shown;
  return lines;
}

/** Does the window show this text anywhere (an element's label or value, or its static text)? Case aside. */
/** What a window shows in its element list, to tell whether it changed: its rows and its text, not their numbers. */
export function listShows(list: WindowList): string {
  return list.rows.map((r) => `${r.role}\t${r.label}\t${r.value}`).join('\n') + '\n' + list.shown;
}

/** The window's list is still exactly as the bot last read it: every row, and the text it shows. */
export function asRead(view: WindowView, list: WindowList): boolean {
  const rows = view.rows;
  return !!rows && rows.length === list.rows.length && list.shown === view.shown && list.rows.every((r, i) => r.role === rows[i]!.role && r.label === rows[i]!.label && r.value === rows[i]!.value);
}

export function showsText(list: WindowList, text: string): boolean {
  const want = text.trim().toLowerCase();
  if (!want) return false;
  return list.shown.toLowerCase().includes(want) || list.rows.some((r) => r.label.toLowerCase().includes(want) || r.value.toLowerCase().includes(want));
}
