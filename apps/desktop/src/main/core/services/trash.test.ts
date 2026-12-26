/** A deleted bot or chat goes to the trash, comes back whole, and leaves it for good when asked or after 30 days. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type Core } from '../app';
import { FakeRuntime } from '../testing/fakeRuntime';
import { silentLogger } from '../util';
import { TRASH_KEEP_MS } from './trash';

let core: Core;
let runtime: FakeRuntime;
let root: string;

const until = async (test: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!test()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); }
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'appubot-trash-'));
  core = createCore({
    paths: { dataDir: join(root, 'data'), botsRoot: join(root, 'bots'), filesDir: join(root, 'data', 'files'), logsDir: join(root, 'logs'), bridgePath: '/nonexistent/bridge.mjs' },
    runtime: (hooks) => (runtime = new FakeRuntime(hooks)),
    openExternal: () => undefined, openTerminal: () => undefined, nativeNotify: async () => ({ shown: true }),
    version: '0.0.0-test', hostName: 'Test Mac', log: silentLogger, validate: true, port: 0, quiet: true,
    computerBackends: () => [], helperTransport: () => null,
  });
  await core.start();
});

afterAll(async () => {
  await core.stop();
  rmSync(root, { recursive: true, force: true });
});

async function say(botId: string, text: string): Promise<string> {
  const threadId = core.services.threads.chatFor(botId).id;
  runtime.reply = () => 'Done.';
  core.services.chat.send({ threadId, text, attachments: [], images: [] }, 'desktop');
  await until(() => core.services.threads.messages(threadId).some((m) => m.role === 'agent' && m.status === 'complete') && !core.services.chat.hasWork(threadId));
  return threadId;
}

const words = (threadId: string) => JSON.stringify(core.services.threads.messages(threadId).map((m) => m.parts));

describe('trash', () => {
  it('keeps a deleted chat and puts it back with its messages', async () => {
    const bot = core.services.bots.list()[0]!;
    const threadId = await say(bot.id, 'Keep me');
    await core.services.trash.deleteThread(threadId);
    expect(core.services.threads.list({ limit: 1000 }).some((x) => x.id === threadId)).toBe(false);
    const [item] = core.services.trash.list().items;
    expect(item).toMatchObject({ kind: 'thread', botName: bot.name, chats: 1 });

    expect(core.services.trash.restore(item!.id)).toMatchObject({ botId: bot.id, threadId });
    expect(words(threadId)).toContain('Keep me');
    expect(core.services.trash.list().items).toEqual([]);
  });

  it('lets an empty chat go without keeping it', async () => {
    const bot = await core.services.bots.create({ name: 'Blank', providerId: 'claude-code' });
    const thread = core.services.threads.create({ botId: bot.id });
    await core.services.trash.deleteThread(thread.id);
    expect(core.services.trash.list().items).toEqual([]);
  });

  it('keeps a deleted bot with its chats, routines, group and files, and puts it all back', async () => {
    const bot = await core.services.bots.create({ name: 'Milo', providerId: 'claude-code' });
    const other = await core.services.bots.create({ name: 'Nora', providerId: 'claude-code' });
    const threadId = await say(bot.id, 'Remember the garden');
    writeFileSync(join(bot.workspace, 'note.txt'), 'kept');
    const profile = join(root, 'data', 'browsers', 'profiles', bot.id);
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'cookies'), 'signed-in');
    const routine = core.services.routines.create({ botId: bot.id, name: 'Water', prompt: 'Water the plants', schedule: '0 8 * * *', enabled: true });
    const group = core.services.groups.create({ name: 'Team', botIds: [bot.id, other.id], leadId: bot.id });

    await core.services.trash.deleteBot(bot.id, true);
    expect(core.services.bots.get(bot.id)).toBeUndefined();
    expect(core.services.routines.list().some((r) => r.id === routine.id)).toBe(false);
    expect(existsSync(bot.workspace)).toBe(false);
    expect(existsSync(profile)).toBe(false);
    const item = core.services.trash.list().items.find((x) => x.kind === 'bot')!;
    expect(item).toMatchObject({ name: 'Milo', chats: 1 });

    core.services.trash.restore(item.id);
    expect(core.services.bots.get(bot.id)).toMatchObject({ name: 'Milo' });
    expect(words(threadId)).toContain('Remember the garden');
    expect(core.services.routines.list().find((r) => r.id === routine.id)).toMatchObject({ name: 'Water' });
    expect(core.services.groups.require(group.id)).toMatchObject({ botIds: expect.arrayContaining([bot.id]), leadId: bot.id });
    expect(readFileSync(join(bot.workspace, 'note.txt'), 'utf8')).toBe('kept');
    expect(readFileSync(join(profile, 'cookies'), 'utf8')).toBe('signed-in');
  });

  it('asks for the bot first when a chat’s bot is gone', async () => {
    const bot = await core.services.bots.create({ name: 'Pip', providerId: 'claude-code' });
    const threadId = await say(bot.id, 'Orphan');
    await core.services.trash.deleteThread(threadId);
    await core.services.trash.deleteBot(bot.id, false);
    const chat = core.services.trash.list().items.find((x) => x.kind === 'thread' && x.botName === 'Pip')!;
    expect(() => core.services.trash.restore(chat.id)).toThrow(/Pip/);
  });

  it('empties an entry for good when asked, and on its own after 30 days', async () => {
    const before = core.services.trash.list().items;
    expect(before.length).toBeGreaterThan(1);
    core.services.trash.purge(before[0]!.id);
    expect(core.services.trash.list().items).toHaveLength(before.length - 1);
    // an id that isn't ours never reaches a path
    core.services.trash.purge('../threads');
    expect(existsSync(join(root, 'data', 'threads'))).toBe(true);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + TRASH_KEEP_MS + 60_000);
    core.services.trash.start();
    core.services.trash.stop();
    vi.useRealTimers();
    expect(core.services.trash.list().items).toEqual([]);
  });
});
