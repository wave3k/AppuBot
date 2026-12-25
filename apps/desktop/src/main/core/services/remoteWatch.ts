/**
 * The person's own other computers (self-hosted), heard from while another one is on screen (2026-12-05): a bot on a
 * server that finishes, asks or needs an approval raises a notification here, and the tray lists those bots with what
 * they are doing. One connection per paired computer, over the same end-to-end channel the window uses; it reconnects
 * by itself. The person's own desktop only (never a server or a cloud computer).
 */
import { WebSocket } from 'ws';
import { fromBase64Url, selfHostedTarget, type Bot, type EventPayload, type Thread } from '@appubot/protocol';
import { GatewayClient, cloudDirectUrl, directSession, pathOfUrl } from '@appubot/client';
import type { CoreCtx } from '../context';
import { errMsg } from '../util';

const RETRY_INCOMPATIBLE_MS = 10 * 60_000;

export type RemoteBotState = 'working' | 'needs-you' | null;
export interface RemoteComputerState {
  id: string;
  name: string;
  up: boolean;
  bots: { id: string; name: string; state: RemoteBotState; lastAt: number }[];
}

interface Watched {
  name: string;
  client: GatewayClient;
  /** what it was connected with: pairing again makes another */
  sig: string;
  up: boolean;
  bots: Map<string, Bot>;
  threads: Map<string, Thread>;
  /** open approval requests: id → thread */
  asks: Map<string, string>;
  /** replies its bots sent since the person last looked at it */
  unread: number;
}

export class RemoteWatchService {
  private watched = new Map<string, Watched>();
  private off: (() => void) | null = null;
  private listeners = new Set<() => void>();
  private started = false;

  constructor(private ctx: CoreCtx) {}

  start(): void {
    if (this.started || this.ctx.deps.cloud || this.ctx.deps.selfHosted) return;
    this.started = true;
    this.off = this.ctx.bus.on(({ event }) => { if (event === 'selfHosted.updated') this.sync(); });
    this.sync();
  }

  stop(): void {
    this.started = false;
    this.off?.();
    this.off = null;
    for (const w of this.watched.values()) w.client.close();
    this.watched.clear();
  }

  /** called when what `list()` says changed */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }

  list(): RemoteComputerState[] {
    return [...this.watched].map(([id, w]) => {
      const waiting = new Set(w.asks.values());
      const bots = [...w.bots.values()].map((b) => {
        let state: RemoteBotState = null;
        let lastAt = 0;
        for (const t of w.threads.values()) {
          if (t.botId !== b.id) continue;
          lastAt = Math.max(lastAt, t.lastActiveAt ?? t.createdAt);
          if (t.status === 'waiting' || waiting.has(t.id)) state = 'needs-you';
          else if (t.status === 'running' && state !== 'needs-you') state = 'working';
        }
        return { id: b.id, name: b.name, state, lastAt };
      }).sort((a, b) => b.lastAt - a.lastAt);
      return { id, name: w.name, up: w.up, bots };
    });
  }

  /** a connection for each paired computer, none for the removed ones */
  private sync(): void {
    const paired = this.ctx.s.selfHosted.list().computers;
    const ids = new Set(paired.map((c) => c.id));
    for (const [id, w] of this.watched) {
      if (ids.has(id)) continue;
      w.client.close();
      this.watched.delete(id);
    }
    for (const c of paired) {
      const have = this.watched.get(c.id);
      if (have) {
        have.name = c.name;
        if (have.sig === this.signature(c.id)) continue;
        have.client.close();
        this.watched.delete(c.id);
      }
      try { this.watch(c.id, c.name); } catch (e) { this.ctx.log.warn(`remote watch: ${c.name} failed`, errMsg(e)); }
    }
    this.changed();
  }

  private signature(id: string): string {
    const c = this.ctx.s.selfHosted.connection(id);
    return c ? `${c.publicUrl}\n${c.key}\n${c.token}` : '';
  }

  private watch(id: string, name: string): void {
    const c = this.ctx.s.selfHosted.connection(id);
    const macKey = c ? fromBase64Url(c.key) : null;
    if (!c || !macKey || macKey.length !== 32) return;
    const session = () => directSession({ url: cloudDirectUrl(c.publicUrl), macKey, WebSocketImpl: WebSocket, log: (...a) => this.ctx.log.debug('remote watch', a.map(String).join(' ')) });
    const client = new GatewayClient({
      baseUrl: c.publicUrl,
      token: c.token,
      device: { id: c.deviceId, name: this.ctx.deps.hostName.slice(0, 80) || 'My computer', platform: 'desktop', appVersion: this.ctx.deps.version },
      connectTimeoutMs: 30_000,
      openSocket: (u) => session().openSocket(pathOfUrl(u)),
      log: (...a: unknown[]) => this.ctx.log.debug('remote watch', a.map(String).join(' ')),
    });
    const w: Watched = { name, client, sig: this.signature(id), up: false, bots: new Map(), threads: new Map(), asks: new Map(), unread: 0 };
    this.watched.set(id, w);
    client.onState((state) => {
      const up = state === 'connected';
      if (up && client.snapshot) {
        w.bots = new Map(client.snapshot.bots.map((b) => [b.id, b]));
        w.threads = new Map(client.snapshot.threads.map((t) => [t.id, t]));
        w.asks = new Map(client.snapshot.pendingPermissions.map((p) => [p.id, p.threadId]));
      }
      // refused (removed there: pairing again reconnects): no point trying again
      if (state === 'unauthorized' || state === 'incompatible') client.close();
      // a version apart ends with one of the two updating, so it is tried again later
      if (state === 'incompatible') {
        setTimeout(() => { if (this.started && this.watched.get(id) === w) { this.watched.delete(id); this.sync(); } }, RETRY_INCOMPATIBLE_MS).unref?.();
      }
      if (up !== w.up) { w.up = up; this.ctx.log.info(`remote watch: ${w.name} ${up ? 'connected' : `not connected (${state})`}`); this.changed(); }
    });
    client.on('bot.updated', (b: EventPayload<'bot.updated'>) => { w.bots.set(b.id, b); this.changed(); });
    client.on('bot.deleted', (p: EventPayload<'bot.deleted'>) => { w.bots.delete(p.id); this.changed(); });
    client.on('thread.updated', (t: EventPayload<'thread.updated'>) => {
      const had = w.threads.get(t.id);
      w.threads.set(t.id, t);
      if (had?.status !== t.status) this.changed();
    });
    client.on('thread.deleted', (p: EventPayload<'thread.deleted'>) => { w.threads.delete(p.id); this.changed(); });
    client.on('permission.requested', (p: EventPayload<'permission.requested'>) => { w.asks.set(p.id, p.threadId); this.changed(); });
    client.on('permission.resolved', (p: EventPayload<'permission.resolved'>) => { w.asks.delete(p.id); this.changed(); });
    client.on('notification', (n: EventPayload<'notification'>) => { this.ctx.log.info(`remote watch: a notice from ${w.name}: ${n.title}`); this.notice(id, w.name, n); });
    // a reply of one of its bots (a routine's run too): one more to read there, unless the window shows that computer
    client.on('message.completed', (m: EventPayload<'message.completed'>) => {
      if (m.status !== 'complete' || m.nothingNew) return;
      const t = w.threads.get(m.threadId);
      if (t?.source === 'group') return;
      w.unread += 1;
      this.ctx.bus.emit('selfHosted.unread', { id: selfHostedTarget(id), count: w.unread });
      this.changed();
    });
    client.connect();
  }

  /** Replies waiting on each computer (`self:<id>` → count). */
  unread(): Record<string, number> {
    return Object.fromEntries([...this.watched].filter(([, w]) => w.unread > 0).map(([id, w]) => [selfHostedTarget(id), w.unread]));
  }

  /** The person opened that computer: nothing waits there any more. */
  seen(id: string): { ok: true } {
    const w = this.watched.get(id);
    if (w?.unread) {
      w.unread = 0;
      this.ctx.bus.emit('selfHosted.unread', { id: selfHostedTarget(id), count: 0 });
      this.changed();
    }
    return { ok: true };
  }

  /** A notice from `id`: the system's notification here, or, with the app in front, a toast in it. */
  private notice(id: string, name: string, n: EventPayload<'notification'>): void {
    if (!this.ctx.s.settings.get().notifications.desktop) return;
    const computerId = selfHostedTarget(id);
    if (this.ctx.deps.isAppFocused?.()) {
      this.ctx.bus.emit('selfHosted.notice', { computerId, computerName: name, title: n.title, body: n.body, level: n.level, ...(n.threadId ? { threadId: n.threadId } : {}), id: n.id });
      return;
    }
    try {
      void Promise.resolve(this.ctx.deps.nativeNotify(`${n.title} · ${name}`, n.body, () => this.ctx.deps.showApp?.(n.threadId, computerId)))
        .catch((e) => this.ctx.log.warn('remote notification failed', errMsg(e)));
    } catch (e) {
      this.ctx.log.warn('remote notification failed', errMsg(e));
    }
  }
}
