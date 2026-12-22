/**
 * The bot's face as a solid, and what moves it, for every place an avatar is drawn (the desktop app, its agent cursor,
 * the site and the phone). Pure maths: the apps only draw what it returns.
 *
 * The body is a flat shape that never changes as the head turns. The face (the visor and both eyes) is painted on a
 * sphere under the body's front: its middle is the visor's middle, and it is as round as the body is wide there
 * (BOT_SPHERE), so the face wraps toward the body's own edge. Turning the head by a yaw and nodding it by a pitch moves
 * every point of the face round that sphere, seen straight on (no perspective): a point x across goes to
 * cx + r·sin(asin((x − cx) / r) + yaw), and the same up and down. The visor's ends and each eye's edges are projected
 * one by one, so the visor stays level and a pill, its far end and the eyes near it narrow toward the edge, its near
 * end widens, and the eyes stay inside it. Facing you it is exactly the flat drawing.
 *
 * The motion is springs, never keyframes: every value (the head's turn and nod, where the eyes look, their size, the
 * happy eyes) is pulled toward a target by a damped spring (BOT_SPRINGS), so a change mid-way never jumps. The eyes lead
 * and the head follows BOT_LEAD ms later. Each mood's target is its pose (BOT_POSES) plus its beats (BOT_BEATS: the
 * working loop, the pondering), a resting glance (BOT_GLANCE_BEATS) or the pointer (botGaze). Blinks are a fixed
 * curve (BOT_BLINK_CURVE), at random intervals while it works (BOT_BLINK_EVERY) and as resting moments.
 */
import type { BotAvatarLook, RoundRect } from './botAvatar';
import { bodyReach } from './characters';
import { BOT_ACTS, BOT_GAZE, BOT_POSES, botGaze, type BotAct, type BotActBeat, type BotMood, type BotWork } from './botMotion';

/**
 * The face's sphere: as round as the body is wide where the visor sits, less BOT_SPHERE.margin, so the visor's far end
 * goes toward the body's edge and narrows there but never past it; never so small that the visor's ends sit more than
 * BOT_SPHERE.wrap degrees round it (a narrow body). The head turns at most BOT_REACH degrees, and less on a sphere the
 * visor already wraps far round, so its far end never goes round the back.
 */
export const BOT_SPHERE = { margin: 3, wrap: 64, edge: 84 } as const;
export const BOT_REACH = { yaw: 28, pitch: 12 } as const;

/** A figure's face on its sphere: the visor and eyes as drawn facing you, the sphere's middle and radius, how far it turns. */
export interface BotFaceGeo {
  cx: number;
  cy: number;
  r: number;
  yaw: number;
  /** how far it nods, degrees */
  pitch: number;
  visor: RoundRect;
  eyes: readonly [RoundRect, RoundRect];
}

export function botFaceGeo(look: BotAvatarLook): BotFaceGeo {
  const v = look.visor;
  const cx = v.x + v.w / 2;
  const cy = v.y + v.h / 2;
  const reach = bodyReach(look.body, cx, cy - v.h * 0.3, cy + v.h * 0.3) - BOT_SPHERE.margin;
  const r = Math.max(reach, v.w / 2 / Math.sin(rad(BOT_SPHERE.wrap)));
  const ends = (Math.asin(Math.min(1, v.w / 2 / r)) * 180) / Math.PI;
  return { cx, cy, r, yaw: Math.min(look.reach?.yaw ?? BOT_REACH.yaw, BOT_SPHERE.edge - ends), pitch: look.reach?.pitch ?? BOT_REACH.pitch, visor: v, eyes: look.eyes };
}

/** What the face is doing: degrees, viewBox units, scales, and 0..1 for the blink (closed) and the happy eyes. */
export interface BotFacePose {
  yaw: number;
  pitch: number;
  gx: number;
  gy: number;
  sx: number;
  sy: number;
  blink: number;
  happy: number;
}

export const BOT_FACE_REST: BotFacePose = { yaw: 0, pitch: 0, gx: 0, gy: 0, sx: 1, sy: 1, blink: 0, happy: 0 };

/** A mood's pose held still (an avatar that doesn't move); `happy` the app icon's happy eyes whatever the mood. */
export function botPose(mood: BotMood, happy = false): BotFacePose {
  const p = BOT_POSES[mood];
  return { yaw: p.turn, pitch: p.pitch, gx: p.gaze[0], gy: p.gaze[1], sx: p.eye[0], sy: p.eye[1], blink: 0, happy: happy || p.face === 'happy' ? 1 : 0 };
}

/** A box on screen with its own corner radius on each side (a pill narrowed more at one end than the other). */
export interface BotFaceBox { x0: number; x1: number; y0: number; y1: number; rl: number; rr: number; ry: number }

/** The face as drawn: the visor, each eye (its opacity: the open eye gives way to the happy one) and each happy eye's arc. */
export interface BotFaceView {
  visor: BotFaceBox;
  eyes: readonly [BotFaceBox, BotFaceBox];
  open: number;
  smiles: readonly [BotSmile, BotSmile];
}
export interface BotSmile { x0: number; x1: number; y: number; rx: number; ry: number; w: number; o: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const rad = (d: number) => (d * Math.PI) / 180;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Where a point of the face at x (across) or y (down) goes with the head turned `a` radians, round a sphere `r` at `c`. */
function round(c: number, r: number, v: number, a: number): number {
  return c + r * Math.sin(Math.asin(clamp((v - c) / r, -1, 1)) + a);
}

/** The happy eye's arc in an eye's place: the upper half of a circle a third of its height round, stroked. */
export const BOT_SMILE = { r: 0.33, drop: 0.42, stroke: 0.23 } as const;

/** The face of a figure (botFaceGeo) in a pose: every edge projected round the sphere. */
export function botFace(g: BotFaceGeo, p: BotFacePose): BotFaceView {
  const yaw = rad(clamp(p.yaw, -g.yaw, g.yaw));
  const nod = -rad(clamp(p.pitch, -g.pitch, g.pitch));
  const X = (x: number) => round(g.cx, g.r, x, yaw);
  const Y = (y: number) => round(g.cy, g.r, y, nod);
  const v = g.visor;
  const vy0 = Y(v.y);
  const vy1 = Y(v.y + v.h);
  const visor: BotFaceBox = {
    x0: X(v.x), x1: X(v.x + v.w), y0: vy0, y1: vy1,
    rl: X(v.x + v.r) - X(v.x), rr: X(v.x + v.w) - X(v.x + v.w - v.r), ry: (vy1 - vy0) / 2,
  };
  const gx = clamp(p.gx, -BOT_GAZE.x, BOT_GAZE.x);
  const gy = clamp(p.gy, -BOT_GAZE.up, BOT_GAZE.down);
  const open = clamp(1 - p.happy, 0, 1);
  const lid = 1 - 0.92 * clamp(p.blink, 0, 1);
  const eye = (e: RoundRect): BotFaceBox => {
    const mx = e.x + e.w / 2 + gx;
    const my = e.y + e.h / 2 + gy;
    const hw = (e.w / 2) * p.sx;
    const hh = (e.h / 2) * p.sy * lid * (0.2 + 0.8 * open);
    const x0 = X(mx - hw);
    const x1 = X(mx + hw);
    const y0 = Y(my - hh);
    const y1 = Y(my + hh);
    const cr = Math.min(e.r * p.sx, hw);
    const ry = Math.min((Y(my - hh + cr) - y0), (y1 - y0) / 2);
    return { x0, x1, y0, y1, rl: Math.min(X(mx - hw + cr) - x0, (x1 - x0) / 2), rr: Math.min(x1 - X(mx + hw - cr), (x1 - x0) / 2), ry: Math.max(0, ry) };
  };
  const smile = (e: RoundRect): BotSmile => {
    const r = e.h * BOT_SMILE.r * (0.6 + 0.4 * p.happy);
    const mx = e.x + e.w / 2 + gx;
    const my = e.y + e.h / 2 + r * BOT_SMILE.drop + gy;
    const x0 = X(mx - r);
    const x1 = X(mx + r);
    const y = Y(my);
    return { x0, x1, y, rx: (x1 - x0) / 2, ry: y - Y(my - r), w: e.h * BOT_SMILE.stroke * ((x1 - x0) / (2 * r)), o: clamp(p.happy * 1.6 - 0.6, 0, 1) };
  };
  return { visor, eyes: [eye(g.eyes[0]), eye(g.eyes[1])], open, smiles: [smile(g.eyes[0]), smile(g.eyes[1])] };
}

const f = (n: number) => String(+n.toFixed(2));

/** A box as an SVG path: straight top and bottom, each side's corners rx wide (its own) and ry tall. */
export function botBoxPath(b: BotFaceBox): string {
  const rl = Math.max(0, b.rl);
  const rr = Math.max(0, b.rr);
  const ry = Math.max(0, Math.min(b.ry, (b.y1 - b.y0) / 2));
  return 'M' + f(b.x0 + rl) + ' ' + f(b.y0) + 'H' + f(b.x1 - rr)
    + 'A' + f(rr) + ' ' + f(ry) + ' 0 0 1 ' + f(b.x1) + ' ' + f(b.y0 + ry) + 'V' + f(b.y1 - ry)
    + 'A' + f(rr) + ' ' + f(ry) + ' 0 0 1 ' + f(b.x1 - rr) + ' ' + f(b.y1) + 'H' + f(b.x0 + rl)
    + 'A' + f(rl) + ' ' + f(ry) + ' 0 0 1 ' + f(b.x0) + ' ' + f(b.y1 - ry) + 'V' + f(b.y0 + ry)
    + 'A' + f(rl) + ' ' + f(ry) + ' 0 0 1 ' + f(b.x0 + rl) + ' ' + f(b.y0) + 'Z';
}

/** A happy eye's arc as an SVG path (stroke it s.w wide, round caps). */
export function botSmilePath(s: BotSmile): string {
  return 'M' + f(s.x0) + ' ' + f(s.y) + 'A' + f(s.rx) + ' ' + f(s.ry) + ' 0 0 1 ' + f(s.x1) + ' ' + f(s.y);
}

/* ---------------------------------------------------------------- motion */

/**
 * The springs, each [frequency Hz, damping ratio]: the head slow and calm (a touch of follow-through, no wobble), the
 * eyes quick (a saccade), their size and the happy eyes in between.
 */
export const BOT_SPRINGS = { head: [1.6, 0.86], eyes: [6.5, 0.92], size: [4.5, 0.8], happy: [3.6, 1] } as const;
/** How long after the eyes the head starts toward a new look, ms. */
export const BOT_LEAD = 130;

/**
 * One spring step of dt seconds toward `to` for the spring at `sp[i]` (its value; `sp[i + 1]` its velocity):
 * semi-implicit Euler in steps of at most 1/120 s, so it never blows up.
 */
export function springStep(sp: number[], i: number, to: number, spring: readonly [number, number], dt: number): void {
  const w = 2 * Math.PI * spring[0];
  const n = Math.max(1, Math.ceil(dt * 120));
  const h = dt / n;
  for (let k = 0; k < n; k++) {
    sp[i + 1] = sp[i + 1]! + (w * w * (to - sp[i]!) - 2 * spring[1] * w * sp[i + 1]!) * h;
    sp[i] = sp[i]! + sp[i + 1]! * h;
  }
}

/**
 * One blink, ms: the lids close (ease in), stay a moment, open (ease out). The value is how closed the eyes are.
 */
export const BOT_BLINK_CURVE = { close: 70, hold: 40, open: 140 } as const;
export function botBlink(ms: number): number {
  const { close, hold, open } = BOT_BLINK_CURVE;
  if (ms <= 0 || ms >= close + hold + open) return 0;
  if (ms < close) return (ms / close) ** 2;
  if (ms < close + hold) return 1;
  return (1 - (ms - close - hold) / open) ** 2;
}
/** How long a blink takes, ms. */
export const BOT_BLINK_MS = BOT_BLINK_CURVE.close + BOT_BLINK_CURVE.hold + BOT_BLINK_CURVE.open;
/** While it works: a blink every `min` + up to `spread` ms, a second straight after (`double` ms) one time in five. */
export const BOT_BLINK_EVERY = { min: 2200, spread: 3500, double: 320, doubles: 0.2 } as const;
/** The moods that blink on their own (resting blinks are moments; happy eyes are closed already). */
export const BOT_BLINKERS: readonly BotMood[] = ['listening', 'thinking', 'working', 'tool', 'typing', 'needs-you'];

/** A look: [ms from the start, head yaw, head pitch, eyes x, eyes y]. The eyes go at its time, the head BOT_LEAD later. */
export type BotBeat = readonly [number, number, number, number, number];
export interface BotBeats { ms: number; beats: readonly BotBeat[] }

/**
 * Each mood's looks over its loop. tool: still a moment, looks down to the left as if reading, reads along to the
 * right, looks back up at you, glances down once more, faces you. ponder (thinking in a small place): looks up to one
 * side, holds, then the other.
 */
export const BOT_BEATS: Readonly<Record<'tool' | 'ponder', BotBeats>> = {
  tool: {
    ms: 9600,
    beats: [[0, 0, 0, 0, 0], [1400, -12, -6, -2.6, 1.8], [2900, -4, -6, 0.6, 1.8], [4200, 10, -6, 2.6, 1.8], [6000, 0, 3, 0, -1.4], [7600, -6, -4, -1.6, 1.4], [8900, 0, 0, 0, 0]],
  },
  ponder: {
    ms: 5200,
    beats: [[0, 0, 0, 0, 0], [700, -16, 7, -2.4, -1.6], [2700, 16, 7, 2.4, -1.6], [4600, 0, 0, 0, 0]],
  },
};
/**
 * The looks over a tool step by what it is about (botWorkKind), in place of BOT_BEATS.tool: reading goes along the
 * lines; coding looks down at its work with small shifts; a command it watches, waiting; the web it scans side to
 * side, quickly; the screen it looks all over; apps it glances down at and back; another bot it turns to, nodding.
 */
export const BOT_WORK_BEATS: Readonly<Record<BotWork, BotBeats>> = {
  read: BOT_BEATS.tool,
  code: { ms: 3000, beats: [[0, -4, -9, -1, 2], [500, -2, -9, 0.6, 2], [1000, -5, -10, -1.4, 2.2], [1600, -1, -8, 1, 1.8], [2300, -4, -9, -0.4, 2]] },
  run: { ms: 4200, beats: [[0, 0, 2, 0, -0.4], [1600, 6, 0, 1.6, 0], [2400, 0, 2, 0, -0.4], [3400, -6, -3, -1.6, 1]] },
  web: { ms: 2600, beats: [[0, -14, 2, -3.2, 0], [650, -4, 2, -1, 0], [1300, 14, 2, 3.2, 0], [1950, 4, 2, 1, 0]] },
  computer: { ms: 5200, beats: [[0, -16, 5, -3, -1.2], [1300, 16, 5, 3, -1.2], [2600, 10, -6, 2, 1.6], [3900, -10, -6, -2, 1.6]] },
  apps: { ms: 2200, beats: [[0, 8, -8, 2, 1.6], [900, 0, 3, 0, -0.8], [1600, -6, -4, -1.4, 1]] },
  team: { ms: 1600, beats: [[0, 18, 4, 3.4, -0.6], [400, 18, -3, 3.4, 0.4], [800, 18, 4, 3.4, -0.6], [1200, 16, -2, 3, 0.2]] },
};

/** A resting glance to the right (mirrored for the left): the eyes go, the head follows, holds, looks back. */
export const BOT_GLANCE_BEATS: BotBeats = { ms: 2200, beats: [[0, 14, 3, 2.8, -0.6], [1500, 0, 0, 0, 0]] };

/** The look a set of beats holds `t` ms in (the last one started), for the eyes (lead 0) or the head (lead BOT_LEAD). */
export function beatAt(b: BotBeats, t: number, loop: boolean, lead: number): BotBeat {
  const x = (loop ? ((t % b.ms) + b.ms) % b.ms : t) - lead;
  let at = b.beats[0]!;
  for (const beat of b.beats) if (beat[0] <= x) at = beat;
  if (loop && x < 0) at = b.beats[b.beats.length - 1]!;
  return at;
}

/** The next of a seeded random sequence (mulberry32) and its new state: each avatar blinks on its own, and a recording plays the same twice. */
export function botRandom(a: number): [number, number] {
  a = (a + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, a];
}

/**
 * A moving face's state, plain data (the phone keeps it on its UI thread): the springs as [value, velocity] (head
 * yaw and pitch, eyes x and y, eye size x and y, the happy eyes), the clock, the mood and when it began, the pointer
 * (botGaze's), a glance, blinks and the random state.
 */
export interface BotRigState {
  sp: number[];
  now: number;
  mood: BotMood;
  compact: boolean;
  since: number;
  happy: boolean;
  offset: number;
  pointer: readonly [number, number, number, number] | null;
  glanceDir: number;
  glanceAt: number;
  blinkAt: number;
  nextBlink: number;
  rnd: number;
  /** what the tool step is about, for its looks (BOT_WORK_BEATS) */
  work?: BotWork;
  /** a one-shot act playing (BOT_ACTS) and when it began */
  act?: BotAct;
  actAt?: number;
}
const YAW = 0, PITCH = 2, EX = 4, EY = 6, SX = 8, SY = 10, JOY = 12;

/** A face at rest, facing you. `happy`: the app icon's happy eyes whatever the mood (AppuBot itself). */
export function botRigState(seed: number, happy = false): BotRigState {
  return {
    sp: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, happy ? 1 : 0, 0], now: -1, mood: 'rest', compact: false, since: 0, happy,
    offset: seed, pointer: null, glanceDir: 0, glanceAt: 0, blinkAt: -1e9, nextBlink: 0, rnd: Math.floor(seed * 4294967296) >>> 0 || 1,
  };
}

/** Whether it is shrunk into the three dots (its face hidden). */
function rigDots(s: BotRigState): boolean {
  return BOT_POSES[s.mood].form === 'dots' && !s.compact;
}

/** The mood shown (botShown), and whether it is in a small place (thinking ponders instead of turning into dots). */
export function botRigMood(s: BotRigState, mood: BotMood, compact: boolean, now: number): void {
  if (mood === s.mood && compact === s.compact) return;
  s.mood = mood;
  s.compact = compact;
  s.since = now;
  s.glanceDir = 0;
  if (mood !== 'rest') s.pointer = null;
  const [r, a] = botRandom(s.rnd);
  s.rnd = a;
  s.nextBlink = now + 600 + r * 1800;
}

/** A resting moment: a blink, or a glance to one side. */
export function botRigMoment(s: BotRigState, kind: 'blink' | 'glance-l' | 'glance-r', now: number): void {
  if (kind === 'blink') s.blinkAt = now;
  else { s.glanceDir = kind === 'glance-l' ? -1 : 1; s.glanceAt = now; }
}

/** An act starts now (its face, if it has one: BOT_ACTS). */
export function botRigAct(s: BotRigState, act: BotAct, now: number): void {
  s.act = act;
  s.actAt = now;
  s.glanceDir = 0;
}

/** The act playing at `now` and how far in (ms), clearing it once it is over. */
function liveAct(s: BotRigState, now: number): { beats?: readonly BotActBeat[]; t: number; happy: boolean } | null {
  if (!s.act) return null;
  const def = BOT_ACTS[s.act];
  const t = now - (s.actAt ?? now);
  if (t > def.ms) { s.act = undefined; return null; }
  return { beats: def.face, t, happy: !!def.happy };
}

/** An act's face at `t` ms: the beat it holds (the springs ease to it), and its lids eased straight between beats. */
function actBeat(beats: readonly BotActBeat[], t: number, lead: number): { at: BotActBeat; lid: number } {
  const x = t - lead;
  let i = 0;
  while (i < beats.length - 1 && beats[i + 1]![0] <= x) i++;
  const a = beats[i]!;
  const b = beats[i + 1];
  const p = b && b[0] > a[0] ? Math.max(0, Math.min(1, (x - a[0]) / (b[0] - a[0]))) : 0;
  return { at: a, lid: b ? a[6] + (b[6] - a[6]) * p : a[6] };
}

/** Where the face aims at `now`: [eyes x, eyes y, head yaw, head pitch, size x, size y, happy]; the head BOT_LEAD behind the eyes. */
export function botRigTargets(s: BotRigState, now: number): number[] {
  const pose = BOT_POSES[s.mood];
  let ex = pose.gaze[0];
  let ey = pose.gaze[1];
  let yaw = pose.turn;
  let pitch = pose.pitch;
  const add = (b: BotBeats, at: number, loop: boolean, dir: number) => {
    const e = beatAt(b, at, loop, 0);
    const h = beatAt(b, at, loop, BOT_LEAD);
    ex += dir * e[3];
    ey += e[4];
    yaw += dir * h[1];
    pitch += h[2];
  };
  if (s.mood === 'tool') add(s.work ? BOT_WORK_BEATS[s.work] : BOT_BEATS.tool, now - s.since, true, 1);
  else if (s.compact && pose.form === 'dots') add(BOT_BEATS.ponder, now - s.since + s.offset * BOT_BEATS.ponder.ms, true, 1);
  if (s.mood === 'rest' && s.pointer) {
    ex += s.pointer[2];
    ey += s.pointer[3];
    yaw += s.pointer[0];
    pitch += s.pointer[1];
  } else if (s.glanceDir) {
    if (now - s.glanceAt > BOT_GLANCE_BEATS.ms) s.glanceDir = 0;
    else add(BOT_GLANCE_BEATS, now - s.glanceAt, false, s.glanceDir);
  }
  let sx = pose.eye[0];
  let sy = pose.eye[1];
  let happy = s.happy || pose.face === 'happy';
  const act = rigDots(s) ? null : liveAct(s, now);
  if (act) {
    if (act.beats) {
      const e = actBeat(act.beats, act.t, 0).at;
      const h = actBeat(act.beats, act.t, BOT_LEAD).at;
      ex += e[3];
      ey += e[4];
      yaw += h[1];
      pitch += h[2];
      sx *= e[5];
      sy *= e[5];
    }
    if (act.happy) happy = true;
  }
  return [ex, ey, yaw, pitch, sx, sy, happy ? 1 : 0];
}

/** Step to `now` (ms) and the pose to draw then. */
export function botRigStep(s: BotRigState, now: number): BotFacePose {
  const dt = s.now < 0 ? 0 : Math.min(0.1, Math.max(0, now - s.now) / 1000);
  s.now = now;
  const t = botRigTargets(s, now);
  const springs = [BOT_SPRINGS.eyes, BOT_SPRINGS.eyes, BOT_SPRINGS.head, BOT_SPRINGS.head, BOT_SPRINGS.size, BOT_SPRINGS.size, BOT_SPRINGS.happy];
  const slots = [EX, EY, YAW, PITCH, SX, SY, JOY];
  for (let i = 0; i < 7; i++) springStep(s.sp, slots[i]!, t[i]!, springs[i]!, dt);
  if (BOT_BLINKERS.includes(s.mood) && !rigDots(s) && !s.happy && now >= s.nextBlink) {
    s.blinkAt = now;
    const [r1, a1] = botRandom(s.rnd);
    const [r2, a2] = botRandom(a1);
    s.rnd = a2;
    const { min, spread, double, doubles } = BOT_BLINK_EVERY;
    s.nextBlink = now + (r1 < doubles ? double : min + r2 * spread);
  }
  const sp = s.sp;
  return {
    yaw: r3(sp[YAW]!), pitch: r3(sp[PITCH]!), gx: r3(sp[EX]!), gy: r3(sp[EY]!), sx: r3(sp[SX]!), sy: r3(sp[SY]!),
    blink: r3(Math.max(botBlink(now - s.blinkAt), actLid(s, now))), happy: r3(clamp(sp[JOY]!, 0, 1)),
  };
}

/** How shut an act holds the eyes at `now` (0: open, as without one). */
function actLid(s: BotRigState, now: number): number {
  if (!s.act) return 0;
  const def = BOT_ACTS[s.act];
  const t = now - (s.actAt ?? now);
  if (!def.face || t > def.ms || t < 0) return 0;
  return clamp(actBeat(def.face, t, 0).lid, 0, 1);
}

/** Show the mood at once, already settled in its pose (an avatar appearing mid-mood). */
export function botRigSettle(s: BotRigState, mood: BotMood, compact: boolean, now: number): void {
  botRigMood(s, mood, compact, now);
  s.now = now;
  const t = botRigTargets(s, now);
  [EX, EY, YAW, PITCH, SX, SY, JOY].forEach((slot, i) => { s.sp[slot] = t[i]!; s.sp[slot + 1] = 0; });
}

/** Whether it holds still until told something new: resting, settled and not mid-blink (the app may stop stepping it). */
export function botRigStill(s: BotRigState): boolean {
  if (s.mood !== 'rest' && s.mood !== 'happy' && !rigDots(s)) return false;
  if (s.glanceDir || s.now - s.blinkAt < BOT_BLINK_MS) return false;
  if (s.act && s.now - (s.actAt ?? 0) <= BOT_ACTS[s.act].ms) return false;
  const t = botRigTargets(s, s.now);
  const eps = [0.01, 0.01, 0.05, 0.05, 0.002, 0.002, 0.002];
  return [EX, EY, YAW, PITCH, SX, SY, JOY].every((slot, i) => Math.abs(s.sp[slot]! - t[i]!) < eps[i]! && Math.abs(s.sp[slot + 1]!) < eps[i]! * 4);
}

/** One avatar's face, moving (botRigState and its functions, for the desktop and the site). */
export class BotRig {
  readonly s: BotRigState;
  constructor(seed: number, happy = false) {
    this.s = botRigState(seed, happy);
  }
  setMood(mood: BotMood, compact: boolean, now: number): void { botRigMood(this.s, mood, compact, now); }
  settle(mood: BotMood, compact: boolean, now: number): void { botRigSettle(this.s, mood, compact, now); }
  /** The pointer `dx`, `dy` px from the avatar's middle (`size` px across), or null: a resting avatar looks at it. */
  setPointer(dx: number | null, dy: number, size: number): void {
    this.look(dx === null ? null : botGaze(dx, dy, size));
  }
  /** Look somewhere at rest: the head's turn and nod, the eyes' place in the visor (botGaze's), or null: facing you. */
  look(g: { turn: number; pitch: number; x: number; y: number } | null): void {
    this.s.pointer = g && this.s.mood === 'rest' ? [g.turn, g.pitch, g.x, g.y] : null;
  }
  moment(kind: 'blink' | 'glance-l' | 'glance-r', now: number): void { botRigMoment(this.s, kind, now); }
  /** Play a one-shot act's face (BOT_ACTS); the body's part is CSS. */
  act(act: BotAct, now: number): void { botRigAct(this.s, act, now); }
  /** What its tool step is about (its looks while it works: BOT_WORK_BEATS). */
  setWork(work: BotWork | undefined): void { this.s.work = work; }
  step(now: number): BotFacePose { return botRigStep(this.s, now); }
  /** Pick up the clock at `now` after holding still (so the first step doesn't count the time it slept). */
  wake(now: number): void { this.s.now = now; }
  get still(): boolean { return botRigStill(this.s); }
}

/** An avatar on screen the ticker moves: its rig, its face, how to draw a view, and what to do first each frame. */
export interface BotFaceSink {
  rig: BotRig;
  geo: BotFaceGeo;
  draw(view: BotFaceView): void;
  /** before each step (where the pointer is, say) */
  before?(now: number): void;
}

/**
 * One frame loop for every avatar on a page: it steps and draws only those awake, and lets each sleep once its rig holds
 * still (BotRig.still), so a screen of resting bots costs nothing. `frame` asks for the next frame (requestAnimationFrame)
 * and `clock` reads the time in the same units (performance.now).
 */
export function botTicker(frame: (cb: (now: number) => void) => unknown, clock: () => number): { wake(s: BotFaceSink): void; drop(s: BotFaceSink): void } {
  const awake = new Set<BotFaceSink>();
  let pending = false;
  const tick = (now: number) => {
    pending = false;
    for (const s of awake) {
      s.before?.(now);
      s.draw(botFace(s.geo, s.rig.step(now)));
      if (s.rig.still) awake.delete(s);
    }
    if (awake.size) ask();
  };
  const ask = () => {
    if (pending) return;
    pending = true;
    frame(tick);
  };
  return {
    wake(s) {
      if (!awake.has(s)) { s.rig.wake(clock()); awake.add(s); }
      ask();
    },
    drop(s) {
      awake.delete(s);
    },
  };
}

/** Something a face's path can be written to (an SVG element). */
interface Attr { setAttribute(name: string, value: string): void }
/**
 * A drawn face's paths: each eye and each happy eye's arc, the ring under each arc where a light body has one (an eye's
 * own ring is its stroke), and what each last had.
 */
export interface BotFaceNodes { eyes: readonly Attr[]; smiles: readonly Attr[]; rings?: readonly Attr[]; ring?: number; last: string[] }

/** Draw a view of the face into its paths, writing only what changed (the desktop's and the site's SVG). */
export function botFaceDraw(f: BotFaceNodes, view: BotFaceView): void {
  const n3 = (v: number) => String(+v.toFixed(3));
  const vals = [
    '', botBoxPath(view.eyes[0]), botBoxPath(view.eyes[1]), n3(view.open),
    botSmilePath(view.smiles[0]), botSmilePath(view.smiles[1]), n3(view.smiles[0].w), n3(view.smiles[1].w), n3(view.smiles[0].o),
  ];
  const set = (i: number, el: Attr | undefined, name: string) => {
    if (el && f.last[i] !== vals[i]) el.setAttribute(name, vals[i]!);
  };
  set(1, f.eyes[0], 'd');
  set(2, f.eyes[1], 'd');
  if (f.last[3] !== vals[3]) for (const e of f.eyes) e.setAttribute('opacity', vals[3]!);
  set(4, f.smiles[0], 'd');
  set(5, f.smiles[1], 'd');
  set(6, f.smiles[0], 'stroke-width');
  set(7, f.smiles[1], 'stroke-width');
  if (f.last[8] !== vals[8]) for (const s of f.smiles) s.setAttribute('opacity', vals[8]!);
  if (f.rings?.length) {
    const wide = (i: number) => n3(view.smiles[i]!.w + (f.ring ?? 0));
    set(4, f.rings[0], 'd');
    set(5, f.rings[1], 'd');
    if (f.last[6] !== vals[6]) f.rings[0]?.setAttribute('stroke-width', wide(0));
    if (f.last[7] !== vals[7]) f.rings[1]?.setAttribute('stroke-width', wide(1));
    if (f.last[8] !== vals[8]) for (const r of f.rings) r.setAttribute('opacity', vals[8]!);
  }
  f.last = vals;
}
