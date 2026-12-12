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

/**
 * `exploreMs`: with nothing due and no talk since, how long between two wakes where it looks around by itself (the
 * person's mail, calendar, work) for something they would want to know (2026-12-11).
 */
export const PROACTIVE_LEVELS: Record<ProactiveLevel, { idleMs: number; perDay: number; exploreMs: number }> = {
  quiet: { idleMs: 6 * 3600_000, perDay: 2, exploreMs: 12 * 3600_000 },
  normal: { idleMs: 3 * 3600_000, perDay: 4, exploreMs: 6 * 3600_000 },
  active: { idleMs: 90 * 60_000, perDay: 8, exploreMs: 3 * 3600_000 },
};

/** a bot's proactive setting: off when absent; it wakes only between `from` and `to` (hours, this computer's clock) */
export const ProactiveSettingSchema = z.object({
  on: z.boolean(),
  level: ProactiveLevel.default('normal'),
  from: z.number().int().min(0).max(23).default(9),
  to: z.number().int().min(1).max(24).default(22),
  /**
   * the hour of its summary of the day (phase 3, 2026-12-12): what it followed, what is coming, what needs the person;
   * none when absent. Not one of its level's wakes, and outside its waking hours too.
   */
  digest: z.number().int().min(0).max(23).optional(),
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
  /** the bot set the time itself (`schedule_wake`): it wakes then even if the chat was busy not long before */
  scheduled: z.boolean().optional(),
  /** the bot's last word on it (what it found, or why it gave up) */
  outcome: z.string().max(600).optional(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type OpenLoop = z.infer<typeof OpenLoopSchema>;

/** the most messages one wake may post (its findings, most important first) */
export const PROACTIVE_MESSAGES_MAX = 3;

/** a loop not closed after this many looks is dropped (the person is told nothing: it simply stops) */
export const OPEN_LOOP_MAX_ATTEMPTS = 5;
/** open loops a bot keeps at most (the oldest go first) */
export const OPEN_LOOPS_MAX = 40;

/**
 * Something the bot asked AppuBot to watch (phase 3, 2026-12-12; `watch_app`): one of its apps' read tools (new mail
 * from someone, events coming up, new issues), run by AppuBot every so often without the model. What it returns is
 * compared with what it returned before, and only something new wakes the bot, with what is new.
 */
export const WatchSchema = z.object({
  id: Id,
  botId: Id,
  threadId: Id,
  /** what it watches for, in the bot's words ("A new invoice from Cloudflare") */
  what: z.string().min(1).max(300),
  /** why the person wants to know */
  why: z.string().max(400).optional(),
  /** the app tool AppuBot runs (a read: FETCH, LIST, GET, SEARCH…) and its arguments */
  tool: z.string().min(1).max(120),
  arguments: z.record(z.string(), z.unknown()),
  account: z.string().optional(),
  /** how often it is run */
  everyMin: z.number().int().min(15).max(24 * 60),
  /** the items seen so far (their ids, or one fingerprint of the whole answer) */
  seen: z.array(z.string()),
  nextCheckAt: Timestamp,
  lastCheckAt: Timestamp.optional(),
  /** how many times something new woke the bot, and the last time */
  fired: z.number().int().nonnegative(),
  lastFiredAt: Timestamp.optional(),
  /** the last run failed (the bot hears of it; three in a row and the watch stops) */
  error: z.string().max(300).optional(),
  failures: z.number().int().nonnegative().optional(),
  status: z.enum(['on', 'stopped']),
  createdAt: Timestamp,
});
export type Watch = z.infer<typeof WatchSchema>;
/** watches a bot keeps at most */
export const WATCHES_MAX = 12;

/** what woke the bot: talk since or loops due, a time it set itself, a look around, a watch that saw something new, its summary of the day */
export const WakeKind = z.enum(['followup', 'scheduled', 'explore', 'watch', 'digest']);
export type WakeKind = z.infer<typeof WakeKind>;

/** what one wake came to, for the bot's activity in its settings (the newest first) */
export const ProactiveWakeSchema = z.object({
  at: Timestamp,
  threadId: Id,
  /** what woke it (absent on wakes before phase 3) */
  kind: WakeKind.optional(),
  /** how long the wake took */
  ms: z.number().int().nonnegative().optional(),
  /** the open loops it was woken for (their words), or the watch that saw something new */
  due: z.array(z.string()),
  /** quiet: nothing worth telling; posted: it wrote; tools: its tools were down; failed: the wake didn't run */
  outcome: z.enum(['quiet', 'posted', 'tools', 'failed']),
  /** why it stayed quiet (its stay_quiet), or the start of what it wrote */
  note: z.string().max(400).optional(),
});
export type ProactiveWake = z.infer<typeof ProactiveWakeSchema>;
/** wakes kept per bot */
export const PROACTIVE_WAKES_KEPT = 30;

/** the person's word on a message the bot wrote of its own accord */
export const ProactiveVerdict = z.enum(['useful', 'not_useful', 'stop']);
export type ProactiveVerdict = z.infer<typeof ProactiveVerdict>;

export const ProactiveMethods = {
  /** what the bot's last wakes came to */
  'proactive.activity': { params: z.object({ botId: Id }), result: z.object({ wakes: z.array(ProactiveWakeSchema) }) },
  /**
   * The person's word on a message the bot wrote of its own accord: useful (it may carry on so), not useful (it waits
   * longer before its next wake, and hears of it), stop (the loops it followed up on are dropped).
   */
  'proactive.feedback': { params: z.object({ threadId: Id, messageId: Id, verdict: ProactiveVerdict }), result: z.object({ ok: z.literal(true) }) },
  /** the bot's watches, for its settings and the Journal */
  'proactive.watches': { params: z.object({ botId: Id }), result: z.object({ watches: z.array(WatchSchema) }) },
  /** the person stops one of a bot's watches */
  'proactive.dropWatch': { params: z.object({ id: Id }), result: z.object({ ok: z.literal(true) }) },
  /**
   * The bot asks AppuBot to watch one of its apps' read tools (`watch_app`): run now once (what it returns is what is
   * already there), then every `everyMinutes`; something new wakes it.
   */
  'agent.watch.add': {
    params: z.object({
      what: z.string().min(1).max(300), why: z.string().max(400).optional(),
      tool_slug: z.string().min(1).max(120), arguments: z.record(z.string(), z.unknown()).default({}), account: z.string().optional(),
      everyMinutes: z.number().int().min(15).max(24 * 60).default(60),
    }),
    result: z.object({ id: Id, items: z.number().int().nonnegative() }),
  },
  /** the bot stops one of its watches (`stop_watch`) */
  'agent.watch.stop': { params: z.object({ id: Id }), result: z.object({ ok: z.literal(true) }) },
  /** the bot asks to be woken at a time of its own (`schedule_wake`), to look at something then */
  'agent.proactive.schedule': {
    params: z.object({ inHours: z.number().min(0.25).max(24 * 14), what: z.string().min(1).max(400), why: z.string().max(400).optional() }),
    result: z.object({ id: Id, at: Timestamp }),
  },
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
