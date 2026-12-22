/**
 * The bot avatar, AppuBot's own: a soft, plush body in the bot's colour (lit from above, deeper at the foot, a frosted
 * inner edge) with two white pill eyes, and something it may wear (protocol `BotAccessory`: a cap, headphones, round
 * glasses, a beret, a bow, daisies). Pure geometry and colours in a 100×100 box, and the markup every SVG drawing of it
 * shares (botSkinSvg, botWearSvg, BOT_FILTERS); the desktop (components/ui/BotAvatar.tsx), the phone
 * (src/ui/BotAvatar.tsx) and the site only draw it. The bodies are drawn in scripts/bot-shapes.mjs (botShapes.ts). How
 * it moves: botMotion.ts.
 *
 * Three finishes, by how big it is drawn (botFinish): plain under BOT_FINISH.soft px (crisp vector only, so a list of
 * small avatars costs no filter), soft from there (its edge blurred a little, the inner edge glowing), and fuzz from
 * BOT_FINISH.fuzz px where a place asks for it (the desktop and the site: the soft edge broken into fine fuzz, a nap
 * over the body). The phone stays plain or soft. Bump Telegram's `photoKey` when the drawing changes.
 */
import type { BotAccessory, BotShape } from '@appubot/protocol';
import { BOT_SHAPES, type BotPart } from './botShapes';
import { bodyEdge, bodySpan, characterBox, movePath, type CharacterFigure } from './characters';
import { CHIEF_BADGE, chiefBadgeSvg } from './chiefBadge';

export type { BotPart } from './botShapes';

type Pt = readonly [number, number];
const f = (n: number) => +n.toFixed(2);

const shapes = Object.keys(BOT_SHAPES) as BotShape[];
/** Every shape's outline: one closed path in the 100×100 box. */
export const BOT_BODY: Readonly<Record<BotShape, string>> = Object.fromEntries(shapes.map((s) => [s, BOT_SHAPES[s].d])) as Record<BotShape, string>;

/**
 * Bodies with moving parts (botMotion.ts BOT_PART_LOOPS): the body without them (`hull`, empty when the whole body is
 * the part) and each part with the point it turns round. A drawing that moves draws the hull and the parts; a still one
 * draws BOT_BODY, which is all of it at rest, so every place that draws a bot shows the whole shape as it is.
 */
export const BOT_PARTS: Readonly<Partial<Record<BotShape, { hull: string; parts: readonly BotPart[] }>>> = Object.fromEntries(
  shapes.filter((s) => BOT_SHAPES[s].parts).map((s) => [s, BOT_SHAPES[s].parts!]),
);

function rgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `a` moved toward `b` by `t` (0..1), as #rrggbb. */
export function mixHex(a: string, b: string, t: number): string {
  const x = rgb(a) ?? [142, 142, 147];
  const y = rgb(b) ?? [142, 142, 147];
  return `#${x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

function hsl(hex: string): [number, number, number] {
  const [r, g, b] = (rgb(hex) ?? [142, 142, 147]).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function hslHex(h: number, s: number, l: number): string {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${[r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Voice mode's orb in a bot's own colour, drawn as two tones: an airy light tone over a vivid deep one
 * (the blue sky is #b8e1ff over #1f7cf2), the bot's hue at that saturation and lightness, so every bot's orb is
 * its own colour in the same style. A grey or muted bot keeps its quietness (saturation follows its own).
 */
export function orbTones(color: string): [string, string] {
  const [h, s] = hsl(color);
  const vivid = Math.min(1, s / 0.45);
  return [hslHex((h - 8 + 360) % 360, 1 * vivid, 0.86), hslHex(h, 0.89 * vivid, 0.53)];
}

function luminance(hex: string): number {
  const c = rgb(hex);
  if (!c) return 0.4;
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Bodies lighter than this are pale: lit less (they have little room to go lighter), and their pointer is dark-edged. */
const LIGHT = 0.7;

/**
 * A body's tones from its colour: the lit top, the colour itself, the deeper foot (its hue turned a little, so the
 * shading stays colourful instead of going grey) and a shade deeper still (what rings the eyes on a light body).
 */
export function botTones(color: string): { top: string; base: string; deep: string; shade: string } {
  const base = rgb(color) ? color : '#8e8e93';
  const [h, s, l] = hsl(base);
  const lum = luminance(base);
  const warm = h >= 18 && h <= 75;
  const pale = lum > LIGHT;
  return {
    top: mixHex(base, '#ffffff', pale ? 0.22 : 0.34),
    base,
    deep: pale ? hslHex(h - 4, Math.min(1, s * 1.15), l * 0.9) : hslHex(h + (warm ? -7 : 7), Math.min(1, s * 1.06), l * Math.min(0.93, 0.82 + 0.14 * lum)),
    shade: hslHex(h + (warm ? -12 : 10), Math.min(1, s * 1.1), l * Math.min(0.8, 0.6 + 0.22 * lum)),
  };
}

export interface RoundRect { x: number; y: number; w: number; h: number; r: number }

/** One piece of what a bot wears: an outline filled (one colour, or two from its top to its bottom) and/or stroked (round ends). */
export interface BotWearLayer {
  d: string;
  fill?: string | readonly [string, string];
  fillOpacity?: number;
  stroke?: string;
  width?: number;
}

/** What a bot wears, as drawn: the pieces behind its body, those over it, and whether those go over the eyes too (glasses). */
export interface BotWear {
  kind: BotAccessory;
  back: readonly BotWearLayer[];
  front: readonly BotWearLayer[];
  overEyes: boolean;
}

export interface BotAvatarLook {
  body: string;
  /** the body's box */
  box: { x0: number; y0: number; x1: number; y1: number };
  /** where the body's bottom is (viewBox y): the ground it squashes onto */
  base: number;
  /** where its middle is (viewBox y): it is drawn with this on its place's middle, and turns and shrinks round it */
  middle: number;
  /** the body's tones down its box: the lit top, its colour (at BOT_SKIN.mid of the way), the deeper foot */
  fill: readonly [string, string, string];
  /** a very light body's edge, in a deeper tone of it, so it doesn't vanish on a light surface: its colour, width and opacity */
  outline?: { color: string; width: number; opacity: number };
  /** the soft light on its upper part (cut to the body), white fading out from its middle */
  gloss: { cx: number; cy: number; rx: number; ry: number; opacity: number };
  /** the patch of the body the face lives on (not drawn): the eyes stay inside it, and it wraps round the body as the head turns (botRig.ts) */
  visor: RoundRect;
  eyes: readonly [RoundRect, RoundRect];
  eye: string;
  /** on a light body, a ring round each eye in a deeper tone of the body, so white eyes read: its colour, its width (half of it shows) and opacity */
  ring?: { color: string; width: number; opacity: number };
  /** how far the head may turn and nod, in degrees, where less than the usual (glasses stay put, so the eyes must stay in them) */
  reach?: { yaw: number; pitch: number };
  /** a body with moving parts (BOT_PARTS): the body without them and each part; `body` is still all of it at rest */
  parts?: { hull: string; parts: readonly BotPart[] };
  wear?: BotWear;
}

/**
 * What a bot is drawn as: one of the built-in shapes, or a custom character (chat-core characters.ts: its own
 * silhouette, the same soft body, eyes and motion on it).
 */
export type BotFigure = BotShape | CharacterFigure;

/**
 * The face, in units of the round bot's (`s` 1): two eyes EYE.w × EYE.h, EYE.dx either side of its middle, on a patch
 * VISOR.w × VISOR.h that they stay inside. The eyes are tall white pills, about a quarter of the body's height and close
 * together, so they read at every size (at 16 px each eye is still about 1.5 px wide and 3 px tall).
 */
export const BOT_FACE = { visor: { w: 56, h: 32 }, eye: { w: 9, h: 20.5, dx: 9.8 } } as const;

/** How the body is painted: where down its box its own colour sits, the light on it, and the glow just inside its edge. */
export const BOT_SKIN = {
  mid: 0.42,
  gloss: 0.34,
  /** plain finish: the inner edge as white strokes cut to the body, each [width, opacity] (half of a stroke shows) */
  rim: [[10, 0.1], [5, 0.13]],
  /**
   * a soft edge without a filter (the phone, where blurs can't be relied on): strokes round the outline in the body's
   * own tones, each [width, opacity], widest and faintest first, so the edge fades out over a couple of units
   */
  feather: [[5, 0.12], [3.6, 0.18], [2.2, 0.3], [1, 0.5]],
} as const;

/** The finishes (above) and the size in px each starts at. */
export type BotFinish = 'plain' | 'soft' | 'fuzz';
export const BOT_FINISH = { soft: 32, fuzz: 64 } as const;
/** The finish for an avatar `px` across; `fuzz`: this place draws the fuzz (the desktop and the site; not the phone). */
export function botFinish(px: number, fuzz = true): BotFinish {
  return px >= BOT_FINISH.fuzz && fuzz ? 'fuzz' : px >= BOT_FINISH.soft ? 'soft' : 'plain';
}

/* the glow just inside a body's edge, from its own outline: white where the outline, blurred wide, has faded, kept inside the body (`b`) */
const RIM = '<feGaussianBlur in="SourceAlpha" stdDeviation="5" result="a"/>'
  + '<feFlood flood-color="#fff" flood-opacity="0.8"/><feComposite in2="a" operator="out"/><feComposite in2="b" operator="in" result="rim"/>';

/**
 * The filters the soft and fuzz finishes use, each `<filter>`'s inside (a page defines them once: botFilterDefs).
 * soft: the edge blurred a little and the inner edge glowing. fuzz: the soft edge broken into fine fuzz by noise, the
 * glow, and a nap of the same noise over the body. wear: what it wears, a touch soft with a faint shadow under it.
 */
export const BOT_FILTERS: Readonly<Record<'soft' | 'fuzz' | 'wear', string>> = {
  soft: '<feGaussianBlur in="SourceGraphic" stdDeviation="1.3" result="b"/>' + RIM + '<feMerge><feMergeNode in="b"/><feMergeNode in="rim"/></feMerge>',
  fuzz: '<feGaussianBlur in="SourceGraphic" stdDeviation="1.5" result="s"/>'
    + '<feTurbulence type="fractalNoise" baseFrequency="0.6" numOctaves="2" seed="7" result="t"/>'
    + '<feDisplacementMap in="s" in2="t" scale="4.6" xChannelSelector="R" yChannelSelector="G"/><feGaussianBlur stdDeviation="0.35" result="b"/>'
    + RIM
    + '<feColorMatrix in="t" type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0.9 0 -0.42"/><feComposite in2="b" operator="in" result="nap"/>'
    + '<feMerge><feMergeNode in="b"/><feMergeNode in="rim"/><feMergeNode in="nap"/></feMerge>',
  wear: '<feGaussianBlur stdDeviation="0.4" result="w"/><feDropShadow in="w" dx="0" dy="1.1" stdDeviation="1.5" flood-color="#000" flood-opacity="0.2"/>',
};

/** The filters as `<filter>` elements, their ids `prefix` + soft, fuzz, wear. */
export function botFilterDefs(prefix = 'ab-bot-', only?: readonly (keyof typeof BOT_FILTERS)[]): string {
  return (only ?? (Object.keys(BOT_FILTERS) as (keyof typeof BOT_FILTERS)[]))
    .map((k) => `<filter id="${prefix}${k}" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">${BOT_FILTERS[k]}</filter>`).join('');
}

/* ---------------------------------------------------------------- what it wears */

/** Each accessory's own colour, and the one it takes instead on a body it would vanish against. */
const WEAR_COLORS: Readonly<Record<BotAccessory, readonly [string, string]>> = {
  cap: ['#FFD233', '#2F6BFF'], headphones: ['#C9B6FF', '#FFC6E4'], beret: ['#F7E6D2', '#FF5A6E'], bow: ['#FFB3D9', '#D9CCFF'],
  glasses: ['#ffffff', '#ffffff'], daisies: ['#ffffff', '#ffffff'],
};
/** How the body makes room for each: its scale, and how far it moves right and down. */
const WEAR_FIT: Readonly<Record<BotAccessory, readonly [number, number, number]>> = {
  cap: [0.84, 1, 8], headphones: [0.84, 0, 5], beret: [0.87, -1, 6.5], bow: [0.94, -2, 3], daisies: [0.94, 2, 3], glasses: [1, 0, 0],
};
/** Behind glasses the eyes sit a little wider apart and smaller, each in its lens, and the head barely turns. */
const GLASSES = { dx: 13.4, k: 0.78, r: 12.4, stroke: 3.4, reach: { yaw: 5, pitch: 3 } } as const;

function wearColor(kind: BotAccessory, body: string): string {
  const [a, b] = WEAR_COLORS[kind];
  const [h1, s1, l1] = hsl(a);
  const [h2, , l2] = hsl(body);
  const dh = Math.min(Math.abs(h1 - h2), 360 - Math.abs(h1 - h2));
  return (s1 < 0.1 ? Math.abs(l1 - l2) < 0.14 : dh < 38 && Math.abs(l1 - l2) < 0.3) ? b : a;
}

type Place = (x: number, y: number) => Pt;
/** A drawing's own units put on the body: its origin at (ox, oy), `k` times as big, turned `deg` round its origin. */
const place = (ox: number, oy: number, k: number, deg = 0): Place => {
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  return (x, y) => [ox + k * (x * c - y * s), oy + k * (x * s + y * c)];
};
/** An outline (absolute M, L, C, Q and Z, each point as "x y") with every point through `to`. */
const trace = (d: string, to: Place): string => d.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, a: string, b: string) => {
  const [x, y] = to(+a, +b);
  return `${f(x)} ${f(y)}`;
});
const ROUND = 'M1 0C1 0.5523 0.5523 1 0 1C-0.5523 1 -1 0.5523 -1 0C-1 -0.5523 -0.5523 -1 0 -1C0.5523 -1 1 -0.5523 1 0Z';
/** An ellipse at (cx, cy), turned `deg` round (px, py). */
const oval = (cx: number, cy: number, rx: number, ry: number, deg = 0, px = cx, py = cy): string => {
  const turn = place(px, py, 1, deg);
  return trace(ROUND, (x, y) => turn(cx + x * rx - px, cy + y * ry - py));
};
/** A box with round corners, its middle at (cx, cy), turned `deg` round (px, py). */
const block = (cx: number, cy: number, w: number, h: number, r: number, deg = 0, px = cx, py = cy): string => {
  const a = w / 2 - r;
  const b = h / 2 - r;
  const k = r * 0.5523;
  const n = (v: number) => f(v);
  const d = `M${n(-a)} ${n(-b - r)}L${n(a)} ${n(-b - r)}C${n(a + k)} ${n(-b - r)} ${n(a + r)} ${n(-b - k)} ${n(a + r)} ${n(-b)}L${n(a + r)} ${n(b)}C${n(a + r)} ${n(b + k)} ${n(a + k)} ${n(b + r)} ${n(a)} ${n(b + r)}`
    + `L${n(-a)} ${n(b + r)}C${n(-a - k)} ${n(b + r)} ${n(-a - r)} ${n(b + k)} ${n(-a - r)} ${n(b)}L${n(-a - r)} ${n(-b)}C${n(-a - r)} ${n(-b - k)} ${n(-a - k)} ${n(-b - r)} ${n(-a)} ${n(-b - r)}Z`;
  const turn = place(px, py, 1, deg);
  return trace(d, (x, y) => turn(cx + x - px, cy + y - py));
};

/**
 * What a body wears, drawn from where its head is: its top, how wide it is there, where its edge is. The head is the
 * body without its moving parts where it has some (a cap sits on a cat's head, not between its ears).
 */
function wearOn(kind: BotAccessory, g: Geometry, color: string): BotWear {
  const { face } = g;
  const head = g.parts?.hull || g.body;
  const box = (head === g.body ? null : characterBox(head)) ?? g.box;
  const s = face.s;
  const t = botTones(wearColor(kind, color));
  const span = (y: number): [number, number] => bodySpan(head, y, face.x) ?? [box.x0, box.x1];
  const top = box.y0;
  const pt = (x: number, y: number) => `${f(x)} ${f(y)}`;
  if (kind === 'glasses') {
    const r = GLASSES.r * s;
    const dx = GLASSES.dx * s;
    const [l, rr] = span(face.y);
    // on a light body white rims would vanish: a deep tone of the body instead
    const ink = luminance(color) > 0.6 ? mixHex(botTones(color).shade, '#000000', 0.3) : '#ffffff';
    return {
      kind, back: [], overEyes: true,
      front: [
        { d: oval(face.x - dx, face.y, r, r) + oval(face.x + dx, face.y, r, r), fill: '#ffffff', fillOpacity: 0.16, stroke: ink, width: GLASSES.stroke * s },
        { d: `M${pt(face.x - dx - r, face.y - 1)}L${pt(Math.max(l + 1.5, face.x - dx - r - 9 * s), face.y - 2.5)}M${pt(face.x + dx + r, face.y - 1)}L${pt(Math.min(rr - 1.5, face.x + dx + r + 9 * s), face.y - 2.5)}`, stroke: ink, width: GLASSES.stroke * s },
      ],
    };
  }
  if (kind === 'cap') {
    const y = top + 13 * s;
    const [l, r] = span(y);
    const k = Math.min(27 * s, (r - l) / 2 + 3) / 24;
    const to = place((l + r) / 2, y, k, -11);
    return {
      kind, back: [], overEyes: false,
      front: [
        { d: trace('M2 -3C20 -9 44 -7 50 1C52 6 44 9 34 8C22 7 10 5 2 4Z', to), fill: [t.base, t.deep] },
        { d: trace('M-25 3C-27 -16 -14 -29 1 -29C16 -29 27 -17 26 2C10 6 -10 7 -25 3Z', to), fill: [t.top, t.base] },
        { d: trace(ROUND, (x, yy) => to(0.5 + x * 3.6, -29.5 + yy * 3.6)), fill: t.top },
      ],
    };
  }
  if (kind === 'beret') {
    const y = top + 9 * s;
    const [l, r] = span(y + 3 * s);
    const k = Math.min(30 * s, (r - l) / 2 + 9) / 28;
    const to = place((l + r) / 2 + 3 * s, y, k, 13);
    return {
      kind, back: [], overEyes: false,
      front: [
        { d: trace('M1 -12.5Q0 -18 3.6 -19.4', to), stroke: t.base, width: 3.4 * k },
        { d: trace('M-29 2C-31 -7 -16 -14 1 -14C19 -14 31 -8 30 1C29 9 14 10 0 10C-14 10 -27 9 -29 2Z', to), fill: [t.top, t.deep] },
      ],
    };
  }
  if (kind === 'headphones') {
    const [l, r] = span(face.y - 2 * s);
    const cup = (x: number, side: number) => block(x, face.y - 2 * s, 12.5 * s, 27 * s, 6.25 * s, side * -7, x, face.y);
    return {
      kind, overEyes: false,
      back: [{ d: `M${pt(l - 1, face.y - 4 * s)}C${pt(l - 3, top - 26 * s)} ${pt(r + 3, top - 26 * s)} ${pt(r + 1, face.y - 4 * s)}`, stroke: t.base, width: 5 * s }],
      front: [{ d: cup(l - 0.5, -1), fill: [t.top, t.deep] }, { d: cup(r + 0.5, 1), fill: [t.top, t.deep] }],
    };
  }
  if (kind === 'bow') {
    const [x, y] = bodyEdge(head, face.x, face.y, -50);
    const k = 1.12 * s;
    const to = place(x - 6 * s, y + 7 * s, k, 16);
    return {
      kind, back: [], overEyes: false,
      front: [
        { d: trace('M-2 2L-10 17Q-6 15 -3 18L2 3ZM2 2L10 17Q6 15 3 18L-2 3Z', to), fill: [t.base, t.deep] },
        { d: trace('M0 0C-5 -9 -17 -14 -21 -8C-24 -3 -22 7 -17 9C-11 11 -4 5 0 0ZM0 0C5 -9 17 -14 21 -8C24 -3 22 7 17 9C11 11 4 5 0 0Z', to), fill: [t.top, t.base] },
        { d: trace(block(0, 0, 8, 9.2, 3.4), to), fill: t.base },
      ],
    };
  }
  // daisies: two, a big and a small, on the upper left edge
  const daisy = (x: number, y: number, r: number, turn: number): BotWearLayer[] => [
    { d: Array.from({ length: 9 }, (_, i) => oval(x, y - r * 0.66, r * 0.27, r * 0.44, turn + i * 40, x, y)).join(''), fill: '#ffffff' },
    { d: oval(x, y, r * 0.34, r * 0.34), fill: ['#FFE066', '#FFB300'] },
  ];
  const [x1, y1] = bodyEdge(head, face.x, face.y, -128);
  const [x2, y2] = bodyEdge(head, face.x, face.y, -98);
  return { kind, back: [], overEyes: false, front: [...daisy(x1 + 3 * s, y1 + 4 * s, 12.5 * s, 8), ...daisy(x2 + 5 * s, y2 + 3 * s, 9.5 * s, 25)] };
}

/* ---------------------------------------------------------------- the look */

interface Geometry {
  body: string;
  face: { x: number; y: number; s: number };
  box: { x0: number; y0: number; x1: number; y1: number };
  middle: number;
  parts?: { hull: string; parts: readonly BotPart[] };
}

/** The figure's body, where its face goes and how big, its box, middle and moving parts; a character that won't read: the round bot. */
function figureGeometry(figure: BotFigure): Geometry {
  if (figure && typeof figure === 'object') {
    const box = characterBox(figure.body);
    if (box) return { body: figure.body, face: { x: figure.face.x ?? 50, y: figure.face.y, s: figure.face.s }, box, middle: 50 };
    figure = 'circle';
  }
  const sh = BOT_SHAPES[figure] ?? BOT_SHAPES.circle;
  return { body: sh.d, face: sh.face, box: sh.box, middle: sh.middle, ...(sh.parts ? { parts: sh.parts } : {}) };
}

/** A figure's geometry wearing `kind`: the body made room (WEAR_FIT), everything of it moved with it. */
function fitted(g: Geometry, kind: BotAccessory): Geometry {
  const [k, dx, dy] = WEAR_FIT[kind];
  if (k === 1 && !dx && !dy) return g;
  const tx = 50 + dx - 50 * k;
  const ty = 50 + dy - 50 * k;
  const move = (d: string) => movePath(d, k, tx, ty);
  return {
    body: move(g.body),
    face: { x: g.face.x * k + tx, y: g.face.y * k + ty, s: g.face.s * k },
    box: { x0: g.box.x0 * k + tx, y0: g.box.y0 * k + ty, x1: g.box.x1 * k + tx, y1: g.box.y1 * k + ty },
    // with something on its head the two together fill the box, so it sits as drawn
    middle: 50,
    ...(g.parts ? { parts: { hull: move(g.parts.hull), parts: g.parts.parts.map((p) => ({ name: p.name, d: move(p.d), x: f(p.x * k + tx), y: f(p.y * k + ty) })) } } : {}),
  };
}
const fittedCache = new Map<string, Geometry>();

/** White eyes on a body this light or lighter get a ring (BotAvatarLook.ring), stronger the lighter the body. */
const RING = { from: 0.36, width: 3, least: 0.4, rise: 1.2, most: 0.9 } as const;

export function botAvatarLook(figure: BotFigure, color: string, accessory?: BotAccessory | null): BotAvatarLook {
  let g = figureGeometry(figure);
  const kind = accessory && WEAR_FIT[accessory] ? accessory : undefined;
  if (kind) {
    const key = kind + '|' + g.body;
    let hit = fittedCache.get(key);
    if (!hit) {
      hit = fitted(g, kind);
      if (fittedCache.size > 60) fittedCache.delete(fittedCache.keys().next().value!);
      fittedCache.set(key, hit);
    }
    g = hit;
  }
  const { body, face, box } = g;
  const glasses = kind === 'glasses';
  const s = face.s;
  const k = glasses ? GLASSES.k : 1;
  const vw = BOT_FACE.visor.w * s;
  const vh = BOT_FACE.visor.h * s;
  const ew = BOT_FACE.eye.w * s * k;
  const eh = BOT_FACE.eye.h * s * k;
  const dx = (glasses ? GLASSES.dx : BOT_FACE.eye.dx) * s;
  const eye = (side: number): RoundRect => ({ x: face.x + side * dx - ew / 2, y: face.y - eh / 2, w: ew, h: eh, r: ew / 2 });
  const tones = botTones(color);
  const lum = luminance(tones.base);
  const bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  return {
    body,
    box,
    base: box.y1,
    middle: g.middle,
    fill: [tones.top, tones.base, tones.deep],
    ...(lum > LIGHT ? { outline: { color: mixHex(tones.shade, '#000000', 0.1), width: 2.4, opacity: 0.8 } } : {}),
    gloss: { cx: face.x - 4 * s, cy: box.y0 + 0.2 * bh, rx: 0.38 * bw, ry: 0.24 * bh, opacity: BOT_SKIN.gloss },
    visor: { x: face.x - vw / 2, y: face.y - vh / 2, w: vw, h: vh, r: vh / 2 },
    eyes: [eye(-1), eye(1)],
    eye: '#ffffff',
    ...(lum > RING.from ? { ring: { color: tones.shade, width: RING.width * s, opacity: f(Math.min(RING.most, RING.least + (lum - RING.from) * RING.rise)) } } : {}),
    ...(glasses ? { reach: GLASSES.reach } : {}),
    ...(g.parts ? { parts: g.parts } : {}),
    ...(kind ? { wear: wearOn(kind, g, tones.base) } : {}),
  };
}

/**
 * The agent cursor's arrow (filled with the body gradient) and click ripple: a white edge and a ripple in the bot's
 * colour, but a very light bot gets a dark edge and a darker ripple, or the one exact mark of where it clicks
 * vanishes on a white window.
 */
export function botPointerInk(color: string): { edge: string; ripple: string } {
  return luminance(color) > LIGHT
    ? { edge: mixHex(color, '#000000', 0.62), ripple: mixHex(color, '#000000', 0.5) }
    : { edge: '#ffffff', ripple: color };
}

/**
 * Your own message's bubble: a darkened, softened shade of the bot's colour (a text-message chat with that bot), so
 * white text reads on it: first a fifth of the way to a dark grey, then darker still, step by step, until white reads
 * at least 3.4:1 (a yellow or very light bot ends up an olive or a deep tone of itself). `ink` (always white) is also
 * what links and code take.
 */
export function sentBubble(color: string): { fill: string; ink: string } {
  let fill = mixHex(rgb(color) ? color : '#8e8e93', '#262626', 0.2);
  for (let i = 0; i < 12 && 1.05 / (luminance(fill) + 0.05) < 3.4; i++) fill = mixHex(fill, '#000000', 0.08);
  return { fill, ink: '#ffffff' };
}


/* ---------------------------------------------------------------- the drawing, as SVG markup */

const attr = (v: string) => v.replace(/[&"<>']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What a body's paint refers to, for an SVG's <defs>: its tones down its box, the light on it, and the cut to its outline (`id`). */
export function botSkinDefs(look: BotAvatarLook, id: string): string {
  return `<linearGradient id="${id}-g" gradientUnits="userSpaceOnUse" x1="0" y1="${f(look.box.y0)}" x2="0" y2="${f(look.box.y1)}">`
    + `<stop offset="0" stop-color="${attr(look.fill[0])}"/><stop offset="${BOT_SKIN.mid}" stop-color="${attr(look.fill[1])}"/><stop offset="1" stop-color="${attr(look.fill[2])}"/></linearGradient>`
    + `<radialGradient id="${id}-l"><stop offset="0" stop-color="#fff" stop-opacity="${look.gloss.opacity}"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>`
    + `<clipPath id="${id}"><path d="${attr(look.body)}"/></clipPath>`;
}

/**
 * A body's paint in a finish: the outline `d` (the whole body unless given: a hull, a part) in the body's tones, the
 * light on it and its glowing inner edge, both cut to `clip` (a clipPath of `d`; the body's own unless given). The soft
 * and fuzz finishes take their filters from the page (botFilterDefs with the same `filters` prefix).
 */
export function botSkinSvg(look: BotAvatarLook, id: string, finish: BotFinish, o: { d?: string; clip?: string; filters?: string } = {}): string {
  const d = attr(o.d ?? look.body);
  const clip = `url(#${o.clip ?? id})`;
  const g = look.gloss;
  const edge = look.outline;
  const fill = (edge ? `<path d="${d}" fill="none" stroke="${attr(edge.color)}" stroke-width="${edge.width}" stroke-opacity="${edge.opacity}"/>` : '') + `<path d="${d}" fill="url(#${id}-g)"/>`;
  const light = `<ellipse cx="${f(g.cx)}" cy="${f(g.cy)}" rx="${f(g.rx)}" ry="${f(g.ry)}" fill="url(#${id}-l)"`;
  if (finish !== 'plain') return `<g filter="url(#${o.filters ?? 'ab-bot-'}${finish})">${fill}${light} clip-path="${clip}"/></g>`;
  return fill + `<g clip-path="${clip}">`
    + BOT_SKIN.rim.map(([w, op]) => `<path d="${d}" fill="none" stroke="#fff" stroke-width="${w}" stroke-opacity="${op}"/>`).join('')
    + light + '/></g>';
}

/** Pieces of what a bot wears (BotWear.back or .front) as markup; `id` names their gradients. */
export function botWearSvg(layers: readonly BotWearLayer[], id: string, finish: BotFinish, filters = 'ab-bot-'): string {
  if (!layers.length) return '';
  const all = layers.map((l, i) => {
    const two = typeof l.fill === 'object';
    return (two ? `<linearGradient id="${id}${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${attr(l.fill![0]!)}"/><stop offset="1" stop-color="${attr(l.fill![1]!)}"/></linearGradient>` : '')
      + `<path d="${l.d}" fill="${two ? `url(#${id}${i})` : l.fill ? attr(l.fill as string) : 'none'}"`
      + (l.fillOpacity === undefined ? '' : ` fill-opacity="${l.fillOpacity}"`)
      + (l.stroke ? ` stroke="${attr(l.stroke)}" stroke-width="${f(l.width ?? 1)}" stroke-linecap="round" stroke-linejoin="round"` : '') + '/>';
  }).join('');
  return `<g class="ab-bot-wear"${finish === 'plain' ? '' : ` filter="url(#${filters}wear)"`}>${all}</g>`;
}

/** The ring round a light body's eyes, as attributes for each eye's path (the ring is painted under its fill). */
export function botRingAttrs(look: BotAvatarLook): string {
  const r = look.ring;
  return r ? ` stroke="${attr(r.color)}" stroke-width="${f(r.width)}" stroke-opacity="${r.opacity}" paint-order="stroke"` : '';
}

/** A whole figure at rest, facing you, as markup (its <defs> included): what it wears behind, its body, its eyes, what it wears in front. */
export function botFigureSvg(look: BotAvatarLook, id: string, finish: BotFinish, filters = 'ab-bot-'): string {
  const ring = botRingAttrs(look);
  const eyes = look.eyes.map((e) => `<rect x="${f(e.x)}" y="${f(e.y)}" width="${f(e.w)}" height="${f(e.h)}" rx="${f(e.r)}" fill="${look.eye}"${ring}/>`).join('');
  const front = look.wear ? botWearSvg(look.wear.front, `${id}-f`, finish, filters) : '';
  return `<defs>${botSkinDefs(look, id)}</defs>`
    + (look.wear ? botWearSvg(look.wear.back, `${id}-k`, finish, filters) : '')
    + botSkinSvg(look, id, finish, { filters })
    + (look.wear?.overEyes ? eyes + front : front + eyes);
}

/**
 * The avatar at rest as a standalone SVG (`size`px square): the bot centred on a soft tint of its colour with room
 * all round, so a round crop (Telegram's profile photo) never cuts into it; `bare`: on nothing, filling its box. No
 * motion, no ids that could clash. A chief wears its badge (chiefBadge.ts), ringed in the tint behind it.
 */
export function botAvatarSvg(figure: BotFigure, color: string, size = 640, o: { chief?: boolean; accessory?: BotAccessory | null; bare?: boolean } = {}): string {
  const look = botAvatarLook(figure, color, o.accessory);
  const scale = o.bare ? 0.96 : 0.7;
  const finish = botFinish(size * scale);
  const bg: readonly [string, string] = [mixHex(color, '#ffffff', 0.86), mixHex(color, '#ffffff', 0.7)];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">`
    + '<defs>'
    + (o.bare ? '' : `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg[0]}"/><stop offset="1" stop-color="${bg[1]}"/></linearGradient>`)
    + (finish === 'plain' ? '' : botFilterDefs('', look.wear ? [finish, 'wear'] : [finish]))
    + '</defs>'
    + (o.bare ? '' : '<rect width="100" height="100" fill="url(#bg)"/>')
    + `<g transform="translate(${f(50 - 50 * scale)} ${f(50 - 50 * scale)}) scale(${scale})">`
    + botFigureSvg(look, 'body', finish, '')
    + (o.chief ? chiefBadgeSvg(mixHex(bg[0], bg[1], (15 + 0.7 * CHIEF_BADGE.cy) / 100)) : '')
    + '</g></svg>';
}

/**
 * A picture character as a standalone SVG (`size`px square), for a chief's Telegram profile photo: the photo (a JPEG
 * data: URL) filling the square, the chief's badge where a round crop keeps it whole. Other bots' pictures go as they are.
 */
export function botPhotoSvg(image: string, size = 640): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">`
    + `<image href="${image.replace(/[&"<>]/g, '')}" x="0" y="0" width="100" height="100" preserveAspectRatio="xMidYMid slice"/>`
    + `<g transform="translate(15 15) scale(0.7)">${chiefBadgeSvg('#ffffff')}</g></svg>`;
}
