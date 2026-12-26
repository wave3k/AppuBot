/**
 * The trash (2026-12-26): a bot or a chat the person deletes is copied aside first, then deleted as before, so the rest
 * of the app needs to know nothing about it. It can be put back for 30 days, then it goes for good.
 *
 * `<dataDir>/trash/<entry>/`: `entry.json` (the records), `threads/` (the chats' files), `browser/` (the bot's browser
 * profile). A bot's workspace deleted with it waits in `<botsRoot>/.trash/<entry>`, on the same disk as where it was.
 * Only what the person deletes comes here (`bots.delete`, `threads.delete`): the app's own clean-ups don't.
 * Vault keys are not kept: a restored bot asks for them again.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { newId, type Bot, type Routine, type Thread, type TrashItem } from '@appubot/protocol';
import type { CoreCtx } from '../context';
import type { BotProactiveCopy } from './proactive';
import { errMsg, RpcError } from '../util';
import { readJson, writeFileAtomic } from '../store';
import { t } from '../i18n';

export const TRASH_KEEP_MS = 30 * 24 * 60 * 60_000;
const PURGE_EVERY_MS = 6 * 60 * 60_000;

interface Entry {
  id: string;
  kind: 'bot' | 'thread';
  deletedAt: number;
  name: string;
  botId: string;
  botName: string;
  /** the chats whose files are under `threads/` */
  threads: Thread[];
  bot?: Bot;
  routines?: Routine[];
  proactive?: BotProactiveCopy;
  groups?: { id: string; lead: boolean }[];
  /** where the bot's workspace waits, when it was deleted with the bot */
  workspaceAt?: string;
}

/** ids are our own (`newId`): anything else never reaches a path */
const ENTRY_ID = /^trash_[A-Za-z0-9_-]+$/;

export class TrashService {
  private dir: string;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private ctx: CoreCtx) {
    this.dir = join(ctx.paths.dataDir, 'trash');
  }

  start(): void {
    this.purgeExpired();
    this.timer = setInterval(() => this.purgeExpired(), PURGE_EVERY_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** `threads.delete`: an empty chat just goes, one with messages goes to the trash. */
  async deleteThread(id: string): Promise<{ ok: true }> {
    const thread = this.ctx.store.threads.get(id);
    if (!thread) return this.ctx.s.threads.delete(id);
    await this.ctx.s.chat.closeThread(id);
    if (!this.hasMessages(id)) return this.ctx.s.threads.delete(id);
    const bot = this.ctx.s.bots.get(thread.botId);
    const entry: Entry = {
      id: newId('trash'), kind: 'thread', deletedAt: Date.now(), name: thread.title,
      botId: thread.botId, botName: bot?.name ?? '', threads: [thread],
    };
    const at = this.path(entry.id);
    try {
      this.ctx.store.threads.copyTo(id, join(at, 'threads'));
      this.write(entry);
      return await this.ctx.s.threads.delete(id);
    } catch (e) {
      // still where it was: no half copy stays behind
      if (this.ctx.store.threads.get(id)) rmSync(at, { recursive: true, force: true });
      throw e;
    }
  }

  /** `bots.delete`: the bot, its chats, routines, groups, follow-ups and browser, all kept together. */
  async deleteBot(id: string, deleteWorkspace: boolean): Promise<{ ok: true }> {
    const bot = this.ctx.s.bots.require(id);
    const threads = this.ctx.store.threads.list().filter((x) => x.botId === id);
    for (const x of threads) await this.ctx.s.chat.closeThread(x.id);
    const entry: Entry = {
      id: newId('trash'), kind: 'bot', deletedAt: Date.now(), name: bot.name, botId: id, botName: bot.name, bot,
      threads: threads.filter((x) => this.hasMessages(x.id)),
      routines: this.ctx.s.routines.list().filter((r) => r.botId === id),
      proactive: this.ctx.s.proactive?.copyBot(id),
      groups: this.ctx.s.groups.list().filter((g) => g.botIds.includes(id)).map((g) => ({ id: g.id, lead: g.leadId === id })),
    };
    const at = this.path(entry.id);
    const profile = this.profile(id);
    try {
      for (const x of entry.threads) this.ctx.store.threads.copyTo(x.id, join(at, 'threads'));
      // the browser lets go of its profile before it moves
      await this.ctx.s.browsers?.close(id, false).catch(() => undefined);
      if (existsSync(profile)) { mkdirSync(at, { recursive: true }); renameSync(profile, join(at, 'browser')); }
      // only ever a folder of the bots' own root
      if (deleteWorkspace && bot.workspace.startsWith(this.ctx.paths.botsRoot + sep) && existsSync(bot.workspace)) {
        entry.workspaceAt = join(this.ctx.paths.botsRoot, '.trash', entry.id);
        mkdirSync(dirname(entry.workspaceAt), { recursive: true, mode: 0o700 });
        renameSync(bot.workspace, entry.workspaceAt);
      }
      this.write(entry);
      // the workspace has moved already: nothing left for the delete to remove
      return await this.ctx.s.bots.delete(id, false);
    } catch (e) {
      if (this.ctx.s.bots.get(id)) {
        if (entry.workspaceAt && existsSync(entry.workspaceAt)) renameSync(entry.workspaceAt, bot.workspace);
        if (existsSync(join(at, 'browser'))) renameSync(join(at, 'browser'), profile);
        rmSync(at, { recursive: true, force: true });
      }
      throw e;
    }
  }

  list(): { items: TrashItem[] } {
    const items = this.entries().map((e) => ({
      id: e.id, kind: e.kind, name: e.name, botName: e.botName, deletedAt: e.deletedAt, expiresAt: e.deletedAt + TRASH_KEEP_MS, chats: e.threads.length,
    }));
    return { items: items.sort((a, b) => b.deletedAt - a.deletedAt) };
  }

  restore(id: string): { ok: true; botId: string; threadId?: string } {
    const entry = this.read(id);
    if (!entry) throw new RpcError('not_found', t('main.trash.gone'));
    const from = join(this.path(id), 'threads');
    if (entry.kind === 'thread') {
      const thread = entry.threads[0]!;
      if (!this.ctx.s.bots.get(thread.botId)) throw new RpcError('conflict', t('main.trash.botFirst', { name: entry.botName }));
      this.putThread(thread, from);
      rmSync(this.path(id), { recursive: true, force: true });
      return { ok: true, botId: thread.botId, threadId: thread.id };
    }
    this.restoreBot(entry, from);
    rmSync(this.path(id), { recursive: true, force: true });
    return { ok: true, botId: entry.botId };
  }

  private restoreBot(entry: Entry, from: string): void {
    let bot = entry.bot!;
    if (this.ctx.s.bots.get(bot.id)) throw new RpcError('conflict', t('main.trash.gone'));
    if (entry.workspaceAt && existsSync(entry.workspaceAt)) {
      // a newer bot may have taken the folder's name since
      let to = bot.workspace;
      for (let n = 2; existsSync(to); n++) to = `${bot.workspace}-${n}`;
      mkdirSync(dirname(to), { recursive: true });
      renameSync(entry.workspaceAt, to);
      bot = { ...bot, workspace: to };
    }
    const kept = join(this.path(entry.id), 'browser');
    const profile = this.profile(bot.id);
    if (existsSync(kept) && !existsSync(profile)) { mkdirSync(dirname(profile), { recursive: true }); renameSync(kept, profile); }
    this.ctx.store.bots.update((l) => [...l, bot]);
    this.ctx.s.bots.scaffold(bot, false);
    this.ctx.bus.emit('bot.updated', bot);
    for (const thread of entry.threads) this.putThread(thread, from);
    for (const r of entry.routines ?? []) this.attempt('routine', () => this.ctx.s.routines.restore(r));
    if (entry.proactive) this.attempt('follow-ups', () => this.ctx.s.proactive?.restoreBot(bot.id, entry.proactive!));
    for (const g of entry.groups ?? []) this.attempt('group', () => this.ctx.s.groups.rejoin(g.id, bot.id, g.lead));
  }

  /** `trash.purge`: one entry for good, or all of them. */
  purge(id?: string): { ok: true } {
    if (id) this.remove(id);
    else for (const e of this.entries()) this.remove(e.id);
    return { ok: true };
  }

  private purgeExpired(): void {
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return; }
    for (const name of names) {
      if (!ENTRY_ID.test(name)) continue;
      // a folder with no entry (a delete cut short) goes by its own age
      let at = this.read(name)?.deletedAt;
      try { at ??= statSync(this.path(name)).mtimeMs; } catch { continue; }
      if (Date.now() - at > TRASH_KEEP_MS) this.remove(name);
    }
  }

  private remove(id: string): void {
    if (!ENTRY_ID.test(id)) return;
    try {
      rmSync(join(this.ctx.paths.botsRoot, '.trash', id), { recursive: true, force: true });
      rmSync(this.path(id), { recursive: true, force: true });
    } catch (e) { this.ctx.log.warn('trash: could not empty an entry', errMsg(e)); }
  }

  private putThread(thread: Thread, from: string): void {
    if (this.ctx.store.threads.get(thread.id)) return;
    const back: Thread = { ...thread, status: 'idle' };
    this.ctx.store.threads.restoreFrom(back, from);
    this.ctx.bus.emit('thread.updated', back);
  }

  /** one part that can't come back doesn't keep the rest in the trash */
  private attempt(what: string, fn: () => void): void {
    try { fn(); } catch (e) { this.ctx.log.warn(`trash: could not restore a ${what}`, errMsg(e)); }
  }

  private hasMessages(threadId: string): boolean {
    return this.ctx.store.threads.getMessages(threadId).length > 0 || this.ctx.store.threads.archiveRefs(threadId).length > 0;
  }

  private path(id: string): string { return join(this.dir, id); }
  private profile(botId: string): string { return join(this.ctx.paths.dataDir, 'browsers', 'profiles', botId); }

  private write(entry: Entry): void {
    mkdirSync(this.path(entry.id), { recursive: true, mode: 0o700 });
    writeFileAtomic(join(this.path(entry.id), 'entry.json'), JSON.stringify(entry), 0o600);
  }

  private read(id: string): Entry | undefined {
    if (!ENTRY_ID.test(id)) return undefined;
    try { return readJson<Entry>(join(this.path(id), 'entry.json')); } catch { return undefined; }
  }

  private entries(): Entry[] {
    let names: string[];
    try { names = readdirSync(this.dir); } catch { return []; }
    return names.flatMap((n) => this.read(n) ?? []);
  }
}
