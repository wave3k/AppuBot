/**
 * What an image's own colours say about the backdrop behind it: a dark logo on a transparent background vanishes on a
 * dark screen, a white one on a light screen. Pure (pixels in, colour out) so it is tested apart from the viewer.
 */
export interface Tone {
  /** mean colour of what is drawn (alpha-weighted), 0..255 */
  rgb: [number, number, number];
  /** perceived brightness of that colour, 0 (black) .. 1 (white) */
  luma: number;
  /** the share of pixels that are mostly see-through, 0..1 */
  clear: number;
}

/** RGBA pixels (a canvas's `getImageData().data`) read as a tone. */
export function toneOf(px: ArrayLike<number>): Tone {
  let r = 0, g = 0, b = 0, w = 0, clear = 0;
  const n = Math.floor(px.length / 4);
  for (let i = 0; i < n; i++) {
    const a = px[i * 4 + 3]! / 255;
    if (a < 0.5) clear++;
    r += px[i * 4]! * a; g += px[i * 4 + 1]! * a; b += px[i * 4 + 2]! * a; w += a;
  }
  if (!n || w < 1e-6) return { rgb: [128, 128, 128], luma: 0.5, clear: n ? 1 : 0 };
  const rgb: [number, number, number] = [r / w, g / w, b / w];
  return { rgb, luma: (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255, clear: clear / n };
}

const mix = (c: readonly number[], base: readonly number[], amount: number): string =>
  `rgb(${[0, 1, 2].map((i) => Math.round(base[i]! + (c[i]! - base[i]!) * amount)).join(',')})`;

export interface Backdrop { css: string; scheme: 'light' | 'dark' }

/**
 * The backdrop that shows an image best. A picture with see-through areas (a logo, a cut-out) gets the opposite of its
 * own brightness, lightly tinted by its colour; a full picture gets a deep backdrop of its colour (no flash of white
 * around a dark photo, no black slab around a bright one).
 */
export function backdropFor(tone: Tone): Backdrop {
  if (tone.clear > 0.2) {
    return tone.luma < 0.55
      ? { css: mix(tone.rgb, [244, 244, 242], 0.07), scheme: 'light' }
      : { css: mix(tone.rgb, [16, 16, 18], 0.10), scheme: 'dark' };
  }
  return { css: mix(tone.rgb, [12, 12, 14], 0.14), scheme: 'dark' };
}

/** Reads an image's tone from a few hundred pixels of it; null when the browser won't let it be read (a picture from another site). */
export async function readTone(src: string): Promise<Tone | null> {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = src;
    await img.decode();
    const edge = 48;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = edge;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, edge, edge);
    return toneOf(ctx.getImageData(0, 0, edge, edge).data);
  } catch {
    return null;
  }
}
