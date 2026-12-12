/**
 * AppuBot's own icons (2026-12-12): drawn for what has no fitting icon in the set, in place of emojis and of icons
 * borrowed from elsewhere (the person: "create icons for it, we must have something clean"). Same grid (24), line and
 * caps as Hugeicons' stroke rounded set, so they sit with the others; drawn by `createIcon` like every icon.
 */
import type { IconSvgElement } from '@hugeicons/react';
import { createIcon } from './icons';

const S = { stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round', strokeWidth: 1.5 } as const;
const draw = (...d: string[]): IconSvgElement => d.map((x, i) => ['path', { d: x, key: `p${i}`, ...S }]) as unknown as IconSvgElement;

/** a bot speaking of its own accord: a speech bubble, a spark rising from its open corner */
export const Initiative = createIcon(draw(
  'M20.5 12.5c0 4.14-3.8 7.5-8.5 7.5-1.2 0-2.35-.22-3.39-.62L4 20.5l1.25-3.6C4.15 15.66 3.5 14.14 3.5 12.5 3.5 8.36 7.3 5 12 5',
  'M18 2.5c.35 1.75 1.25 2.65 3 3-1.75.35-2.65 1.25-3 3-.35-1.75-1.25-2.65-3-3 1.75-.35 2.65-1.25 3-3Z',
), 'Initiative');

/** the Journal: a notebook whose page carries a pulse (what the bots did by themselves) */
export const Journal = createIcon(draw(
  'M5 5a2 2 0 0 1 2-2h10.5A1.5 1.5 0 0 1 19 4.5v15a1.5 1.5 0 0 1-1.5 1.5H7a2 2 0 0 1-2-2Z',
  'M8.5 3v18',
  'M11 12.5h1.4l1.1-2.75 1.75 5.5 1.1-2.75H17',
), 'Journal');

/** a follow-up: a path that loops back to where it started */
export const FollowUp = createIcon(draw(
  'M4.5 13.5a7.5 7.5 0 1 0 2.2-5.3',
  'M6.5 3.75v4.6h4.6',
  'M12 10v2.75l1.75 1.75',
), 'FollowUp');

/** a time it set itself: an alarm clock */
export const AlarmSet = createIcon(draw(
  'M12 20.5a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z',
  'M12 10v3.5l2 1.5',
  'M4 6.5 6.75 4M20 6.5 17.25 4',
  'M7 19.5 5.75 21M17 19.5l1.25 1.5',
), 'AlarmSet');

/** a look around: a compass */
export const LookAround = createIcon(draw(
  'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
  'm15.25 8.75-1.9 4.6-4.6 1.9 1.9-4.6Z',
), 'LookAround');

/** a watch: a radar sweeping, one blip on it */
export const Radar = createIcon(draw(
  'M20.5 12A8.5 8.5 0 1 1 12 3.5',
  'M16.5 12A4.5 4.5 0 1 1 12 7.5',
  'M12 12l6.25-6.25',
  'M7.25 16.25h.01',
), 'Radar');

/** its summary of the day: the sun rising over a few lines */
export const DayDigest = createIcon(draw(
  'M7.5 16a4.5 4.5 0 0 1 9 0',
  'M3.5 16h17M7 19.5h10',
  'M12 6.5V8.5M5.6 9.1 7 10.5M18.4 9.1 17 10.5',
), 'DayDigest');

/** it stayed quiet: a crescent moon, a small z */
export const StayedQuiet = createIcon(draw(
  'M20.5 14.25A8.25 8.25 0 1 1 9.75 3.5a6.5 6.5 0 0 0 10.75 10.75Z',
  'M15.5 3.5h3l-3 3.5h3',
), 'StayedQuiet');

/** its tools were down: a plug, struck through */
export const ToolsDown = createIcon(draw(
  'M9 2.5v4M15 2.5v4',
  'M7 6.5h10V10a5 5 0 0 1-10 0Z',
  'M12 15v6.5',
  'M3.5 3.5l17 17',
), 'ToolsDown');

/** the wake didn't run */
export const WakeFailed = createIcon(draw(
  'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
  'M12 7.5v5.5',
  'M12 16.25h.01',
), 'WakeFailed');

/** the person's word on its message: worth it */
export const Worthwhile = createIcon(draw(
  'M7.5 10.5V20H5a1.5 1.5 0 0 1-1.5-1.5V12A1.5 1.5 0 0 1 5 10.5Z',
  'M7.5 10.5 11.2 3.8a1.6 1.6 0 0 1 2.95 1.04L13.5 9h5.06a2 2 0 0 1 1.96 2.4l-1.36 6.8A2.25 2.25 0 0 1 16.95 20H7.5',
), 'Worthwhile');

/** …not worth it */
export const NotWorthwhile = createIcon(draw(
  'M7.5 13.5V4H5a1.5 1.5 0 0 0-1.5 1.5V12A1.5 1.5 0 0 0 5 13.5Z',
  'M7.5 13.5l3.7 6.7a1.6 1.6 0 0 0 2.95-1.04L13.5 15h5.06a2 2 0 0 0 1.96-2.4l-1.36-6.8A2.25 2.25 0 0 0 16.95 4H7.5',
), 'NotWorthwhile');

/** …stop following it up: a loop cut */
export const StopFollowing = createIcon(draw(
  'M4.5 13.5a7.5 7.5 0 0 0 12.9 5.2',
  'M19.5 10.5A7.5 7.5 0 0 0 6.6 5.3',
  'M4 4l16 16',
), 'StopFollowing');

/** eco mode: a leaf with its vein */
export const EcoLeaf = createIcon(draw(
  'M5 19c0-8 5-14 15-14 0 10-6 15-12.5 15C6.5 20 5 19.5 5 19Z',
  'M5 19c3-4.5 6-7 10-9',
), 'EcoLeaf');
