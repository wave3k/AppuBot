import { describe, expect, it } from 'vitest';
import { GAP_PX, ROW_PX, axisTicks, boardHeight, boxRect, columnWidth, movedBox, previewLayout, resizedBox, sameLayout } from './dashboardLayout';

describe('the Dashboard grid on screen', () => {
  const colW = columnWidth(12 * 60 + 11 * GAP_PX);

  it('draws a box over its cells, gaps included', () => {
    expect(colW).toBe(60);
    expect(boxRect({ x: 1, y: 1, w: 3, h: 2 }, colW)).toEqual({ left: 72, top: ROW_PX + GAP_PX, width: 3 * 60 + 2 * GAP_PX, height: 2 * ROW_PX + GAP_PX });
    expect(boardHeight([{ x: 0, y: 0, w: 3, h: 2 }, { x: 3, y: 1, w: 3, h: 3 }])).toBe(4 * (ROW_PX + GAP_PX) - GAP_PX);
  });

  it('snaps a drag and a resize to whole cells inside the grid', () => {
    const b = { id: 'a', x: 2, y: 2, w: 3, h: 2 };
    expect(movedBox(b, 70, -80, colW)).toMatchObject({ x: 3, y: 1 });
    expect(movedBox(b, -1000, -1000, colW)).toMatchObject({ x: 0, y: 0 });
    expect(movedBox(b, 1000, 0, colW)).toMatchObject({ x: 9 });
    expect(resizedBox(b, 140, 80, colW)).toMatchObject({ w: 5, h: 3 });
    expect(resizedBox(b, -500, -500, colW)).toMatchObject({ w: 2, h: 2 });
  });

  it('previews the board settled around the box being dragged', () => {
    const boxes = [{ id: 'a', x: 0, y: 0, w: 6, h: 2 }, { id: 'b', x: 6, y: 0, w: 6, h: 2 }];
    const out = previewLayout(boxes, { id: 'b', x: 0, y: 0, w: 6, h: 2 });
    expect(out).toEqual([{ id: 'a', x: 0, y: 2, w: 6, h: 2 }, { id: 'b', x: 0, y: 0, w: 6, h: 2 }]);
    expect(sameLayout(out, boxes)).toBe(false);
    expect(sameLayout(boxes, boxes.map((x) => ({ ...x })))).toBe(true);
  });

  it('trades places when a card is dropped onto one of its own size, so the rest stay put', () => {
    const boxes = [{ id: 'a', x: 0, y: 0, w: 3, h: 2 }, { id: 'b', x: 3, y: 0, w: 3, h: 2 }, { id: 'c', x: 6, y: 0, w: 3, h: 2 }, { id: 'd', x: 0, y: 2, w: 6, h: 4 }];
    const out = previewLayout(boxes, { id: 'c', x: 0, y: 0, w: 3, h: 2 }, boxes[2]);
    expect(out.map((b) => [b.id, b.x, b.y])).toEqual([['a', 6, 0], ['b', 3, 0], ['c', 0, 0], ['d', 0, 2]]);
    // a card of another size makes room instead
    const pushed = previewLayout(boxes, { id: 'd', x: 0, y: 0, w: 6, h: 4 }, boxes[3]);
    expect(pushed.find((b) => b.id === 'a')!.y).toBeGreaterThanOrEqual(4);
  });

  it('picks round axis steps that reach the top value', () => {
    expect(axisTicks(0, 87)).toEqual([0, 25, 50, 75, 100]);
    expect(axisTicks(0, 0)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(axisTicks(-5, 10)[0]).toBeLessThanOrEqual(-5);
  });
});
