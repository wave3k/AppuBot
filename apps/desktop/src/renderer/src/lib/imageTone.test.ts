import { describe, expect, it } from 'vitest';
import { backdropFor, toneOf } from './imageTone';

const fill = (n: number, rgba: [number, number, number, number]) => Uint8ClampedArray.from(Array.from({ length: n }, () => rgba).flat());

describe('image tone', () => {
  it('reads a dark mark on a see-through background as dark and mostly clear', () => {
    const px = [...fill(90, [0, 0, 0, 0]), ...fill(10, [30, 20, 20, 255])];
    const tone = toneOf(px);
    expect(tone.clear).toBeCloseTo(0.9);
    expect(tone.luma).toBeLessThan(0.2);
  });

  it('puts a dark logo on a light backdrop and a light one on a dark backdrop', () => {
    expect(backdropFor(toneOf([...fill(90, [0, 0, 0, 0]), ...fill(10, [30, 20, 20, 255])])).scheme).toBe('light');
    expect(backdropFor(toneOf([...fill(90, [0, 0, 0, 0]), ...fill(10, [240, 240, 240, 255])])).scheme).toBe('dark');
  });

  it('keeps a deep backdrop around a full picture, tinted by its colour', () => {
    const b = backdropFor(toneOf(fill(100, [250, 250, 250, 255])));
    expect(b.scheme).toBe('dark');
    expect(b.css).toMatch(/^rgb\(\d+,\d+,\d+\)$/);
  });

  it('copes with an empty or fully clear picture', () => {
    expect(toneOf([]).luma).toBe(0.5);
    expect(toneOf(fill(10, [0, 0, 0, 0])).clear).toBe(1);
  });
});
