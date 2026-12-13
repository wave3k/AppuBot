/**
 * A chat's history for a client that reads picture links (`IMAGE_LINKS_FEATURE`, 2026-12-13): its messages' big
 * pictures go as links to files of them (made once), small ones and the thread itself stay as they are.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@appubot/protocol';
import { createCore, type Core } from '../app';
import { FakeRuntime } from '../testing/fakeRuntime';
import { silentLogger } from '../util';

let root: string;
let core: Core;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'appubot-served-'));
  core = createCore({
    paths: { dataDir: join(root, 'data'), botsRoot: join(root, 'bots'), filesDir: join(root, 'data', 'files'), logsDir: join(root, 'logs'), bridgePath: '/nonexistent/bridge.mjs' },
    runtime: (hooks) => new FakeRuntime(hooks), openExternal: () => undefined, openTerminal: () => undefined, nativeNotify: () => undefined,
    version: '2026.1213.1', hostName: 'test', log: silentLogger, quiet: true, computerBackends: () => [], helperTransport: () => null,
  });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('pictures as links', () => {
  it('sends a big picture as a link to its file, once, and keeps the thread whole', () => {
    const bot = core.services.bots.create({ name: 'Pics', providerId: 'claude-code' } as Parameters<typeof core.services.bots.create>[0]);
    const thread = core.services.threads.chatFor(bot.id);
    const big = Buffer.alloc(20_000, 7).toString('base64');
    const now = Date.now();
    const msg: Message = { id: 'msg_pic1', threadId: thread.id, role: 'user', parts: [{ type: 'text', text: 'look' }, { type: 'image', mimeType: 'image/png', data: big }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }], status: 'complete', via: 'desktop', createdAt: now, updatedAt: now };
    core.services.threads.addMessage(msg);
    const [served] = core.services.threads.served(core.services.threads.messages(thread.id));
    const pic = served!.parts[1] as { type: 'image'; url?: string; data?: string };
    expect(pic.data).toBeUndefined();
    expect(pic.url).toMatch(/^\/files\/file_t[0-9a-f]{24}$/);
    expect(served!.parts[2]).toEqual({ type: 'image', mimeType: 'image/png', data: 'AAAA' });
    // the file has the picture's bytes; the thread keeps its own copy
    const rec = core.services.files.getRecord(pic.url!.slice('/files/'.length))!;
    expect(readFileSync(rec.storedPath).equals(Buffer.from(big, 'base64'))).toBe(true);
    expect((core.services.threads.messages(thread.id)[0]!.parts[1] as { data?: string }).data).toBe(big);
    // the same link the next time
    expect((core.services.threads.served(core.services.threads.messages(thread.id))[0]!.parts[1] as { url?: string }).url).toBe(pic.url);
  });
});
