/**
 * Proactive bots (2026-12-11, phase 1; protocol proactive.ts). A bot the person turned proactive wakes by itself in its
 * current chat once that chat has been quiet long enough (its level's spell), when there is something to look at: an
 * open loop due, or talk since its last wake. The wake is a turn nobody sees (ChatService.proactiveTurn): the bot does
 * what can be undone, keeps its open loops current, and either ends with `stay_quiet` (nothing reaches the person) or
 * writes one message, posted in the chat marked as its own initiative, with a notification.
 *
 * Guards: its waking hours, its level's wakes a day, a quiet spell since the chat's last message and since its own last
 * wake, no work in the chat, nothing while its agent's plan is nearly used up (80%) or in eco mode, and after two of its
 * messages in a row went unanswered it waits for the person to write. A loop looked at without being closed waits
 * longer each time and is dropped after OPEN_LOOP_MAX_ATTEMPTS looks. One wake at a time on the computer.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { OPEN_LOOP_MAX_ATTEMPTS, activeHoursOf, activeHoursSpan, OPEN_LOOPS_MAX, PROACTIVE_LEVELS, PROACTIVE_MESSAGES_MAX, PROACTIVE_WAKES_KEPT, WATCHES_MAX, currentChat, ecoActive, newId, type Bot, type OpenLoop, type ProactiveVerdict, type ProactiveWake, type Watch, type WakeKind } from '@appubot/protocol';
import { isQuietReply, renderProactivePrompt, splitProactiveReply } from '@appubot/chat-core';
import type { CoreCtx } from '../context';
import { JsonFile } from '../store';
import { errMsg, isPersonMessage, notFound, RpcError } from '../util';
import { isReadTool } from './wakeRules';
import { t } from '../i18n';

export { isReadTool };

const FILE = 'proactive.json';
/** how often the computer looks for a bot to wake */
export const PROACTIVE_TICK_MS = 5 * 60_000;
/** a wake is given up after this long */
const WAKE_MS = 10 * 60_000;
/** a new loop is first looked at this long after it was noted, unless the bot said */
const FIRST_CHECK_MS = 3 * 3600_000;
/** its agent's plan used this much: no wakes until it resets */
const LIMIT_PERCENT = 80;
/** its messages in a row the person didn't answer, before it waits for them */
const UNANSWERED_MAX = 2;
/** …and how long it waits (unless the person reads its chat or writes) before it may try once more */
const UNANSWERED_RETRY_MS = 36 * 3600_000;
/** looking around by itself never waits longer than this, however often it found nothing */
const EXPLORE_MAX_MS = 48 * 3600_000;
/** the days the person's hours are learned from when there is no count yet, and how fast older days fade */
const HOURS_LOOKBACK_DAYS = 28;
const HOURS_DAILY_FADE = 0.97;

interface BotState {
  day: string; count: number; lastWakeAt?: number; lastPostAt?: number; unanswered: number;
  /** its last wake that looked around by itself (nothing due) */
  lastExploreAt?: number;
  /** such wakes in a row that found nothing: each one doubles the wait before the next */
  silentLooks?: number;
  /** after a "not useful", no wake before this */
  coolUntil?: number;
  /** the person's last words on its messages of its own accord, newest first (read with each wake) */
  feedback?: string[];
  /** wakes today for something a watch saw (their own cap, `WATCH_WAKES_PER_DAY`) */
  events?: number;
  /** the day its summary of the day was written, and how often it was tried today */
  digestDay?: string;
  digestTries?: number;
}
/** what a watch saw that is new, waiting for the bot's next wake */
interface PendingEvent { watchId: string; what: string; why?: string; items: string; at: number }
/** everything kept for one bot, as the trash keeps it */
export interface BotProactiveCopy { loops: OpenLoop[]; watches: Watch[]; state?: BotState; wakes?: ProactiveWake[]; pending?: PendingEvent[] }
interface ProactiveFile {
  loops: OpenLoop[]; bots: Record<string, BotState>; wakes?: Record<string, ProactiveWake[]>;
  watches?: Watch[]; pending?: Record<string, PendingEvent[]>;
  /** how often the person wrote in each hour of the day (this computer's clock), older days counting less */
  hours?: number[]; hoursDay?: string;
}

/** a scheduled wake still leaves the chat this long after its last message */
const SCHEDULED_GAP_MS = 10 * 60_000;
/** the person's words on its messages it keeps */
const FEEDBACK_KEPT = 5;
/** wakes a day for what its watches saw (apart from its level's wakes) */
const WATCH_WAKES_PER_DAY = 6;
/** tries a day at its summary of the day */
const DIGEST_TRIES = 3;
/** how long a self-set time waits after a wake that didn't run */
const FAILED_RETRY_MS = 30 * 60_000;
/** watches run in one tick at most (the others wait for the next) */
const WATCH_RUNS_PER_TICK = 4;
/** a watch that failed this many times in a row stops */
const WATCH_FAILURES_MAX = 3;
/** ids a watch remembers */
const WATCH_SEEN_KEPT = 400;
/** news waiting per bot */
const PENDING_KEPT = 10;

const ID_KEYS = ['id', 'messageId', 'message_id', 'threadId', 'thread_id', 'eventId', 'event_id', 'uid', 'uuid', 'sha', 'key', 'number', 'url', 'link'];
const SHOW_KEYS = ['subject', 'from', 'sender', 'title', 'summary', 'name', 'snippet', 'preview', 'messageText', 'body', 'start', 'date', 'due', 'status', 'amount', 'total', 'html_url', 'url'];
/** fields that change on every run, left out of a fingerprint */
const VOLATILE = /(^|_)(log|time|timestamp|request|duration|execution|took|elapsed|session|nonce|etag)(_|$|id)/i;

const parseJson = (text: string): unknown => {
  try { return JSON.parse(text); } catch {
    const i = text.indexOf('{');
    if (i < 0) return undefined;
    try { return JSON.parse(text.slice(i)); } catch { return undefined; }
  }
};

/**
 * What an app tool's answer holds, as items: each object in a list that has an id (a message, an event, an issue),
 * with a short line of what it says; none when the answer has no list (then it is compared whole: `fingerprint`).
 */
export function watchItems(text: string): { id: string; line: string }[] {
  const out = new Map<string, string>();
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v) {
        if (x && typeof x === 'object' && !Array.isArray(x)) {
          const o = x as Record<string, unknown>;
          const k = ID_KEYS.find((key) => typeof o[key] === 'string' || typeof o[key] === 'number');
          if (k) {
            const shown = SHOW_KEYS.filter((key) => o[key] !== undefined && o[key] !== null && o[key] !== '').map((key) => `${key}: ${typeof o[key] === 'string' ? (o[key] as string) : JSON.stringify(o[key])}`);
            out.set(`${k}:${String(o[k])}`, (shown.length ? shown.join(' | ') : JSON.stringify(o)).replace(/\s+/g, ' ').slice(0, 300));
          }
        }
        walk(x, depth + 1);
      }
      return;
    }
    for (const x of Object.values(v as Record<string, unknown>)) walk(x, depth + 1);
  };
  walk(parseJson(text), 0);
  return [...out].map(([id, line]) => ({ id, line }));
}

/** one fingerprint of an answer without a list, its fields that change on every run left out */
export function fingerprint(text: string): string {
  const strip = (v: unknown): unknown => Array.isArray(v) ? v.map(strip)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !VOLATILE.test(k)).map(([k, x]) => [k, strip(x)])) : v;
  const json = parseJson(text);
  return `#${createHash('sha256').update(json === undefined ? text : JSON.stringify(strip(json))).digest('hex').slice(0, 16)}`;
}

const dayOf = (now: number): string => new Date(now).toDateString();

/** what a watch remembers: the ids of past answers, and all of this one's however many they are */
const keepSeen = (before: string[], now: string[]): string[] => {
  const current = new Set(now);
  return [...before.filter((id) => !current.has(id)), ...current].slice(-Math.max(WATCH_SEEN_KEPT, current.size));
};


/** whether `now` is within the bot's waking hours (from..to, this computer's clock; to < from runs over midnight) */
export function inHours(from: number, to: number, now: number): boolean {
  const h = new Date(now).getHours();
  return from < to ? h >= from && h < to : h >= from || h < to;
}

/** how long a loop waits after a look that didn't close it */
export const backoffMs = (attempts: number): number => Math.min(72 * 3600_000, 6 * 3600_000 * 2 ** Math.max(0, attempts - 1));

/** the looks in a row that found nothing, forgotten once the person has written since the last one */
const silentSince = (st: BotState, lastUser: number): number => (lastUser > (st.lastExploreAt ?? 0) ? 0 : st.silentLooks ?? 0);

export class ProactiveService {
  private file: JsonFile<ProactiveFile>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private waking = false;

  constructor(private ctx: CoreCtx) {
    this.file = new JsonFile<ProactiveFile>(join(ctx.paths.dataDir, FILE), () => ({ loops: [], bots: {} }), 300, ctx.log);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), PROACTIVE_TICK_MS);
    this.timer.unref?.();
  }

  shutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.file.flush();
  }

  /* ------------------------------------------------------------ open loops */

  loops(botId: string): OpenLoop[] {
    return this.file.get().loops.filter((l) => l.botId === botId).sort((a, b) => b.createdAt - a.createdAt);
  }

  note(by: { botId: string; threadId: string }, p: { what: string; why?: string; checkInHours?: number; scheduled?: boolean }, now = Date.now()): { id: string } {
    const what = p.what.trim();
    if (!what) throw new RpcError('invalid_params', 'Say what is left open.');
    const loop: OpenLoop = {
      id: newId('loop'), botId: by.botId, threadId: by.threadId, what: what.slice(0, 400), ...(p.why?.trim() ? { why: p.why.trim().slice(0, 400) } : {}),
      status: 'open', nextCheckAt: now + (p.checkInHours ? p.checkInHours * 3600_000 : FIRST_CHECK_MS), attempts: 0, ...(p.scheduled ? { scheduled: true } : {}), createdAt: now, updatedAt: now,
    };
    this.edit((f) => {
      const mine = f.loops.filter((l) => l.botId === by.botId && l.status === 'open');
      // the oldest open ones go past the cap; settled ones are kept only a while (a week) for the record
      const drop = new Set(mine.length >= OPEN_LOOPS_MAX ? mine.sort((a, b) => a.createdAt - b.createdAt).slice(0, mine.length - OPEN_LOOPS_MAX + 1).map((l) => l.id) : []);
      const keep = f.loops.filter((l) => !drop.has(l.id) && (l.status === 'open' || now - l.updatedAt < 7 * 86400_000));
      return { ...f, loops: [...keep, loop] };
    });
    return { id: loop.id };
  }

  /** the bot asks to be woken at a time of its own (`schedule_wake`): a loop due then, that may wake it sooner after talk */
  schedule(by: { botId: string; threadId: string }, p: { inHours: number; what: string; why?: string }, now = Date.now()): { id: string; at: number } {
    const { id } = this.note(by, { what: p.what, ...(p.why ? { why: p.why } : {}), checkInHours: p.inHours, scheduled: true }, now);
    return { id, at: now + p.inHours * 3600_000 };
  }

  /** what its last wakes came to, the newest first */
  activity(botId: string): ProactiveWake[] {
    return [...(this.file.get().wakes?.[botId] ?? [])].reverse();
  }

  private record(botId: string, w: ProactiveWake): void {
    this.edit((f) => ({ ...f, wakes: { ...f.wakes, [botId]: [...(f.wakes?.[botId] ?? []), w].slice(-PROACTIVE_WAKES_KEPT) } }));
  }

  /**
   * The person's word on a message the bot wrote of its own accord. Useful: it may speak again (its unanswered count and
   * any wait go). Not useful: no wake for twice its spell, and it hears of it at its next wakes. Stop: the loops it
   * followed up on are dropped. The message keeps the word, so the chat shows it.
   */
  feedback(p: { threadId: string; messageId: string; verdict: ProactiveVerdict }, now = Date.now()): { ok: true } {
    const thread = this.ctx.s.threads.get(p.threadId);
    const msg = this.ctx.s.threads.findMessage(p.threadId, p.messageId);
    if (!thread || !msg?.proactive) throw notFound('message', p.messageId);
    const bot = this.ctx.s.bots.get(thread.botId);
    msg.proactive = { ...msg.proactive, feedback: p.verdict };
    msg.updatedAt = now;
    this.ctx.s.threads.touchMessage(p.threadId);
    this.ctx.bus.emit('message.created', structuredClone(msg));
    if (!bot) return { ok: true };
    const level = PROACTIVE_LEVELS[bot.proactive?.level ?? 'normal'] ?? PROACTIVE_LEVELS.normal;
    const said = msg.parts.map((x) => (x.type === 'text' ? x.text : '')).join(' ').replace(/\s+/g, ' ').slice(0, 140);
    const st = this.state(bot.id, now);
    const word = p.verdict === 'useful' ? 'useful' : p.verdict === 'not_useful' ? 'not useful' : 'stop following this up';
    const feedback = [`${word}: "${said}"`, ...(st.feedback ?? [])].slice(0, FEEDBACK_KEPT);
    if (p.verdict === 'useful') this.setState(bot.id, { ...st, unanswered: 0, silentLooks: 0, coolUntil: undefined, feedback });
    else if (p.verdict === 'not_useful') this.setState(bot.id, { ...st, coolUntil: now + 2 * level.idleMs, feedback });
    else {
      this.setState(bot.id, { ...st, unanswered: 0, feedback });
      for (const id of msg.proactive.loopIds ?? []) {
        if (this.file.get().loops.some((l) => l.id === id && l.status === 'open')) this.close(bot.id, { id, status: 'dropped', outcome: 'The person asked to stop following it up.' }, now);
      }
    }
    return { ok: true };
  }

  close(botId: string, p: { id: string; status: 'done' | 'dropped'; outcome?: string }, now = Date.now()): { ok: true } {
    const loop = this.file.get().loops.find((l) => l.id === p.id && l.botId === botId);
    if (!loop) throw notFound('open loop', p.id);
    this.edit((f) => ({ ...f, loops: f.loops.map((l) => (l.id === p.id ? { ...l, status: p.status, ...(p.outcome?.trim() ? { outcome: p.outcome.trim().slice(0, 600) } : {}), updatedAt: now } : l)) }));
    return { ok: true };
  }

  /** the person drops a loop from the bot's settings */
  drop(id: string): { ok: true } {
    const loop = this.file.get().loops.find((l) => l.id === id);
    if (!loop) throw notFound('open loop', id);
    return this.close(loop.botId, { id, status: 'dropped' });
  }

  /** a bot that is gone takes its loops and state along */
  copyBot(botId: string): BotProactiveCopy {
    const f = this.file.get();
    return {
      loops: f.loops.filter((l) => l.botId === botId), watches: (f.watches ?? []).filter((w) => w.botId === botId),
      state: f.bots[botId], wakes: f.wakes?.[botId], pending: f.pending?.[botId],
    };
  }

  restoreBot(botId: string, copy: BotProactiveCopy): void {
    this.edit((f) => ({
      ...f,
      loops: [...f.loops, ...copy.loops],
      watches: [...(f.watches ?? []), ...copy.watches],
      bots: copy.state ? { ...f.bots, [botId]: copy.state } : f.bots,
      wakes: copy.wakes ? { ...f.wakes, [botId]: copy.wakes } : f.wakes,
      pending: copy.pending ? { ...f.pending, [botId]: copy.pending } : f.pending,
    }));
  }

  forgetBot(botId: string): void {
    this.edit((f) => {
      const { [botId]: _gone, ...bots } = f.bots;
      const { [botId]: _w, ...wakes } = f.wakes ?? {};
      const { [botId]: _p, ...pending } = f.pending ?? {};
      return { loops: f.loops.filter((l) => l.botId !== botId), bots, wakes, watches: (f.watches ?? []).filter((w) => w.botId !== botId), pending };
    });
  }

  /* ------------------------------------------------------------ watches (phase 3) */

  watches(botId: string): Watch[] {
    return (this.file.get().watches ?? []).filter((w) => w.botId === botId).sort((a, b) => b.createdAt - a.createdAt);
  }

  /** what a watch's tool answers now (`agent.apps.execute` for the bot: only its apps) */
  private async runTool(bot: Bot, w: Pick<Watch, 'tool' | 'arguments' | 'account'>): Promise<string> {
    const apps = this.ctx.s.composioFor(this.ctx.s.logins.scopeOfBot(bot));
    const r = await apps.execute(bot.id, { tools: [{ tool_slug: w.tool, arguments: w.arguments, ...(w.account ? { account: w.account } : {}) }] });
    if (r.isError) throw new Error(r.text.replace(/\s+/g, ' ').slice(0, 300));
    return r.text;
  }

  /** the bot sets up a watch (`watch_app`): its tool runs now once, and what it holds is what is already there */
  async addWatch(by: { botId: string; threadId: string }, p: { what: string; why?: string; tool_slug: string; arguments: Record<string, unknown>; account?: string; everyMinutes: number }, now = Date.now()): Promise<{ id: string; items: number }> {
    const bot = this.ctx.s.bots.get(by.botId);
    if (!bot) throw notFound('bot', by.botId);
    const tool = p.tool_slug.trim().toUpperCase();
    if (!isReadTool(tool)) throw new RpcError('invalid_params', `${tool} doesn't only read: a watch runs a tool that reads (FETCH, LIST, GET, SEARCH…), never one that sends or changes anything.`);
    const mine = this.watches(bot.id).filter((w) => w.status === 'on');
    if (mine.length >= WATCHES_MAX) throw new RpcError('invalid_params', `You already watch ${mine.length} things, the most there can be: stop one first (stop_watch).`);
    const text = await this.runTool(bot, { tool, arguments: p.arguments, ...(p.account ? { account: p.account } : {}) }).catch((e) => {
      throw new RpcError('invalid_params', `The tool didn't answer: ${errMsg(e)}. Check its arguments with the apps tools, then try again.`);
    });
    const items = watchItems(text);
    const watch: Watch = {
      id: newId('watch'), botId: bot.id, threadId: by.threadId, what: p.what.trim().slice(0, 300), ...(p.why?.trim() ? { why: p.why.trim().slice(0, 400) } : {}),
      tool, arguments: p.arguments, ...(p.account ? { account: p.account } : {}), everyMin: Math.max(15, Math.min(24 * 60, Math.round(p.everyMinutes))),
      seen: items.length ? keepSeen([], items.map((i) => i.id)) : [fingerprint(text)],
      nextCheckAt: now + p.everyMinutes * 60_000, lastCheckAt: now, fired: 0, status: 'on', createdAt: now,
    };
    this.edit((f) => ({ ...f, watches: [...(f.watches ?? []).filter((w) => w.status === 'on' || now - w.createdAt < 7 * 86400_000), watch] }));
    return { id: watch.id, items: items.length };
  }

  stopWatch(botId: string, id: string): { ok: true } {
    const w = (this.file.get().watches ?? []).find((x) => x.id === id && x.botId === botId);
    if (!w) throw notFound('watch', id);
    this.edit((f) => ({ ...f, watches: (f.watches ?? []).map((x) => (x.id === id ? { ...x, status: 'stopped' as const } : x)), pending: { ...f.pending, [botId]: (f.pending?.[botId] ?? []).filter((e) => e.watchId !== id) } }));
    return { ok: true };
  }

  /** the person stops a watch from the bot's settings or the Journal */
  dropWatch(id: string): { ok: true } {
    const w = (this.file.get().watches ?? []).find((x) => x.id === id);
    if (!w) throw notFound('watch', id);
    return this.stopWatch(w.botId, id);
  }

  /** Runs the watches that are due (a few each tick): what is new waits for the bot's next wake. Exposed for tests. */
  async checkWatches(now = Date.now()): Promise<void> {
    const due = (this.file.get().watches ?? []).filter((w) => w.status === 'on' && w.nextCheckAt <= now).sort((a, b) => a.nextCheckAt - b.nextCheckAt).slice(0, WATCH_RUNS_PER_TICK);
    for (const w of due) {
      const bot = this.ctx.s.bots.get(w.botId);
      if (!bot?.proactive?.on) { this.patchWatch(w.id, { nextCheckAt: now + w.everyMin * 60_000 }); continue; }
      // set up before the list of words that change something grew
      if (!isReadTool(w.tool)) { this.patchWatch(w.id, { status: 'stopped', error: `${w.tool} doesn't only read` }); continue; }
      let text: string;
      try { text = await this.runTool(bot, w); } catch (e) {
        const failures = (w.failures ?? 0) + 1;
        this.patchWatch(w.id, { error: errMsg(e).slice(0, 300), failures, lastCheckAt: now, nextCheckAt: now + w.everyMin * 60_000, ...(failures >= WATCH_FAILURES_MAX ? { status: 'stopped' as const } : {}) });
        this.ctx.log.info(`proactive: ${bot.name}'s watch "${w.what}" failed${failures >= WATCH_FAILURES_MAX ? ' again; stopped' : ''}`, errMsg(e));
        continue;
      }
      const items = watchItems(text);
      const seen = new Set(w.seen);
      // a watch over a list that answers with none of its items has nothing new, and forgets nothing
      const emptied = !items.length && w.seen.some((id) => !id.startsWith('#'));
      const fresh = items.length ? items.filter((i) => !seen.has(i.id)) : emptied || seen.has(fingerprint(text)) ? [] : [{ id: fingerprint(text), line: text.replace(/\s+/g, ' ').slice(0, 1200) }];
      const nextSeen = items.length ? keepSeen(w.seen, items.map((i) => i.id)) : emptied ? w.seen : [fingerprint(text)];
      this.patchWatch(w.id, { seen: nextSeen, lastCheckAt: now, nextCheckAt: now + w.everyMin * 60_000, error: undefined, failures: 0, ...(fresh.length ? { fired: w.fired + 1, lastFiredAt: now } : {}) });
      if (!fresh.length) continue;
      const lines = fresh.slice(0, 8).map((i) => `  • ${i.line}`).join('\n') + (fresh.length > 8 ? `\n  …and ${fresh.length - 8} more` : '');
      this.ctx.log.info(`proactive: ${bot.name}'s watch "${w.what}" saw ${fresh.length} new item(s)`);
      this.edit((f) => ({ ...f, pending: { ...f.pending, [w.botId]: [...(f.pending?.[w.botId] ?? []), { watchId: w.id, what: w.what, ...(w.why ? { why: w.why } : {}), items: lines, at: now }].slice(-PENDING_KEPT) } }));
    }
  }

  private patchWatch(id: string, patch: Partial<Watch>): void {
    this.edit((f) => ({ ...f, watches: (f.watches ?? []).map((w) => (w.id === id ? { ...w, ...patch } : w)) }));
  }

  private edit(fn: (f: ProactiveFile) => ProactiveFile): void {
    this.file.set(fn(this.file.get()));
  }

  private state(botId: string, now: number): BotState {
    const s = this.file.get().bots[botId];
    // a new day: its count starts again, everything else carries over (its wait after a "not useful", what it was told)
    if (!s) return { day: dayOf(now), count: 0, unanswered: 0 };
    if (s.day !== dayOf(now)) return { ...s, day: dayOf(now), count: 0, events: 0, digestTries: 0 };
    return s;
  }

  private setState(botId: string, s: BotState): void {
    this.edit((f) => ({ ...f, bots: { ...f.bots, [botId]: s } }));
  }

  /* ------------------------------------------------------- the person's hours */

  /** the counts, with older days faded and (the first time) the last weeks' messages counted in */
  private hourCounts(now: number): number[] {
    const f = this.file.get();
    let hours = f.hours;
    if (!hours) {
      hours = new Array<number>(24).fill(0);
      try {
        const since = now - HOURS_LOOKBACK_DAYS * 86400_000;
        for (const th of this.ctx.store.threads.list()) {
          if (th.updatedAt < since) continue;
          for (const m of this.ctx.store.threads.getMessages(th.id)) {
            if (m.createdAt >= since && isPersonMessage(m)) hours[new Date(m.createdAt).getHours()]! += 1;
          }
        }
      } catch (e) { this.ctx.log.warn('proactive: counting the person\'s hours failed', errMsg(e)); }
      this.edit((x) => ({ ...x, hours, hoursDay: dayOf(now) }));
      return hours;
    }
    const today = dayOf(now);
    if (f.hoursDay !== today) {
      const days = Math.max(1, Math.min(30, Math.round((new Date(today).getTime() - new Date(f.hoursDay ?? today).getTime()) / 86400_000)));
      hours = hours.map((c) => c * HOURS_DAILY_FADE ** days);
      this.edit((x) => ({ ...x, hours, hoursDay: today }));
    }
    return hours;
  }

  /** the person wrote (ThreadsService): that hour counts toward when they are active */
  noticePerson(at = Date.now()): void {
    const hours = [...this.hourCounts(at)];
    hours[new Date(at).getHours()]! += 1;
    this.edit((x) => ({ ...x, hours }));
  }

  /** the person opened a bot's chat: its messages were seen, so it need not wait for an answer to speak again */
  noticeRead(threadId: string): void {
    const thread = this.ctx.s.threads.get(threadId);
    const st = thread ? this.file.get().bots[thread.botId] : undefined;
    if (thread && st?.unanswered) this.setState(thread.botId, { ...st, unanswered: 0 });
  }

  /** forget when the person is about (they start from the hours each bot was given until it learns them again) */
  forgetHours(): void {
    this.edit((f) => { const { hoursDay: _d, ...rest } = f; return { ...rest, hours: new Array<number>(24).fill(0) }; });
  }

  /** the hours the bots wake in when they follow the person: null until enough of their messages are known */
  activeHours(now = Date.now()): { from: number; to: number } | null {
    const a = activeHoursOf(this.hourCounts(now));
    return a ? activeHoursSpan(a) : null;
  }

  /** whether `bot` may wake at this hour: the person's own active hours once known, else the hours it was given */
  private awake(p: { from: number; to: number; auto?: boolean }, now: number): boolean {
    if (p.auto !== false) {
      const a = activeHoursOf(this.hourCounts(now));
      if (a) return a[new Date(now).getHours()]!;
    }
    return inHours(p.from, p.to, now);
  }

  /* ------------------------------------------------------------ waking */

  /** Looks for one bot to wake now and wakes it (one at a time). Exposed for tests. */
  async tick(now = Date.now()): Promise<string | null> {
    if (this.waking || this.ctx.s.appUpdate?.stopped || !this.ctx.s.system.cloudWorking()) return null;
    this.waking = true;
    try { await this.checkWatches(now); } catch (e) { this.ctx.log.warn('proactive: checking watches failed', errMsg(e)); } finally { this.waking = false; }
    for (const bot of this.ctx.s.bots.list()) {
      const wake = this.wakeFor(bot, now);
      if (!wake) continue;
      this.waking = true;
      try { await this.wake(bot, wake.threadId, now, wake.kind ?? (wake.explore ? 'explore' : undefined)); } catch (e) {
        this.ctx.log.warn(`proactive: waking ${bot.name} failed`, errMsg(e));
      } finally { this.waking = false; }
      return bot.id;
    }
    return null;
  }

  /** Whether `bot` should wake now, and in which chat: every guard of the header. */
  wakeFor(bot: Bot, now: number): { threadId: string; explore?: boolean; kind?: 'watch' | 'digest' } | null {
    const p = bot.proactive;
    if (!p?.on) return null;
    const level = PROACTIVE_LEVELS[p.level] ?? PROACTIVE_LEVELS.normal;
    const today = this.state(bot.id, now);
    const digestDue = p.digest !== undefined && new Date(now).getHours() >= p.digest && today.digestDay !== dayOf(now) && (today.digestTries ?? 0) < DIGEST_TRIES;
    if (!digestDue && !this.awake(p, now)) return null;
    const thread = currentChat(this.ctx.s.threads.conversationThreads(bot.id), bot.id);
    if (!thread || thread.status === 'error') return null;
    const chat = this.ctx.s.chat;
    if (chat.hasWork(thread.id) || chat.isHiddenTurn(thread.id)) return null;
    const st = this.state(bot.id, now);
    const recent = this.ctx.s.threads.messages(thread.id, { limit: 40 });
    // the person wrote after its last message: it may speak again
    const lastUser = [...recent].reverse().find((m) => m.role === 'user' && m.via !== 'routine')?.createdAt ?? 0;
    if (st.unanswered && st.lastPostAt && lastUser > st.lastPostAt) { st.unanswered = 0; this.setState(bot.id, st); }
    // it has waited long enough for an answer: one more try, then it waits again
    if (st.unanswered >= UNANSWERED_MAX && st.lastPostAt && now - st.lastPostAt >= UNANSWERED_RETRY_MS) { st.unanswered = UNANSWERED_MAX - 1; this.setState(bot.id, st); }
    // no wake of any kind while it waits for an answer, its plan is nearly used up or it is in eco mode
    if (st.unanswered >= UNANSWERED_MAX || this.planNearlyUsed(bot) || ecoActive(bot, now).on) return null;
    // its summary of the day and what its watches saw come when they are due, the chat quiet for a moment at least
    // (not its level's wakes; news waits for its waking hours, within its own cap)
    const lastAt = this.ctx.s.threads.messages(thread.id, { limit: 1 }).at(-1)?.createdAt ?? 0;
    if (!lastAt || now - lastAt >= SCHEDULED_GAP_MS) {
      if (digestDue) return { threadId: thread.id, kind: 'digest' };
      if (this.file.get().pending?.[bot.id]?.length && this.awake(p, now) && (st.events ?? 0) < WATCH_WAKES_PER_DAY) return { threadId: thread.id, kind: 'watch' };
    }
    if (!this.awake(p, now)) return null;
    if (st.count >= level.perDay) return null;
    if (st.coolUntil && now < st.coolUntil) return null;
    const last = recent.at(-1)?.createdAt ?? 0;
    // a time the bot set itself (`schedule_wake`) wakes it then, the chat quiet for a moment at least
    const scheduled = this.loops(bot.id).some((l) => l.status === 'open' && l.scheduled && l.nextCheckAt <= now);
    if (scheduled ? last && now - last < SCHEDULED_GAP_MS : (st.lastWakeAt && now - st.lastWakeAt < level.idleMs) || (last && now - last < level.idleMs)) return null;
    const due = this.loops(bot.id).some((l) => l.status === 'open' && l.nextCheckAt <= now);
    const newTalk = lastUser > (st.lastWakeAt ?? 0);
    if (due || newTalk) return { threadId: thread.id };
    // nothing to follow up: now and then it looks around by itself (mail, calendar, work) for something worth telling,
    // less and less often while that finds nothing
    const wait = Math.min(EXPLORE_MAX_MS, level.exploreMs * 2 ** silentSince(st, lastUser));
    return !st.lastExploreAt || now - st.lastExploreAt >= wait ? { threadId: thread.id, explore: true } : null;
  }

  /** what the bot is told of when the person is about: their usual hours and when they last wrote */
  private aboutPerson(now: number, lastUser: number): string {
    const hours = this.activeHours(now);
    const h = (n: number) => `${String(n % 24).padStart(2, '0')}:00`;
    const usual = hours ? `usually active between ${h(hours.from)} and ${h(hours.to)}` : 'their usual hours are not known yet';
    const last = lastUser ? `last wrote to you ${Math.max(0, Math.round((now - lastUser) / 3600_000))} h ago` : 'has not written to you yet';
    return `${usual}; ${last}.`;
  }

  private planNearlyUsed(bot: Bot): boolean {
    try {
      return this.ctx.s.limits.list('').some((l) => l.providerId === bot.providerId && l.windows.some((w) => w.status === 'rejected' || w.usedPercent >= LIMIT_PERCENT));
    } catch { return false; }
  }

  private async wake(bot: Bot, threadId: string, now: number, how?: 'explore' | 'watch' | 'digest'): Promise<void> {
    const level = PROACTIVE_LEVELS[bot.proactive!.level] ?? PROACTIVE_LEVELS.normal;
    const st = this.state(bot.id, now);
    const explore = how === 'explore';
    const open = this.loops(bot.id).filter((l) => l.status === 'open');
    const due = open.filter((l) => l.nextCheckAt <= now).sort((a, b) => a.createdAt - b.createdAt).slice(0, 5);
    // what its watches saw goes with this wake, whatever woke it
    const events = this.file.get().pending?.[bot.id] ?? [];
    const kind: WakeKind = how === 'digest' ? 'digest' : how === 'watch' ? 'watch' : explore ? 'explore' : due.some((l) => l.scheduled) ? 'scheduled' : 'followup';
    const watching = this.watches(bot.id).filter((w) => w.status === 'on').map((w) => ({ id: w.id, what: w.what }));
    const lastUser = [...this.ctx.s.threads.messages(threadId, { limit: 40 })].reverse().find((m) => m.role === 'user' && m.via !== 'routine')?.createdAt ?? 0;
    const prompt = renderProactivePrompt({
      now: new Date(now).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
      due, later: open.filter((l) => !due.includes(l)).slice(0, 15), newTalk: lastUser > (st.lastWakeAt ?? 0), wakesLeft: Math.max(0, level.perDay - st.count - 1),
      ...(st.feedback?.length ? { feedback: st.feedback } : {}),
      ...(explore ? { explore: true } : {}),
      ...(events.length ? { events: events.map((e) => ({ id: e.watchId, what: e.what, ...(e.why ? { why: e.why } : {}), items: e.items })) } : {}),
      ...(kind === 'digest' ? { digest: true } : {}),
      ...(watching.length ? { watching } : {}),
      about: this.aboutPerson(now, lastUser),
    }, now);
    // a summary of the day and news are not its level's wakes
    const counts = kind === 'digest' ? { digestTries: (st.digestTries ?? 0) + 1 } : kind === 'watch' ? { events: (st.events ?? 0) + 1 } : { count: st.count + 1, lastWakeAt: now };
    const silent = silentSince(st, lastUser);
    this.setState(bot.id, { ...st, ...counts, ...(explore ? { lastExploreAt: now, silentLooks: silent } : {}) });
    this.ctx.log.info(`proactive: waking ${bot.name} (${kind}, ${due.length} loop(s) due${events.length ? `, ${events.length} watch news` : ''})`);
    let out = await this.ctx.s.chat.proactiveTurn(threadId, prompt, WAKE_MS);
    // its tools went missing: its agent starts again with them and it has its wake once more (2026-12-12)
    if (out?.toolsLost) {
      this.ctx.log.info(`proactive: ${bot.name}'s tools were down; trying again with them`);
      out = await this.ctx.s.chat.proactiveTurn(threadId, prompt, WAKE_MS);
    }
    // only a wake that ran settles what it was given: else the news waits for the next one, the summary of the day is
    // tried again, and the loops keep their looks
    const ran = !!out && !out.toolsLost;
    if (ran && events.length) this.edit((f) => ({ ...f, pending: { ...f.pending, [bot.id]: (f.pending?.[bot.id] ?? []).filter((e) => !events.includes(e)) } }));
    if (ran && kind === 'digest') this.setState(bot.id, { ...this.state(bot.id, now), digestDay: dayOf(now) });
    // the loops it looked at and left open wait longer; too many looks and they go
    const later = Date.now();
    const looked = new Set(ran ? due.map((l) => l.id) : []);
    const missed = new Set(ran ? [] : due.filter((l) => l.scheduled).map((l) => l.id));
    this.edit((f) => ({
      ...f,
      loops: f.loops.map((l) => {
        if (missed.has(l.id) && l.status === 'open') return { ...l, nextCheckAt: later + FAILED_RETRY_MS };
        if (!looked.has(l.id) || l.status !== 'open') return l;
        const attempts = l.attempts + 1;
        return attempts >= OPEN_LOOP_MAX_ATTEMPTS
          ? { ...l, attempts, status: 'dropped' as const, outcome: l.outcome ?? `Not settled after ${attempts} looks.`, updatedAt: later }
          : { ...l, attempts, nextCheckAt: later + backoffMs(attempts), updatedAt: later };
      }),
    }));
    // stay_quiet, or a reply that is no message (the quiet word, an aside, "nothing new"), or tools that were down
    const base = { at: now, threadId, kind, ms: Math.max(0, Date.now() - now), due: [...events.map((e) => e.what), ...due.map((l) => l.what)] };
    if (!out) { const why = this.ctx.s.chat.proactiveError(threadId); this.record(bot.id, { ...base, outcome: 'failed', ...(why ? { note: why.slice(0, 400) } : {}) }); return; }
    if (out.toolsLost) { this.record(bot.id, { ...base, outcome: 'tools' }); this.ctx.log.info(`proactive: ${bot.name}'s tools were down`); return; }
    const found = out.quiet ? [] : splitProactiveReply(out.text, PROACTIVE_MESSAGES_MAX);
    if (!found.length || isQuietReply(out.text)) {
      this.record(bot.id, { ...base, outcome: 'quiet', ...(out.quietReason ? { note: out.quietReason.slice(0, 400) } : {}) });
      if (explore) this.setState(bot.id, { ...this.state(bot.id, now), silentLooks: silent + 1 });
      this.ctx.log.info(`proactive: ${bot.name} stayed quiet`);
      return;
    }
    this.record(bot.id, { ...base, outcome: 'posted', note: found.map((x) => x.replace(/\s+/g, ' ')).join(' · ').slice(0, 400) });
    this.post(bot, threadId, kind === 'digest' ? found.slice(0, 1) : found, events[0]?.what ?? due[0]?.what, due.map((l) => l.id));
    // it had something to say: it looks around at its usual pace again (a summary asked for says nothing of that)
    if (kind !== 'digest') this.setState(bot.id, { ...this.state(bot.id, now), silentLooks: 0 });
  }

  /** its message in the chat, marked as its own initiative, unread and notified like a reply */
  /** its messages in the chat (one per finding; the first carries what it followed up on), one notification for them all */
  private post(bot: Bot, threadId: string, texts: string[], reason?: string, loopIds: string[] = []): void {
    const now = Date.now();
    let first = '';
    texts.forEach((text, i) => {
      const id = newId('msg');
      // one millisecond apart, so they keep their order
      const at = now + i;
      const tag = i === 0 ? { ...(reason ? { reason: reason.slice(0, 400) } : {}), ...(loopIds.length ? { loopIds } : {}) } : {};
      this.ctx.s.threads.addMessage({ id, threadId, role: 'agent', parts: [{ type: 'text', text }], status: 'complete', via: 'system', proactive: tag, createdAt: at, updatedAt: at });
      if (i === 0) { first = id; this.ctx.s.threads.noteUnread(threadId, id); }
    });
    if (!first) return;
    const st = this.state(bot.id, now);
    this.setState(bot.id, { ...st, lastPostAt: now, unanswered: st.unanswered + 1 });
    const body = `${texts[0]!.replace(/\s+/g, ' ').slice(0, 180)}${texts.length > 1 ? ` (+${texts.length - 1})` : ''}`;
    this.ctx.s.notifications.notify({
      title: t('notify.proactive.title', { name: bot.name }), body, threadId, level: 'info',
      push: { kind: 'done', botId: bot.id, botName: bot.name, text: body },
    });
  }
}
