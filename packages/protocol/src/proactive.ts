/**
 * Proactive bots (2026-12-11, phase 1): a bot the person switches to proactive wakes by itself after a quiet spell,
 * looks at what was left open with it (its open loops: a site mentioned without details, something searched that
 * wasn't there yet, a promise to look again), does what it can that can be undone (read, search, explore, prepare)
 * in a turn nobody sees, and writes to the person only when it found something worth their time. Its open loops are
 * kept per bot on the computer (core services/proactive.ts); the bot notes and closes them with its tools.
 */
import { z } from 'zod';
// its own Id and Timestamp (the same shapes as entities.ts's): entities.ts imports the setting from here
const Id = z.string().min(1);
const Timestamp = z.number().int().nonnegative();

/** how eagerly a proactive bot wakes: how long a quiet spell it waits for, and how many wakes a day it gets */
export const ProactiveLevel = z.enum(['quiet', 'normal', 'active']);
export type ProactiveLevel = z.infer<typeof ProactiveLevel>;

export const PROACTIVE_LEVELS: Record<ProactiveLevel, { idleMs: number; perDay: number }> = {
  quiet: { idleMs: 6 * 3600_000, perDay: 2 },
  normal: { idleMs: 3 * 3600_000, perDay: 4 },
  active: { idleMs: 90 * 60_000, perDay: 8 },
};

/** a bot's proactive setting: off when absent; it wakes only between `from` and `to` (hours, this computer's clock) */
export const ProactiveSettingSchema = z.object({
  on: z.boolean(),
  level: ProactiveLevel.default('normal'),
  from: z.number().int().min(0).max(23).default(9),
  to: z.number().int().min(1).max(24).default(22),
});
export type ProactiveSetting = z.infer<typeof ProactiveSettingSchema>;

/** something left open with the person, that the bot may come back to by itself */
export const OpenLoopSchema = z.object({
  id: Id,
  botId: Id,
  /** the chat it came from (its result goes back there) */
  threadId: Id,
  /** what is open, in the bot's words ("Find out whether Nano Banana 3 is on Treg") */
  what: z.string().min(1).max(400),
  /** why it matters to the person, or what they wanted from it */
  why: z.string().max(400).optional(),
  status: z.enum(['open', 'done', 'dropped']),
  /** when it is worth looking again */
  nextCheckAt: Timestamp,
  /** how many wakes looked at it without closing it */
  attempts: z.number().int().nonnegative(),
  /** the bot's last word on it (what it found, or why it gave up) */
  outcome: z.string().max(600).optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type OpenLoop = z.infer<typeof OpenLoopSchema>;

/** a loop not closed after this many looks is dropped (the person is told nothing: it simply stops) */
export const OPEN_LOOP_MAX_ATTEMPTS = 5;
/** open loops a bot keeps at most (the oldest go first) */
export const OPEN_LOOPS_MAX = 40;

export const ProactiveMethods = {
  /** the bot's open loops, for its settings (the newest first) */
  'proactive.loops': { params: z.object({ botId: Id }), result: z.object({ loops: z.array(OpenLoopSchema) }) },
  /** the person drops one of a bot's open loops */
  'proactive.dropLoop': { params: z.object({ id: Id }), result: z.object({ ok: z.literal(true) }) },
  /** the bot notes something left open it may come back to (`note_open_loop`) */
  'agent.loop.note': {
    params: z.object({ what: z.string().min(1).max(400), why: z.string().max(400).optional(), checkInHours: z.number().min(1).max(24 * 14).optional() }),
    result: z.object({ id: Id }),
  },
  /** the bot closes an open loop: done (with what it found) or dropped (`close_open_loop`) */
  'agent.loop.close': {
    params: z.object({ id: Id, status: z.enum(['done', 'dropped']).default('done'), outcome: z.string().max(600).optional() }),
    result: z.object({ ok: z.literal(true) }),
  },
  /** in a proactive wake: nothing worth telling the person now (`stay_quiet`); its reply then reaches nobody */
  'agent.proactive.quiet': { params: z.object({ reason: z.string().max(400).default('') }), result: z.object({ ok: z.literal(true) }) },
} as const;
