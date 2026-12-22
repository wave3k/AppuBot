// The bots' bodies, drawn here and written to src/botShapes.ts:  node scripts/bot-shapes.mjs
//
// Each body is a signed distance field (soft unions of circles, round cones and rounded polygons, so every join is
// plump), traced with marching squares into one smooth closed path and fitted into the avatar's 100×100 box. A body
// with moving parts (botMotion.ts BOT_PART_LOOPS) is also traced without them (its hull) and each part on its own.
// To change a shape, change its design below, run this and commit both files.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const len = (x, y) => Math.hypot(x, y);
/** the smooth minimum: two fields joined with a fillet about k wide */
const smin = (a, b, k) => { if (k <= 0) return Math.min(a, b); const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const circle = (cx, cy, r) => (x, y) => len(x - cx, y - cy) - r;
const ellipse = (cx, cy, rx, ry) => (x, y) => (len((x - cx) / rx, (y - cy) / ry) - 1) * Math.min(rx, ry);
/** a round cone: from (ax, ay) with radius ra to (bx, by) with radius rb */
const cone = (ax, ay, ra, bx, by, rb) => (x, y) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return len(x - (ax + dx * t), y - (ay + dy * t)) - (ra + (rb - ra) * t);
};
/** a polygon grown by r all round (so its corners are r round) */
const poly = (pts, r) => (x, y) => {
  let d = Infinity, s = 1;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    const ex = xj - xi, ey = yj - yi, wx = x - xi, wy = y - yi;
    const t = Math.max(0, Math.min(1, (wx * ex + wy * ey) / (ex * ex + ey * ey)));
    d = Math.min(d, (wx - ex * t) ** 2 + (wy - ey * t) ** 2);
    const c1 = y >= yi, c2 = y < yj, c3 = ex * wy > ey * wx;
    if ((c1 && c2 && c3) || (!c1 && !c2 && !c3)) s = -s;
  }
  return s * Math.sqrt(d) - r;
};
/** an ellipse turned deg clockwise */
const oval = (cx, cy, rx, ry, deg) => { const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t); return (x, y) => ellipse(0, 0, rx, ry)((x - cx) * c + (y - cy) * s, (y - cy) * c - (x - cx) * s); };
const union = (k, ...fs) => (x, y) => fs.reduce((d, f) => smin(d, f(x, y), k), Infinity);
/** f without the part where g is negative */
const cut = (f, g, k = 0) => (x, y) => -smin(-f(x, y), g(x, y), k);
const ring = (n, cx, cy, d, r, a0 = -90) => Array.from({ length: n }, (_, i) => { const t = ((a0 + (360 / n) * i) * Math.PI) / 180; return circle(cx + d * Math.cos(t), cy + d * Math.sin(t), r); });

const catHead = ellipse(50, 60, 38, 32);
const catEar = (k) => cone(50 - k * 20, 44, 14, 50 - k * 29, 21, 5);
const robotBox = union(2, poly([[30, 46], [70, 46], [70, 76], [30, 76]], 14), circle(13, 61, 5.5), circle(87, 61, 5.5));
const robotAntenna = union(1.5, cone(50, 36, 2.8, 50, 19, 2.8), circle(50, 14, 6.5));
const starBody = union(8, circle(50, 54, 24), ...Array.from({ length: 5 }, (_, i) => { const t = ((-90 + 72 * i) * Math.PI) / 180; return cone(50, 54, 20, 50 + 35 * Math.cos(t), 54 + 35 * Math.sin(t), 10.5); }));
const flowerBody = union(4, circle(50, 50, 24), ...ring(6, 50, 50, 27, 16, -90));
const bunnyHead = ellipse(50, 66, 35, 28);
const bunnyEar = (k) => cone(50 - k * 13, 46, 9.5, 50 - k * 17, 14, 8.5);
const sproutBody = circle(50, 64, 30);
const sproutLeaves = union(3, cone(50, 37, 3.6, 50, 27, 3.2), oval(36, 20, 15, 8.5, 28), oval(64, 20, 15, 8.5, -28));
const crownBody = union(3, poly([[21, 30], [35, 50], [50, 24], [65, 50], [79, 30], [77, 80], [23, 80]], 7), circle(19, 24, 7), circle(50, 17, 7.5), circle(81, 24, 7));
const crownBand = cut(crownBody, (x, y) => y - 47, 3);
const crownTips = cut(crownBody, (x, y) => 56 - y, 2);

/**
 * Every shape as designed, in roughly the 100 box (each is fitted afterwards). face: where the eyes sit and how big
 * they are there. parts: the pieces that move on their own, each with the point it turns round; hull: the body without
 * them (absent: the whole body is the one part).
 */
const DESIGNS = {
  // a round ball, a little heavier at the bottom
  circle: { f: union(14, circle(50, 46, 34), circle(40, 58, 30), circle(60, 58, 30)), face: { x: 50, y: 50, s: 1 } },
  // a pebble: a ball that leans
  squircle: { f: union(12, circle(44, 46, 29), circle(61, 55, 27), circle(42, 62, 25)), face: { x: 51, y: 53, s: 0.98 } },
  // a marshmallow: a soft block, wider at the foot
  square: { f: poly([[30, 30], [70, 30], [75, 74], [25, 74]], 20), face: { x: 50, y: 52, s: 0.96 } },
  // a bean
  pill: { f: union(10, circle(33, 51, 24), circle(67, 51, 24), circle(50, 47, 22)), face: { x: 50, y: 50, s: 0.92 } },
  // a gumdrop
  triangle: { f: union(6, poly([[50, 22], [80, 76], [20, 76]], 15), circle(50, 62, 22)), face: { x: 50, y: 64, s: 0.84 } },
  // a clover of four leaves
  hex: { f: union(6, circle(50, 50, 20), ...ring(4, 50, 50, 23, 21, -90)), face: { x: 50, y: 51, s: 0.94 } },
  cloud: { f: union(3, cone(27, 68, 16.5, 76, 68, 16.5), circle(32, 54, 15), circle(54, 41, 22), circle(78, 58, 12.5)), face: { x: 52, y: 62, s: 0.88 } },
  // a drop whose tip curls over
  drop: { f: union(0, union(10, circle(50, 64, 30), cone(50, 60, 24, 53, 34, 11)), union(2.5, cone(53, 34, 11, 58, 21, 7.5), cone(58, 21, 7.5, 52, 11.5, 6), cone(52, 11.5, 6, 42, 12.5, 5.2), cone(42, 12.5, 5.2, 38.5, 20, 4.6))), face: { x: 50, y: 64, s: 0.9 } },
  egg: { f: cone(50, 62, 32, 50, 34, 21), face: { x: 50, y: 57, s: 0.92 } },
  ghost: { f: union(4, cut(cone(50, 42, 33, 50, 100, 33), (x, y) => 77 - y, 3), circle(28, 78, 11), circle(50, 80, 11), circle(72, 78, 11)), face: { x: 50, y: 47, s: 0.96 } },
  flower: { f: flowerBody, face: { x: 50, y: 50, s: 0.88 }, parts: [{ name: 'petals', f: flowerBody, x: 50, y: 50 }] },
  shield: { f: union(8, poly([[30, 28], [70, 28], [70, 50], [50, 76], [30, 50]], 15), circle(50, 44, 26)), face: { x: 50, y: 44, s: 0.9 } },
  // a scalloped puff
  octagon: { f: union(2, circle(50, 50, 33), ...ring(10, 50, 50, 33, 12, -90)), face: { x: 50, y: 51, s: 0.98 } },
  heart: { f: union(7, circle(32, 40, 22), circle(68, 40, 22), cone(34, 44, 20, 50, 84, 6), cone(66, 44, 20, 50, 84, 6)), face: { x: 50, y: 49, s: 0.88 } },
  diamond: { f: union(10, poly([[50, 22], [78, 50], [50, 78], [22, 50]], 13), circle(50, 50, 24)), face: { x: 50, y: 50, s: 0.86 } },
  bell: { f: union(6, cone(50, 36, 21, 50, 60, 28), cone(24, 76, 9, 76, 76, 9), circle(50, 11, 6)), face: { x: 50, y: 52, s: 0.86 } },
  mushroom: { f: union(5, cut(ellipse(50, 48, 42, 32), (x, y) => 60 - y, 5), cone(50, 58, 15, 50, 82, 16)), face: { x: 50, y: 44, s: 0.94 } },
  bear: { f: union(5, ellipse(50, 58, 37, 33), circle(24, 30, 13.5), circle(76, 30, 13.5)), face: { x: 50, y: 60, s: 0.94 } },
  cat: { f: union(5, catHead, catEar(1), catEar(-1)), face: { x: 50, y: 62, s: 0.94 }, hull: catHead, parts: [{ name: 'ear-l', f: catEar(1), x: 31, y: 40 }, { name: 'ear-r', f: catEar(-1), x: 69, y: 40 }] },
  star: { f: starBody, face: { x: 50, y: 56, s: 0.8 }, parts: [{ name: 'points', f: starBody, x: 50, y: 54 }] },
  robot: { f: union(2, robotBox, robotAntenna), face: { x: 50, y: 61, s: 0.9 }, hull: robotBox, parts: [{ name: 'antenna', f: robotAntenna, x: 50, y: 36 }] },
  bunny: { f: union(5, bunnyHead, bunnyEar(1), bunnyEar(-1)), face: { x: 50, y: 68, s: 0.92 }, hull: bunnyHead, parts: [{ name: 'ear-l', f: bunnyEar(1), x: 37, y: 44 }, { name: 'ear-r', f: bunnyEar(-1), x: 63, y: 44 }] },
  sprout: { f: union(3, sproutBody, sproutLeaves), face: { x: 50, y: 64, s: 0.94 }, hull: sproutBody, parts: [{ name: 'leaves', f: sproutLeaves, x: 50, y: 37 }] },
  crown: { f: crownBody, face: { x: 50, y: 64, s: 0.92 }, hull: crownBand, parts: [{ name: 'tips', f: crownTips, x: 50, y: 54 }] },
};

/* tracing: the field on a grid, its zero line by marching squares, the longest loop of it */
const N = 440, LO = -5, HI = 105, STEP = (HI - LO) / N;
function trace(f) {
  const v = new Float32Array((N + 1) * (N + 1));
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) v[j * (N + 1) + i] = f(LO + i * STEP, LO + j * STEP);
  const at = (i, j) => v[j * (N + 1) + i];
  const pt = new Map(), next = new Map();
  const point = (i, j, h) => {
    const k = (j * (N + 1) + i) * 2 + h;
    if (!pt.has(k)) { const a = at(i, j), b = h ? at(i, j + 1) : at(i + 1, j), t = a / (a - b); pt.set(k, h ? [LO + i * STEP, LO + (j + t) * STEP] : [LO + (i + t) * STEP, LO + j * STEP]); }
    return k;
  };
  const link = (a, b) => { (next.get(a) ?? next.set(a, []).get(a)).push(b); (next.get(b) ?? next.set(b, []).get(b)).push(a); };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = (at(i, j) < 0 ? 1 : 0) | (at(i + 1, j) < 0 ? 2 : 0) | (at(i + 1, j + 1) < 0 ? 4 : 0) | (at(i, j + 1) < 0 ? 8 : 0);
    if (c === 0 || c === 15) continue;
    const T = () => point(i, j, 0), R = () => point(i + 1, j, 1), B = () => point(i, j + 1, 0), L = () => point(i, j, 1);
    const segs = { 1: [[L, T]], 2: [[T, R]], 3: [[L, R]], 4: [[R, B]], 5: [[L, T], [R, B]], 6: [[T, B]], 7: [[L, B]], 8: [[B, L]], 9: [[T, B]], 10: [[T, R], [B, L]], 11: [[R, B]], 12: [[L, R]], 13: [[T, R]], 14: [[L, T]] }[c];
    for (const [a, b] of segs) link(a(), b());
  }
  const seen = new Set();
  let best = [];
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let cur = start, prev = -1;
    while (cur !== undefined && !seen.has(cur)) { seen.add(cur); loop.push(pt.get(cur)); const n = next.get(cur).find((k) => k !== prev && !seen.has(k)); prev = cur; cur = n; }
    if (loop.length > best.length) best = loop;
  }
  return best;
}

/** the loop with the points a straight line would do without (Douglas-Peucker, each half on its own) */
function simplify(loop, eps) {
  const keep = (pts) => {
    const out = [pts[0]];
    const dp = (a, b) => {
      let far = -1, fd = eps;
      const [ax, ay] = pts[a], [bx, by] = pts[b], l = len(bx - ax, by - ay) || 1;
      for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - ax) * (by - ay) - (pts[i][1] - ay) * (bx - ax)) / l; if (d > fd) { fd = d; far = i; } }
      if (far < 0) { out.push(pts[b]); return; }
      dp(a, far); dp(far, b);
    };
    dp(0, pts.length - 1);
    return out;
  };
  const half = loop.length >> 1;
  return keep(loop.slice(0, half + 1)).slice(0, -1).concat(keep(loop.slice(half).concat([loop[0]])).slice(0, -1));
}

const r1 = (n) => String(+n.toFixed(1));
/** a closed curve through the points (Catmull-Rom, written as cubics) */
function curve(p) {
  const n = p.length;
  let d = 'M' + r1(p[0][0]) + ' ' + r1(p[0][1]);
  for (let i = 0; i < n; i++) {
    const p0 = p[(i - 1 + n) % n], a = p[i], b = p[(i + 1) % n], p3 = p[(i + 2) % n];
    d += 'C' + r1(a[0] + (b[0] - p0[0]) / 6) + ' ' + r1(a[1] + (b[1] - p0[1]) / 6) + ' ' + r1(b[0] - (p3[0] - a[0]) / 6) + ' ' + r1(b[1] - (p3[1] - a[1]) / 6) + ' ' + r1(b[0]) + ' ' + r1(b[1]);
  }
  return d + 'Z';
}

/** how big a body is drawn: its longer side, in the 100 box (the rest is room for its soft edge) */
const FIT = 86;
const EPS = 0.1;

/** every shape fitted: its path, face, box, middle (its area's centre, down) and parts; sdf(x, y) in the same space */
export function build() {
  const out = {};
  for (const [id, design] of Object.entries(DESIGNS)) {
    const raw = trace(design.f);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of raw) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const s = FIT / Math.max(x1 - x0, y1 - y0), tx = 50 - (s * (x0 + x1)) / 2, ty = 50 - (s * (y0 + y1)) / 2;
    const fit = (loop) => loop.map(([x, y]) => [x * s + tx, y * s + ty]);
    const path = (f) => curve(simplify(fit(trace(f)), EPS));
    const pts = fit(raw);
    let area = 0, my = 0;
    for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length], c = a[0] * b[1] - b[0] * a[1]; area += c; my += (a[1] + b[1]) * c; }
    out[id] = {
      d: curve(simplify(pts, EPS)),
      face: { x: +(design.face.x * s + tx).toFixed(1), y: +(design.face.y * s + ty).toFixed(1), s: +(design.face.s * s).toFixed(2) },
      box: { x0: +(x0 * s + tx).toFixed(1), y0: +(y0 * s + ty).toFixed(1), x1: +(x1 * s + tx).toFixed(1), y1: +(y1 * s + ty).toFixed(1) },
      middle: +(my / (3 * area)).toFixed(1),
      sdf: (x, y) => design.f((x - tx) / s, (y - ty) / s) * s,
      ...(design.parts ? { parts: { hull: design.hull ? path(design.hull) : '', parts: design.parts.map((p) => ({ name: p.name, d: path(p.f), x: +(p.x * s + tx).toFixed(1), y: +(p.y * s + ty).toFixed(1) })) } } : {}),
    };
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const shapes = build();
  const q = (v) => JSON.stringify(v);
  const lines = Object.entries(shapes).map(([id, sh]) => {
    const parts = sh.parts ? ', parts: { hull: ' + q(sh.parts.hull) + ', parts: [' + sh.parts.parts.map((p) => '{ name: ' + q(p.name) + ', d: ' + q(p.d) + ', x: ' + p.x + ', y: ' + p.y + ' }').join(', ') + '] }' : '';
    return '  ' + id + ': { d: ' + q(sh.d) + ', face: { x: ' + sh.face.x + ', y: ' + sh.face.y + ', s: ' + sh.face.s + ' }, box: { x0: ' + sh.box.x0 + ', y0: ' + sh.box.y0 + ', x1: ' + sh.box.x1 + ', y1: ' + sh.box.y1 + ' }, middle: ' + sh.middle + parts + ' },';
  });
  const file = '// Written by scripts/bot-shapes.mjs from the designs there: change those and run it again, never this file.\n'
    + "import type { BotShape } from '@appubot/protocol';\n"
    + "import type { BotPartName } from './botMotion';\n\n"
    + '/** A part of a body that moves on its own (botMotion.ts BOT_PART_LOOPS): its outline and the point it turns round. */\n'
    + 'export interface BotPart { name: BotPartName; d: string; x: number; y: number }\n\n'
    + '/**\n * A body as drawn: its outline (one closed path in the 100×100 box), where its eyes sit and how big they are there\n'
    + ' * (face), its box, its middle (the centre of its area, down the box) and, where some of it moves on its own, the body\n'
    + ' * without those parts (hull, empty when the whole body is the one part) and each part.\n */\n'
    + 'export interface BotShapeData {\n  d: string;\n  face: { x: number; y: number; s: number };\n  box: { x0: number; y0: number; x1: number; y1: number };\n  middle: number;\n  parts?: { hull: string; parts: readonly BotPart[] };\n}\n\n'
    + 'export const BOT_SHAPES: Readonly<Record<BotShape, BotShapeData>> = {\n' + lines.join('\n') + '\n};\n';
  const to = join(dirname(fileURLToPath(import.meta.url)), '../src/botShapes.ts');
  writeFileSync(to, file);
  console.log('wrote', to, file.length, 'bytes');
}
