/**
 * Bot avatar: a soft, plush body in the bot's colour with two white pill eyes, and whatever it wears (Bot.accessory),
 * drawn by botSolid.ts in the finish its size asks for (chat-core botFinish: plain under 32 px, soft from there, fuzz
 * from 64 px; the filters those two use are put in the document once, below).
 * The geometry and colours are chat-core's (botAvatarLook), the motion too: the face moves with chat-core's springs
 * (botRig.ts: the head turns as if the face were painted on a sphere under the body's front, the eyes lead and the head
 * follows; one frame loop for the whole window, botTicker, which steps only the avatars that are moving), the body with
 * CSS (botAvatarMotion.ts plus botAvatar.css: the hops, the cheer, collapsing into the dots; the agent cursor's overlay
 * uses the same markup and CSS). It stays upright and calm: resting it faces you and now and then blinks or glances
 * aside (moments, below); when the pointer comes near it turns its head a little toward it and follows it with its
 * eyes; thinking, it collapses into three dots that light up in turn (in small places, compact, it stays itself and
 * looks up to one side, then the other); on a tool it looks down to one side as if reading, then the other, then up at
 * you; typing, it turns a little toward the text; done, it grows back with happy eyes and gives one soft hop, and stays
 * happy a while. Every motion keeps the avatar centred in its place. Needing you it looks up and hops a little. Pressed
 * it squishes and springs back. Each bot blinks and loops on its own clock (motionSeed). happy draws the app icon's
 * face (scripts/make-icon.mjs): both eyes closed in a smile, for AppuBot itself. A bot wearing a custom character
 * (Bot.characterId, chat-core characters.ts) is drawn as that character, looked up in the store's library: an outline
 * gets the eyes and the motion, a picture is shown round (characterPhotos.ts) and keeps the hops and the cheer; a
 * gone one draws its shape. Where a place asks for it (`badge`: only the sidebar's bot list), a chief (Bot.chief)
 * wears a gold star badge on its bottom-right edge (chat-core chiefBadge.ts), still while the head moves, ringed in the
 * surface behind it (BADGE below).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { Bot, BotAccessory, BotShape, Character, DotLook, DotState } from '@appubot/protocol';
import { DotAvatar } from './dots/DotAvatar';
import { PresenceDot } from './PresenceDot';
import {
  BOT_ACTS, BOT_BLINK_MS, BOT_GLANCE_BEATS, BOT_MOMENTS, BOT_MOTION, BOT_REST_ACTS, CHIEF_BADGE, BotRig, botAvatarLook, botFace, botFaceDraw, botFaceGeo, botGaze, botHandoff, botMood, botPose, botShown, botTicker, botFilterDefs, botFinish,
  characterKey, chiefBadgeSvg, motionSeed, type BotAct, type BotFaceSink, type BotFaceView, type BotFigure, type BotMood, type BotWork,
} from '@appubot/chat-core';
import { useStore } from '../../lib/store';
import { LATE_ACT_MS, useBotActs } from '../../lib/botActs';
import { useWorkKind } from '../../lib/workMood';
import { useCharacterPhoto } from '../../lib/characterPhotos';
import { BOT_MOTION_CSS, BOT_MOTION_VARS, botVariety } from './botAvatarMotion';
import { botSolidHtml, faceNodes } from './botSolid';
import { cn } from './cn';

// the motion's keyframes, once per document
if (typeof document !== 'undefined' && !document.getElementById('ab-bot-motion')) {
  const el = document.createElement('style');
  el.id = 'ab-bot-motion';
  el.textContent = BOT_MOTION_CSS;
  document.head.append(el);
}
// the soft and fuzz finishes' filters, once per document
if (typeof document !== 'undefined' && !document.getElementById('ab-bot-filters')) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.id = 'ab-bot-filters';
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('width', '0');
  el.setAttribute('height', '0');
  el.style.position = 'absolute';
  el.innerHTML = '<defs>' + botFilterDefs() + '</defs>';
  (document.body ?? document.documentElement).append(el);
}

/* The face's frame loop, one for the window (chat-core botTicker), and each avatar's place in it. */
const faces = typeof requestAnimationFrame === 'undefined' ? null : botTicker((cb) => requestAnimationFrame(cb), () => performance.now());
const sinks = new WeakMap<HTMLElement, BotFaceSink>();

/* Looking at the pointer: one listener for every resting avatar that can see it. Each frame the pointer moved, every
   one reads where it is (all reads, then all writes) and its rig looks toward it (botGaze) or away. */
const lookers = new Set<HTMLElement>();
/** those looking at the pointer now: the others, too far from it, are left asleep */
const gazing = new WeakSet<HTMLElement>();
let pointer: { x: number; y: number } | null = null;
let frame = 0;
const calm = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-reduced-motion: reduce)');

/**
 * Where each face is, measured at most every `RECT_TTL_MS`: measuring every face at each pointer move forced a layout
 * per frame while a chat was being drawn (110 ms in a 40 s profile, 2026-12-05). A face's place barely moves under a
 * moving pointer; scrolling or resizing measures again at once.
 */
const RECT_TTL_MS = 250;
let rects = new WeakMap<Element, DOMRect>();
let measuredAt = 0;
const forget = () => { measuredAt = 0; };
if (typeof window !== 'undefined') {
  window.addEventListener('scroll', forget, { capture: true, passive: true });
  window.addEventListener('resize', forget, { passive: true });
}
function look(): void {
  frame = 0;
  const els = [...lookers];
  const now = performance.now();
  if (now - measuredAt > RECT_TTL_MS) { rects = new WeakMap(); measuredAt = now; }
  const at = els.map((el) => { let r = rects.get(el); if (!r) { r = el.getBoundingClientRect(); rects.set(el, r); } return r; });
  els.forEach((el, i) => {
    const s = sinks.get(el);
    if (!s) return;
    const r = at[i]!;
    const to = pointer && !calm?.matches ? { x: pointer.x - (r.left + r.width / 2), y: pointer.y - (r.top + r.height / 2) } : null;
    const near = !!to && botGaze(to.x, to.y, r.width) !== null;
    if (!near && !gazing.has(el)) return;
    if (near) gazing.add(el); else gazing.delete(el);
    s.rig.setPointer(near ? to!.x : null, near ? to!.y : 0, r.width);
    faces?.wake(s);
  });
}
const soon = () => { if (!frame) frame = requestAnimationFrame(look); };
const onMove = (e: PointerEvent) => { pointer = { x: e.clientX, y: e.clientY }; soon(); };
const onLeave = () => { pointer = null; soon(); };

function useLookAt(ref: RefObject<HTMLSpanElement | null>, on: boolean): void {
  useEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    if (!lookers.size) {
      window.addEventListener('pointermove', onMove, { passive: true });
      document.documentElement.addEventListener('pointerleave', onLeave);
    }
    lookers.add(el);
    soon();
    return () => {
      lookers.delete(el);
      const s = sinks.get(el);
      if (s) { s.rig.setPointer(null, 0, 0); faces?.wake(s); }
      if (lookers.size) return;
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, [ref, on]);
}

/* Resting moments (chat-core BOT_MOMENTS): one shared timer now and then has one resting avatar the window can show
   blink or glance aside (its rig's moment), a short motion that then stops. None while the window is
   hidden or motion is reduced, and none for an avatar scrolled out of sight (seen, kept by one IntersectionObserver), so
   resting bots cost nothing between moments. */
const seen = new Set<HTMLElement>();
/** each moving avatar's way to play an act (BOT_ACTS), for the resting moments and the acts the app asks for */
const players = new WeakMap<HTMLElement, (act: BotAct) => void>();
/** when the user last did anything in the window: a long quiet lets a resting bot doze */
let lastInput = Date.now();
if (typeof window !== 'undefined') {
  const touch = () => { lastInput = Date.now(); };
  for (const ev of ['pointerdown', 'keydown', 'wheel'] as const) window.addEventListener(ev, touch, { passive: true, capture: true });
  window.addEventListener('pointermove', touch, { passive: true });
}
let watcher: IntersectionObserver | null = null;
let watched = 0;
let ticker = 0;
let freeAt = 0;

function moment(): void {
  if (document.visibilityState !== 'visible' || calm?.matches || Date.now() < freeAt || !seen.size || Math.random() >= BOT_MOMENTS.chance) return;
  const els = [...seen];
  const el = els[Math.floor(Math.random() * els.length)]!;
  const s = sinks.get(el);
  if (!s) return;
  // now and then a bigger moment: a yawn or a stretch; after a long quiet, a doze (2026-12-07)
  const roll = Math.random();
  const play = players.get(el);
  const act: BotAct | null = !play ? null : Date.now() - lastInput > BOT_REST_ACTS.dozeAfter && roll < 0.5 ? 'doze'
    : roll < BOT_REST_ACTS.yawn ? 'yawn' : roll < BOT_REST_ACTS.yawn + BOT_REST_ACTS.stretch ? 'stretch' : null;
  if (act && play) {
    play(act);
    freeAt = Date.now() + BOT_ACTS[act].ms + BOT_MOMENTS.gap;
    return;
  }
  const blink = Math.random() < BOT_MOMENTS.blink;
  s.rig.moment(blink ? 'blink' : Math.random() < 0.5 ? 'glance-l' : 'glance-r', performance.now());
  faces?.wake(s);
  freeAt = Date.now() + (blink ? BOT_BLINK_MS : BOT_GLANCE_BEATS.ms) + BOT_MOMENTS.gap;
}

function useMoments(ref: RefObject<HTMLSpanElement | null>, on: boolean): void {
  useEffect(() => {
    const el = ref.current;
    if (!on || !el || typeof IntersectionObserver === 'undefined') return;
    watcher ??= new IntersectionObserver((entries) => { for (const e of entries) (e.isIntersecting ? seen.add(e.target as HTMLElement) : seen.delete(e.target as HTMLElement)); });
    watcher.observe(el);
    if (!watched++) ticker = window.setInterval(moment, BOT_MOMENTS.tick);
    return () => {
      watcher?.unobserve(el);
      seen.delete(el);
      if (--watched) return;
      clearInterval(ticker);
      ticker = 0;
    };
  }, [ref, on]);
}

/**
 * The mood an avatar shows for the one it's asked for (chat-core botShown): work ending shows `happy` for
 * BOT_MOTION.happy ms (the cheer plays at its start, `cheering`), `cheerKey` cheers on demand, and growing back out of
 * the dots is flagged (`growing`) while the dot gives way to the body. Without `live` it shows the mood as asked.
 */
function useShownMood(mood: BotMood, live: boolean, cheerKey?: number): { shown: BotMood; cheering: boolean; growing: boolean } {
  const [state, setState] = useState(() => ({ shown: botShown(undefined, mood), cheers: 0, grows: 0 }));
  const asked = useRef(mood);
  const [cheering, setCheering] = useState(false);
  const [growing, setGrowing] = useState(false);
  useEffect(() => {
    if (asked.current === mood) return;
    asked.current = mood;
    setState((s) => {
      const shown = live ? botShown(s.shown, mood) : botShown(undefined, mood);
      if (shown === s.shown) return s;
      return { shown, cheers: s.cheers + (shown === 'happy' ? 1 : 0), grows: s.grows + (botHandoff(s.shown, shown) === 'grow' ? 1 : 0) };
    });
  }, [mood, live]);
  useEffect(() => {
    if (!live || !cheerKey) return;
    setState((s) => ({ shown: 'happy', cheers: s.cheers + 1, grows: s.grows + (botHandoff(s.shown, 'happy') === 'grow' ? 1 : 0) }));
  }, [cheerKey, live]);
  useEffect(() => {
    if (!state.cheers) return;
    setCheering(true);
    const done = setTimeout(() => setCheering(false), BOT_MOTION.cheer);
    const rest = setTimeout(() => setState((s) => (s.shown === 'happy' && asked.current === 'rest' ? { ...s, shown: 'rest' } : s)), BOT_MOTION.happy);
    return () => { clearTimeout(done); clearTimeout(rest); setCheering(false); };
  }, [state.cheers]);
  useEffect(() => {
    if (!state.grows) return;
    setGrowing(true);
    const t = setTimeout(() => setGrowing(false), 4 * BOT_MOTION.settle);
    return () => { clearTimeout(t); setGrowing(false); };
  }, [state.grows]);
  return { shown: state.shown, cheering: cheering && state.shown === 'happy', growing };
}


/**
 * The face of a drawn avatar: moving, its rig (chat-core BotRig, snapped to the mood it first shows) eases it to each
 * mood and the ticker draws it while it moves; still, it is drawn in the mood's pose at once.
 */
function useFace(ref: RefObject<HTMLSpanElement | null>, html: string, look: ReturnType<typeof botAvatarLook>, mood: BotMood, compact: boolean, happy: boolean, moving: boolean, seed: number, work?: BotWork): RefObject<(BotFaceSink & { el: HTMLElement }) | null> {
  const sink = useRef<(BotFaceSink & { el: HTMLElement; nodes: NonNullable<ReturnType<typeof faceNodes>> }) | null>(null);
  const first = useRef({ mood, compact });
  first.current = { mood, compact };
  useLayoutEffect(() => {
    const el = ref.current;
    const nodes = el ? faceNodes(el) : null;
    if (!el || !nodes) { sink.current = null; return; }
    const rig = new BotRig(seed, happy);
    rig.settle(first.current.mood, first.current.compact, performance.now());
    const s = { rig, geo: botFaceGeo(look), draw: (v: BotFaceView) => botFaceDraw(nodes, v), el, nodes };
    sink.current = s;
    return () => {
      faces?.drop(s);
      if (sinks.get(el) === s) sinks.delete(el);
      sink.current = null;
    };
  }, [html]);
  useLayoutEffect(() => {
    const s = sink.current;
    if (!s) return;
    if (!moving || !faces) {
      faces?.drop(s);
      sinks.delete(s.el);
      botFaceDraw(s.nodes, botFace(s.geo, botPose(mood, happy)));
      return;
    }
    sinks.set(s.el, s);
    s.rig.setMood(mood, compact, performance.now());
    faces.wake(s);
  }, [html, mood, compact, moving]);
  useLayoutEffect(() => { sink.current?.rig.setWork(work); }, [html, work]);
  return sink;
}

/**
 * Plays a one-shot act on a drawn avatar (chat-core BOT_ACTS): its body's tracks (CSS on data-act, restarted if the
 * same act plays again) and its face (the rig). An act playing gives way to a newer one.
 */
function playAct(el: HTMLElement, sink: (BotFaceSink & { el: HTMLElement }) | null, act: BotAct): void {
  const def = BOT_ACTS[act];
  el.removeAttribute('data-act');
  void el.offsetWidth;
  el.setAttribute('data-act', act);
  const token = String(Date.now() + Math.random());
  el.dataset.actToken = token;
  window.setTimeout(() => { if (el.dataset.actToken === token) { el.removeAttribute('data-act'); delete el.dataset.actToken; } }, def.ms + 40);
  if (sink && faces) {
    sink.rig.act(act, performance.now());
    sinks.set(el, sink);
    faces.wake(sink);
  }
}

/** Clicked, a bot reacts: it startles, spins or giggles (at most once a second). */
const CLICK_ACTS: readonly BotAct[] = ['startle', 'spin', 'giggle'];

/**
 * The acts an avatar plays: those the app asks for its bot (lib/botActs: a failed turn, a reaction, its chat opened…)
 * or for every bot, the resting moments' (players), and a click's.
 */
function useActs(ref: RefObject<HTMLSpanElement | null>, sink: RefObject<(BotFaceSink & { el: HTMLElement }) | null>, botId: string | undefined, on: boolean): (() => void) | undefined {
  const mine = useBotActs((s) => (botId ? s.byBot[botId] : undefined));
  const all = useBotActs((s) => s.all);
  const mounted = useRef(Date.now());
  const play = (act: BotAct) => { const el = ref.current; if (el && on) playAct(el, sink.current, act); };
  useEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    players.set(el, (act) => playAct(el, sink.current, act));
    return () => { players.delete(el); };
  }, [ref, on]);
  // an act asked after it mounted, or just before (a new bot's first avatar)
  const fresh = (e?: { at: number }) => !!e && (e.at >= mounted.current || Date.now() - e.at < LATE_ACT_MS);
  useEffect(() => { if (mine && fresh(mine)) play(mine.act); }, [mine?.key]);
  useEffect(() => { if (all && fresh(all)) play(all.act); }, [all?.key]);
  const last = useRef(0);
  if (!on) return undefined;
  return () => {
    if (Date.now() - last.current < 1000) return;
    last.current = Date.now();
    play(CLICK_ACTS[Math.floor(Math.random() * CLICK_ACTS.length)]!);
  };
}

/** the chief's badge, over everything and never moving with the head; its ring the surface behind the avatar (as the presence dot's) */
const BADGE_RING = 'var(--ab-coat-solid,var(--ab-bg))';
const BADGE = chiefBadgeSvg('currentColor');

export type BotPresence = 'working' | 'needs-you' | null;

/** A picture character (a photo the user cropped): drawn round, no face. */
const photoOf = (f: BotFigure): string | undefined => (typeof f === 'object' && (f as Partial<Character>).photo ? (f as Character).id : undefined);

/** How long without a message before a bot wearing a dot falls asleep. */
export const DOT_SLEEP_AFTER_MS = 3 * 60 * 60 * 1000;

/** The act a dot plays for an avatar's mood (and, resting, its chats: asleep after a long quiet, upset by an error). */
export function dotStateOf(mood: BotMood, quiet: { asleep: boolean; error: boolean }): DotState {
  switch (mood) {
    case 'happy': return 'success';
    case 'listening': return 'listening';
    case 'thinking': case 'working': case 'tool': return 'thinking';
    case 'typing': return 'writing';
    case 'needs-you': return 'alert';
    default: return quiet.error ? 'error' : quiet.asleep ? 'asleep' : 'idle';
  }
}

/** A bot's chats, for its dot at rest: its last message long ago, or its last chat ended in an error. */
function useQuiet(botId: string | undefined, on: boolean): { asleep: boolean; error: boolean } {
  const key = useStore((s) => {
    if (!on || !botId) return '';
    let last = 0;
    let error = false;
    for (const th of s.threads) {
      if (th.botId !== botId) continue;
      if (th.updatedAt > last) { last = th.updatedAt; error = th.status === 'error'; }
    }
    return `${last}|${error ? 1 : 0}`;
  });
  // the clock moves on without the store: look again every few minutes
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => setNow(Date.now()), 5 * 60 * 1000);
    return () => clearInterval(id);
  }, [on]);
  const [last, err] = key.split('|');
  const at = Number(last) || 0;
  return { asleep: !!at && now - at > DOT_SLEEP_AFTER_MS, error: err === '1' };
}

/**
 * The avatar of a bot that wears a dot (Bot.dot): DotAvatar acting out its mood, with the same presence dot and
 * chief badge as the others. Work ending cheers (success) for a while, as the blobs do.
 */
function DotBotAvatar({ bot, dot, color, size, presence, mood, still, cheer, cheerKey, badge: badgeProp, className }: {
  bot?: (Pick<Bot, 'shape' | 'color' | 'characterId'> & { id?: string; chief?: boolean; accessory?: Bot['accessory'] }) | null;
  dot: DotLook; color: string; size: number; presence?: BotPresence; mood?: BotMood; still?: boolean; cheer: boolean; cheerKey?: number; badge?: boolean; className?: string;
}) {
  const uid = useId();
  const { shown } = useShownMood(mood ?? botMood(presence), cheer && !still, cheerKey);
  const quiet = useQuiet(bot?.id, dot.moves !== 'calm' && shown === 'rest');
  const state = dot.moves === 'calm' && shown === 'rest' ? 'idle' : dotStateOf(shown, quiet);
  const badge = !!badgeProp && !!bot?.chief && size >= CHIEF_BADGE.min;
  return (
    <span className={cn('ab-bot relative inline-block shrink-0 select-none', className)} data-mood={shown} style={{ width: size, height: size }}>
      <DotAvatar look={dot} color={color} size={size} state={state} still={still} seed={bot?.id ?? uid} />
      {badge ? (
        <svg viewBox="0 0 100 100" overflow="visible" width={size} height={size} className="ab-bot-badge pointer-events-none absolute top-0 start-0" style={{ color: BADGE_RING }} aria-hidden dangerouslySetInnerHTML={{ __html: BADGE }} />
      ) : null}
      {presence ? <PresenceDot presence={presence} avatar={size} /> : null}
    </span>
  );
}

type BotAvatarProps = Parameters<typeof BlobAvatar>[0] & {
  /** a dot to draw (the look pickers' previews); '' or null draws the figure, the shape or the bot's own look */
  dot?: DotLook | '' | null;
};

/** A bot's avatar: its dot where it wears one (or `dot` asks), else its character or shape (BlobAvatar). */
export function BotAvatar(props: BotAvatarProps) {
  const { dot: dotProp, ...rest } = props;
  // the bot's own dot, unless the place draws a given shape or figure (the pickers' tiles)
  const own = !rest.figure && !rest.shape && rest.bot && 'dot' in rest.bot ? (rest.bot as { dot?: DotLook | '' }).dot : undefined;
  const dot = dotProp === undefined ? own : dotProp;
  if (dot) {
    return (
      <DotBotAvatar bot={rest.bot} dot={dot} color={rest.color ?? rest.bot?.color ?? '#8E8E93'} size={rest.size ?? 32} presence={rest.presence}
        mood={rest.mood} still={rest.still} cheer={rest.cheer ?? true} cheerKey={rest.cheerKey} badge={rest.badge} className={rest.className} />
    );
  }
  return <BlobAvatar {...rest} />;
}

function BlobAvatar({ bot, shape: shapeProp, figure: figureProp, color: colorProp, accessory: accessoryProp, size = 32, presence, mood: moodProp, still, compact, cheer = true, cheerKey, happy, badge: badgeProp, work: workProp, className }: {
  bot?: (Pick<Bot, 'shape' | 'color' | 'characterId'> & { id?: string; dot?: Bot['dot']; chief?: boolean; accessory?: Bot['accessory'] }) | null;
  shape?: BotShape;
  /** what to draw, over the bot's own: a shape or a character (the look pickers' previews) */
  figure?: BotFigure;
  color?: string;
  /** what it wears, over the bot's own (null: nothing; the look pickers' previews) */
  accessory?: BotAccessory | null;
  /** the app icon's happy eyes: both closed in a smile (AppuBot itself, not a bot) */
  happy?: boolean;
  /** px */
  size?: number;
  /** the corner badge; also sets the mood unless mood is given */
  presence?: BotPresence;
  /** what it is doing (chat-core BotMood; a live turn's: botWorkMood) */
  mood?: BotMood;
  /** no motion at all */
  still?: boolean;
  /** a small place (a sidebar row, the chat header, a pinned tile): thinking, it stays itself, eyes as at rest, and ponders */
  compact?: boolean;
  /** the happy face and cheer when work ends (default on) */
  cheer?: boolean;
  /** cheer once now, and again whenever this changes (the character picker's Happy) */
  cheerKey?: number;
  /** a chief wears its badge here (only the sidebar's bot list asks); none under CHIEF_BADGE.min px. Presence sits at the start corner, clear of it */
  badge?: boolean;
  /** what its tool step is about, over its running chat's (the avatar gallery) */
  work?: BotWork;
  className?: string;
}) {
  const uid = useId();
  const ref = useRef<HTMLSpanElement>(null);
  const worn = useStore((s) => (bot?.characterId && !figureProp && !shapeProp ? s.characters.find((c) => c.id === bot.characterId) : undefined));
  const figure = figureProp ?? shapeProp ?? worn ?? bot?.shape ?? 'circle';
  const color = colorProp ?? bot?.color ?? '#8E8E93';
  const photoId = photoOf(figure);
  const photo = useCharacterPhoto(photoId);
  // a picture not loaded yet (or gone) shows the round bot in its colour meanwhile
  const drawn: BotFigure = photoId ? 'circle' : figure;
  // a picture wears nothing
  const accessory = photoId ? null : accessoryProp !== undefined ? accessoryProp : bot?.accessory || null;
  const key = (typeof drawn === 'string' ? drawn : characterKey(drawn)) + ' ' + color + ' ' + (accessory ?? '') + (happy ? ' happy' : '') + (photo ? ' ' + photo.length + photo.slice(-24) : '');
  const clip = 'ab-bot-clip' + uid.replace(/[^\w-]/g, '');
  const look = useMemo(() => botAvatarLook(drawn, color, accessory), [key]);
  const middle = photoId ? 50 : look.middle;
  const finish = botFinish(size);
  const html = useMemo(() => botSolidHtml({ look, middle, id: clip, pose: botPose('rest', happy), photo, finish }), [look, middle, clip, happy, photo, finish]);
  const { shown, cheering, growing } = useShownMood(moodProp ?? botMood(presence), cheer && !still, cheerKey);
  const calmed = !!className?.split(/\s+/).includes('ab-bot-calm');
  const moving = !still && !photo && !calm?.matches && size >= 12;
  const ownWork = useWorkKind(bot?.id, moving && shown === 'tool' && !workProp);
  const work = workProp ?? ownWork;
  const sink = useFace(ref, html, look, shown, !!compact, !!happy, moving, motionSeed(uid), work);
  const onClick = useActs(ref, sink, bot?.id, moving && size >= 16);
  useLookAt(ref, moving && !calmed && shown === 'rest' && size >= 16);
  useMoments(ref, moving && shown === 'rest' && size >= 16);
  const badge = !!badgeProp && !!bot?.chief && size >= CHIEF_BADGE.min;
  const style = { width: size, height: size, ...BOT_MOTION_VARS, ...botVariety(motionSeed(uid)), '--ab-cy': middle } as CSSProperties;
  return (
    <span
      ref={ref}
      className={cn('ab-bot relative inline-block shrink-0 select-none', className)}
      data-mood={shown}
      data-still={still || undefined}
      data-compact={compact || undefined}
      data-cheer={cheering || undefined}
      data-grow={growing || undefined}
      data-photo={photo ? '' : undefined}
      data-shape={typeof drawn === 'string' ? drawn : undefined}
      data-work={shown === 'tool' ? work : undefined}
      onPointerDown={onClick}
      style={style}
    >
      <span className="ab-bot-stage" style={{ transform: `scale(${size / 100})`, transformOrigin: '0 0' }} aria-hidden dangerouslySetInnerHTML={{ __html: html }} />
      {badge ? (
        <svg viewBox="0 0 100 100" overflow="visible" width={size} height={size} className="ab-bot-badge pointer-events-none absolute top-0 start-0" style={{ color: BADGE_RING }} aria-hidden dangerouslySetInnerHTML={{ __html: BADGE }} />
      ) : null}
      {presence ? <PresenceDot presence={presence} avatar={size} /> : null}
    </span>
  );
}
