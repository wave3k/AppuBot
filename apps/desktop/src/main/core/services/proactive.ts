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
import { join } from 'node:path';
import { OPEN_LOOP_MAX_ATTEMPTS, OPEN_LOOPS_MAX, PROACTIVE_LEVELS, currentChat, ecoActive, newId, type Bot, type OpenLoop } from '@appubot/protocol';
import { renderProactivePrompt } from '@appubot/chat-core';
import type { CoreCtx } from '../context';
import { JsonFile } from '../store';
import { errMsg, notFound, RpcError } from '../util';
import { t } from '../i18n';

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

interface BotState { day: string; count: number; lastWakeAt?: number; lastPostAt?: number; unanswered: number }
interface ProactiveFile { loops: OpenLoop[]; bots: Record<string, BotState> }

const dayOf = (now: number): string => new Date(now).toDateString();

/** whether `now` is within the bot's waking hours (from..to, this computer's clock; to < from runs over midnight) */
export function inHours(from: number, to: number, now: number): boolean {
  const h = new Date(now).getHours();
  return from < to ? h >= from && h < to : h >= from || h < to;
}

/** how long a loop waits after a look that didn't close it */
export const backoffMs = (attempts: number): number => Math.min(72 * 3600_000, 6 * 3600_000 * 2 ** Math.max(0, attempts - 1));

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

  note(by: { botId: string; threadId: string }, p: { what: string; why?: string; checkInHours?: number }, now = Date.now()): { id: string } {
    const what = p.what.trim();
    if (!what) throw new RpcError('invalid_params', 'Say what is left open.');
    const loop: OpenLoop = {
      id: newId('loop'), botId: by.botId, threadId: by.threadId, what: what.slice(0, 400), ...(p.why?.trim() ? { why: p.why.trim().slice(0, 400) } : {}),
      status: 'open', nextCheckAt: now + (p.checkInHours ? p.checkInHours * 3600_000 : FIRST_CHECK_MS), attempts: 0, createdAt: now, updatedAt: now,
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
  forgetBot(botId: string): void {
    this.edit((f) => {
      const { [botId]: _gone, ...bots } = f.bots;
      return { loops: f.loops.filter((l) => l.botId !== botId), bots };
    });
  }

  private edit(fn: (f: ProactiveFile) => ProactiveFile): void {
    this.file.set(fn(this.file.get()));
  }

  private state(botId: string, now: number): BotState {
    const s = this.file.get().bots[botId];
    if (!s || s.day !== dayOf(now)) return { day: dayOf(now), count: 0, unanswered: s?.unanswered ?? 0, ...(s?.lastWakeAt ? { lastWakeAt: s.lastWakeAt } : {}), ...(s?.lastPostAt ? { lastPostAt: s.lastPostAt } : {}) };
    return s;
  }

  private setState(botId: string, s: BotState): void {
    this.edit((f) => ({ ...f, bots: { ...f.bots, [botId]: s } }));
  }

  /* ------------------------------------------------------------ waking */

  /** Looks for one bot to wake now and wakes it (one at a time). Exposed for tests. */
  async tick(now = Date.now()): Promise<string | null> {
    if (this.waking || this.ctx.s.appUpdate?.stopped || !this.ctx.s.system.cloudWorking()) return null;
    for (const bot of this.ctx.s.bots.list()) {
      const wake = this.wakeFor(bot, now);
      if (!wake) continue;
      this.waking = true;
      try { await this.wake(bot, wake.threadId, now); } catch (e) {
        this.ctx.log.warn(`proactive: waking ${bot.name} failed`, errMsg(e));
      } finally { this.waking = false; }
      return bot.id;
    }
    return null;
  }

  /** Whether `bot` should wake now, and in which chat: every guard of the header. */
  wakeFor(bot: Bot, now: number): { threadId: string } | null {
    const p = bot.proactive;
    if (!p?.on) return null;
    const level = PROACTIVE_LEVELS[p.level] ?? PROACTIVE_LEVELS.normal;
    if (!inHours(p.from, p.to, now)) return null;
    const thread = currentChat(this.ctx.s.threads.conversationThreads(bot.id), bot.id);
    if (!thread || thread.status === 'error') return null;
    const chat = this.ctx.s.chat;
    if (chat.hasWork(thread.id) || chat.isHiddenTurn(thread.id)) return null;
    const st = this.state(bot.id, now);
    if (st.count >= level.perDay) return null;
    if (st.lastWakeAt && now - st.lastWakeAt < level.idleMs) return null;
    const recent = this.ctx.s.threads.messages(thread.id, { limit: 40 });
    const last = recent.at(-1)?.createdAt ?? 0;
    if (last && now - last < level.idleMs) return null;
    // the person wrote after its last message: it may speak again
    const lastUser = [...recent].reverse().find((m) => m.role === 'user' && m.via !== 'routine')?.createdAt ?? 0;
    if (st.unanswered && st.lastPostAt && lastUser > st.lastPostAt) { st.unanswered = 0; this.setState(bot.id, st); }
    if (st.unanswered >= UNANSWERED_MAX) return null;
    if (this.planNearlyUsed(bot) || ecoActive(bot, now).on) return null;
    const due = this.loops(bot.id).some((l) => l.status === 'open' && l.nextCheckAt <= now);
    const newTalk = lastUser > (st.lastWakeAt ?? 0);
    return due || newTalk ? { threadId: thread.id } : null;
  }

  private planNearlyUsed(bot: Bot): boolean {
    try {
      return this.ctx.s.limits.list('').some((l) => l.providerId === bot.providerId && l.windows.some((w) => w.status === 'rejected' || w.usedPercent >= LIMIT_PERCENT));
    } catch { return false; }
  }

  private async wake(bot: Bot, threadId: string, now: number): Promise<void> {
    const level = PROACTIVE_LEVELS[bot.proactive!.level] ?? PROACTIVE_LEVELS.normal;
    const st = this.state(bot.id, now);
    const open = this.loops(bot.id).filter((l) => l.status === 'open');
    const due = open.filter((l) => l.nextCheckAt <= now).sort((a, b) => a.createdAt - b.createdAt).slice(0, 5);
    const lastUser = [...this.ctx.s.threads.messages(threadId, { limit: 40 })].reverse().find((m) => m.role === 'user' && m.via !== 'routine')?.createdAt ?? 0;
    const prompt = renderProactivePrompt({
      now: new Date(now).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
      due, later: open.filter((l) => !due.includes(l)).slice(0, 15), newTalk: lastUser > (st.lastWakeAt ?? 0), wakesLeft: Math.max(0, level.perDay - st.count - 1),
    }, now);
    this.setState(bot.id, { ...st, count: st.count + 1, lastWakeAt: now });
    this.ctx.log.info(`proactive: waking ${bot.name} (${due.length} loop(s) due)`);
    const out = await this.ctx.s.chat.proactiveTurn(threadId, prompt, WAKE_MS);
    // the loops it looked at and left open wait longer; too many looks and they go
    const later = Date.now();
    const looked = new Set(due.map((l) => l.id));
    this.edit((f) => ({
      ...f,
      loops: f.loops.map((l) => {
        if (!looked.has(l.id) || l.status !== 'open') return l;
        const attempts = l.attempts + 1;
        return attempts >= OPEN_LOOP_MAX_ATTEMPTS
          ? { ...l, attempts, status: 'dropped' as const, outcome: l.outcome ?? `Not settled after ${attempts} looks.`, updatedAt: later }
          : { ...l, attempts, nextCheckAt: later + backoffMs(attempts), updatedAt: later };
      }),
    }));
    if (!out || out.quiet || !out.text) {
      this.ctx.log.info(`proactive: ${bot.name} stayed quiet`);
      return;
    }
    this.post(bot, threadId, out.text, due[0]?.what);
  }

  /** its message in the chat, marked as its own initiative, unread and notified like a reply */
  private post(bot: Bot, threadId: string, text: string, reason?: string): void {
    const now = Date.now();
    const id = newId('msg');
    this.ctx.s.threads.addMessage({ id, threadId, role: 'agent', parts: [{ type: 'text', text }], status: 'complete', via: 'system', proactive: reason ? { reason: reason.slice(0, 400) } : {}, createdAt: now, updatedAt: now });
    this.ctx.s.threads.noteUnread(threadId, id);
    const st = this.state(bot.id, now);
    this.setState(bot.id, { ...st, lastPostAt: now, unanswered: st.unanswered + 1 });
    const body = text.replace(/\s+/g, ' ').slice(0, 200);
    this.ctx.s.notifications.notify({
      title: t('notify.proactive.title', { name: bot.name }), body, threadId, level: 'info',
      push: { kind: 'done', botId: bot.id, botName: bot.name, text: body },
    });
  }
}
