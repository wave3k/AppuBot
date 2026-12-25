/** An agent left idle for hours is closed to give its memory back, and the next message starts it again. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCore, type Core } from '../app';
import { FakeRuntime } from '../testing/fakeRuntime';
import { silentLogger } from '../util';

const H = 3600_000;
let core: Core;
let runtime: FakeRuntime;
let root: string;

const until = async (test: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!test()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); }
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'appubot-idle-'));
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

async function answered(providerId: string): Promise<string> {
  const bot = core.services.bots.list()[0]!;
  core.services.bots.update(bot.id, { providerId });
  runtime.sessions.clear();
  const threadId = core.services.threads.chatFor(bot.id).id;
  const before = core.services.threads.messages(threadId).filter((m) => m.role === 'agent' && m.status === 'complete').length;
  runtime.reply = () => 'Done.';
  core.services.chat.send({ threadId, text: 'Hello', attachments: [], images: [] }, 'desktop');
  await until(() => core.services.threads.messages(threadId).filter((m) => m.role === 'agent' && m.status === 'complete').length > before && !core.services.chat.hasWork(threadId));
  return runtime.listSessions().find((s) => s.providerId === providerId && s.state !== 'closed')!.id;
}

describe('idle agents', () => {
  it('closes one left alone for hours, and keeps Claude Code', async () => {
    const claude = await answered('claude-code');
    core.services.chat.closeIdleAgents(Date.now() + 5 * H);
    expect(runtime.getSession(claude)?.state).not.toBe('closed');

    const other = await answered('opencode');
    core.services.chat.closeIdleAgents(Date.now() + H);
    expect(runtime.getSession(other)).toBeTruthy();
    core.services.chat.closeIdleAgents(Date.now() + 3 * H);
    await until(() => !runtime.getSession(other) || runtime.getSession(other)!.state === 'closed');
  });
});
