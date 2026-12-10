// The Dashboard's grid on screen: cells of DASHBOARD_COLUMNS columns and fixed-height rows, a card's rectangle, and the
// cell a drag or a resize lands on (protocol dashboard.ts settles the rest of the board around it).
import { DASHBOARD_COLUMNS, boxesOverlap, clampBox, settleBoxes, type GridBox } from '@appubot/protocol';

export const ROW_PX = 64;
export const GAP_PX = 12;
/** under this width the cards stack in one column, in reading order, and don't move */
export const STACK_BELOW_PX = 560;

export const columnWidth = (boardWidth: number): number => Math.max(0, (boardWidth - GAP_PX * (DASHBOARD_COLUMNS - 1)) / DASHBOARD_COLUMNS);

export function boxRect(b: Omit<GridBox, 'id'>, colW: number): { left: number; top: number; width: number; height: number } {
  return { left: b.x * (colW + GAP_PX), top: b.y * (ROW_PX + GAP_PX), width: b.w * colW + (b.w - 1) * GAP_PX, height: b.h * ROW_PX + (b.h - 1) * GAP_PX };
}

export const boardHeight = (boxes: readonly Omit<GridBox, 'id'>[]): number =>
  boxes.reduce((m, b) => Math.max(m, (b.y + b.h) * (ROW_PX + GAP_PX) - GAP_PX), 0);

/** the box moved by a pointer that went `dx`, `dy` pixels (dx along the reading direction) */
export const movedBox = <B extends GridBox>(b: B, dx: number, dy: number, colW: number): B =>
  clampBox({ ...b, x: b.x + Math.round(dx / (colW + GAP_PX)), y: b.y + Math.round(dy / (ROW_PX + GAP_PX)) });

/** the box resized from its far corner by `dx`, `dy` pixels */
export const resizedBox = <B extends GridBox>(b: B, dx: number, dy: number, colW: number): B =>
  clampBox({ ...b, w: b.w + Math.round(dx / (colW + GAP_PX)), h: b.h + Math.round(dy / (ROW_PX + GAP_PX)) });

/**
 * The board as it would settle with `box` where the pointer has it. A card moved (from `origin`) onto one card of its
 * own size trades places with it, so the rest stay put; otherwise the others make room (protocol `settleBoxes`).
 */
export function previewLayout<B extends GridBox>(boxes: readonly B[], box: GridBox, origin?: GridBox): B[] {
  const placed = boxes.map((b) => (b.id === box.id ? { ...b, x: box.x, y: box.y, w: box.w, h: box.h } : b));
  if (origin && (origin.x !== box.x || origin.y !== box.y) && origin.w === box.w && origin.h === box.h) {
    const hit = placed.filter((b) => b.id !== box.id && boxesOverlap(b, box));
    const other = hit.length === 1 && hit[0]!.w === box.w && hit[0]!.h === box.h ? hit[0]! : null;
    const there = other ? { ...other, x: origin.x, y: origin.y } : null;
    if (there && !placed.some((b) => b.id !== box.id && b.id !== there.id && boxesOverlap(b, there))) {
      return settleBoxes(placed.map((b) => (b.id === there.id ? there : b)), box.id);
    }
  }
  return settleBoxes(placed, box.id);
}

/** whether two layouts put every box in the same place */
export const sameLayout = (a: readonly GridBox[], b: readonly GridBox[]): boolean =>
  a.length === b.length && a.every((p, i) => { const q = b[i]!; return p.id === q.id && p.x === q.x && p.y === q.y && p.w === q.w && p.h === q.h; });

/** A number as a card shows it: short for big ones (12.3K), two decimals at most. */
export function formatNumber(v: number, compact = false): string {
  if (!Number.isFinite(v)) return '';
  const notation = compact && Math.abs(v) >= 10_000 ? 'compact' : 'standard';
  return new Intl.NumberFormat(undefined, { notation, maximumFractionDigits: notation === 'compact' ? 1 : Number.isInteger(v) ? 0 : 2 }).format(v);
}

/** Round steps for an axis from 0 (or below) to the top value, about `count` of them. */
export function axisTicks(lo: number, hi: number, count = 4): number[] {
  const low = Math.min(0, lo);
  const high = hi > low ? hi : low + 1;
  const raw = (high - low) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(low / step) * step; v <= high + step * 0.001; v += step) out.push(Number(v.toFixed(10)));
  if (out[out.length - 1]! < high) out.push(out[out.length - 1]! + step);
  return out;
}
