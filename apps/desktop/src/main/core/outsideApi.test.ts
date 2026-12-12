/**
 * The bots reached from outside the app (outsideRoutes.ts, services/outsideApi.ts): a bot's key, the MCP mode's key,
 * where they count from, and what the API does and refuses.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATH, type Bot } from '@appubot/protocol';
import { createCore, type Core } from './app';
import { checkRole } from './handlers';
import { FakeRuntime } from './testing/fakeRuntime';
import { MCP_ACCESS_FILE } from './services/outsideApi';
import { silentLogger } from './util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createOutsideServer } from '@appubot/mcp-bridge/src/outsideServer';

let core: Core;
let runtime: FakeRuntime;
let root: string;
let base: string;
let ada: Bot;
let ben: Bot;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'appubot-api-'));
  core = createCore({
    paths: { dataDir: join(root, 'data'), botsRoot: join(root, 'bots'), filesDir: join(root, 'data', 'files'), logsDir: join(root, 'logs'), bridgePath: join(root, 'bridge', 'bridge.mjs') },
    runtime: (hooks) => (runtime = new FakeRuntime(hooks)),
    openExternal: () => undefined, openTerminal: () => undefined, nativeNotify: () => undefined,
    version: '0.0.0-test', hostName: 'test-mac', log: silentLogger, validate: true, port: 0, host: '127.0.0.1', quiet: true,
    computerBackends: () => [], helperTransport: () => null,
  });
  await core.start();
  await core.services.providers.refresh();
  base = `http://127.0.0.1:${core.gateway.port}${API_PATH}`;
  ada = core.services.bots.create({ name: 'Ada', providerId: 'claude-code', job: 'Writes' });
  ben = core.services.bots.create({ name: 'Ben', providerId: 'claude-code' });
});

afterAll(async () => {
  await core.stop();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  runtime.reply = (text) => (text.includes('ping') ? `pong from ${text.includes('Ada') ? 'Ada' : 'a bot'}` : undefined);
});

const call = (path: string, key: string | undefined, init: RequestInit = {}) =>
  fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...(init.headers ?? {}) } });
const send = (key: string | undefined, body: Record<string, unknown>) => call('/messages', key, { method: 'POST', body: JSON.stringify(body) });

describe('a bot key', () => {
  it('opens nothing until one is made, and its bot alone once it is', async () => {
    expect((await send(undefined, { text: 'ping' })).status).toBe(401);
    expect((await send('abk_nothing', { text: 'ping' })).status).toBe(401);
    const { key, status } = core.services.api.createKey(ada.id);
    expect(key.startsWith('abk_')).toBe(true);
    expect(status.keys).toEqual([expect.objectContaining({ botId: ada.id, hint: `abk_…${key.slice(-4)}` })]);
    // the key itself is never kept, only its hash
    expect(readFileSync(join(root, 'data', 'api.json'), 'utf8')).not.toContain(key);

    const res = await send(key, { text: 'ping, Ada' });
    expect(res.status).toBe(200);
    const out = await res.json() as { bot: { id: string }; chat: string; message: string; status: string; reply: string };
    expect(out).toMatchObject({ bot: { id: ada.id, name: 'Ada' }, status: 'complete', reply: 'pong from Ada' });
    expect(core.services.threads.findMessage(out.chat, out.message)?.status).toBe('complete');

    const bots = await (await call('/bots', key)).json() as { bots: { id: string }[] };
    expect(bots.bots.map((b) => b.id)).toEqual([ada.id]);
    const other = await send(key, { bot: 'Ben', text: 'ping' });
    expect(other.status).toBe(403);
    // naming its own bot is fine, by name or id
    expect((await send(key, { bot: 'ada', text: 'ping' })).status).toBe(200);
  });

  it('streams the reply as it is written', async () => {
    const { key } = core.services.api.createKey(ada.id);
    const res = await send(key, { text: 'ping, Ada', stream: true });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const body = await res.text();
    const events = [...body.matchAll(/event: (\w+)\ndata: (.*)\n/g)].map((m) => ({ event: m[1], data: JSON.parse(m[2]!) as Record<string, unknown> }));
    expect(events[0]).toMatchObject({ event: 'start', data: { bot: { id: ada.id } } });
    expect(events.filter((e) => e.event === 'text').map((e) => e.data.text).join('')).toBe('pong from Ada');
    expect(events.at(-1)).toMatchObject({ event: 'done', data: { status: 'complete', reply: 'pong from Ada' } });
  });

  it('starts a new chat when asked, and continues a named one', async () => {
    const { key } = core.services.api.createKey(ada.id);
    const first = await (await send(key, { text: 'ping, Ada', new: true })).json() as { chat: string };
    const again = await (await send(key, { text: 'ping, Ada', chat: first.chat })).json() as { chat: string };
    expect(again.chat).toBe(first.chat);
    const fresh = await (await send(key, { text: 'ping, Ada', new: true })).json() as { chat: string };
    expect(fresh.chat).not.toBe(first.chat);
    const benChat = core.services.threads.chatFor(ben.id);
    expect((await send(key, { text: 'ping', chat: benChat.id })).status).toBe(404);
  });

  it('answers at once without waiting, and says when the bot waits for the person', async () => {
    const { key } = core.services.api.createKey(ada.id);
    runtime.reply = null;
    // the scripted turn asks to run a command: nothing here can allow it, so it waits for the person in the app
    const res = await send(key, { text: 'do it', new: true, timeout: 1 });
    expect(res.status).toBe(202);
    const out = await res.json() as { chat: string; status: string };
    expect(out.status).toBe('waiting');
    const quick = await send(key, { text: 'and this', chat: out.chat, wait: false });
    expect(quick.status).toBe(202);
    expect(await quick.json()).toMatchObject({ status: 'running' });
    expect((await call(`/chats/${out.chat}/stop`, key, { method: 'POST' })).status).toBe(200);
    for (const p of core.services.chat.listPermissions()) core.services.chat.respondPermission(p.id, 'reject');
  });

  it('ends when revoked, and with its bot', async () => {
    const { key } = core.services.api.createKey(ben.id);
    expect((await send(key, { text: 'ping' })).status).toBe(200);
    core.services.api.revokeKey(ben.id);
    expect((await send(key, { text: 'ping' })).status).toBe(401);
    const temp = core.services.bots.create({ name: 'Temp', providerId: 'claude-code' });
    const t = core.services.api.createKey(temp.id).key;
    await core.services.bots.delete(temp.id, false);
    expect((await send(t, { text: 'ping' })).status).toBe(401);
    expect(core.services.api.status().keys.some((k) => k.botId === temp.id)).toBe(false);
  });
});

describe('the MCP mode', () => {
  it('writes its access only while on, and its key reaches every bot', async () => {
    const access = join(root, 'data', MCP_ACCESS_FILE);
    expect(existsSync(access)).toBe(false);
    const on = core.services.api.set({ mcp: true });
    expect(on.mcp).toBe(true);
    if (process.platform !== 'win32') expect(statSync(access).mode & 0o777).toBe(0o600);
    const { url, key } = JSON.parse(readFileSync(access, 'utf8')) as { url: string; key: string };
    expect(url).toBe(`http://127.0.0.1:${core.gateway.port}`);
    const config = JSON.parse(on.mcpConfig!) as { mcpServers: { appubot: { args: string[]; env: Record<string, string> } } };
    expect(config.mcpServers.appubot.args).toEqual([join(root, 'bridge', 'outside.mjs')]);
    expect(config.mcpServers.appubot.env.APPUBOT_MCP_ACCESS).toBe(access);

    const bots = await (await call('/bots', key)).json() as { bots: { name: string }[] };
    expect(bots.bots.map((b) => b.name)).toEqual(expect.arrayContaining(['Ada', 'Ben']));
    expect((await send(key, { text: 'ping' })).status).toBe(400);
    const out = await (await send(key, { bot: 'Ben', text: 'ping' })).json() as { chat: string; reply: string };
    expect(out.reply).toBe('pong from a bot');

    const chats = await (await call(`/chats?bot=${ben.id}`, key)).json() as { chats: { id: string; current?: boolean }[] };
    expect(chats.chats.find((c) => c.id === out.chat)?.current).toBe(true);
    const read = await (await call(`/chats/${out.chat}/messages?limit=2`, key)).json() as { messages: { role: string; text: string }[] };
    expect(read.messages).toEqual([expect.objectContaining({ role: 'user', text: 'ping' }), expect.objectContaining({ role: 'bot', text: 'pong from a bot' })]);
    const reply = await (await call(`/chats/${out.chat}/reply?timeout=1`, key)).json() as { status: string; reply: string };
    expect(reply).toMatchObject({ status: 'complete', reply: 'pong from a bot' });

    core.services.api.set({ mcp: false });
    expect(existsSync(access)).toBe(false);
    expect((await call('/bots', key)).status).toBe(401);
  });

  it('waits for a reply that is still being written', async () => {
    core.services.api.set({ mcp: true });
    const { key } = JSON.parse(readFileSync(join(root, 'data', MCP_ACCESS_FILE), 'utf8')) as { key: string };
    let finish: (s: string) => void = () => undefined;
    runtime.reply = () => new Promise<string>((r) => { finish = r; });
    const sent = await (await send(key, { bot: ada.id, text: 'think about it', wait: false })).json() as { chat: string; message: string };
    const waiting = call(`/chats/${sent.chat}/reply?message=${sent.message}&timeout=5`, key);
    await new Promise((r) => setTimeout(r, 100));
    finish('Thought about it.');
    expect(await (await waiting).json()).toMatchObject({ status: 'complete', reply: 'Thought about it.', message: sent.message });
    core.services.api.set({ mcp: false });
  });

  it('switches a bot\'s model among the ones it has', async () => {
    core.services.api.set({ mcp: true });
    const { key } = JSON.parse(readFileSync(join(root, 'data', MCP_ACCESS_FILE), 'utf8')) as { key: string };
    const models = await (await call(`/models?bot=Ben`, key)).json() as { models: { id: string }[] };
    expect(models.models.length).toBeGreaterThan(0);
    const pick = models.models.at(-1)!.id;
    const res = await call('/model', key, { method: 'POST', body: JSON.stringify({ bot: 'Ben', model: pick }) });
    expect(await res.json()).toEqual({ bot: ben.id, model: pick });
    expect(core.services.bots.get(ben.id)?.modelId).toBe(pick);
    expect((await call('/model', key, { method: 'POST', body: JSON.stringify({ bot: 'Ben', model: 'no-such-model' }) })).status).toBe(400);
    core.services.api.set({ mcp: false });
  });
});

describe('the MCP server', () => {
  it('lists bots, sends work, waits, reads, stops and switches a model, with no approvals or deletes', async () => {
    core.services.api.set({ mcp: true });
    const accessFile = join(root, 'data', MCP_ACCESS_FILE);
    const server = createOutsideServer(() => JSON.parse(readFileSync(accessFile, 'utf8')) as { url: string; key: string });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const say = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await client.callTool({ name, arguments: args }) as { content: { text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
    };

    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['interrupt', 'list_bots', 'list_chats', 'list_models', 'read_chat', 'send_message', 'switch_model', 'wait_for_reply']);

    expect((await say('list_bots')).text).toContain(`Ada (id ${ada.id}): Writes`);
    expect((await say('send_message', { bot: 'Ada', text: 'ping, Ada' })).text).toBe('pong from Ada');
    expect((await say('read_chat', { bot: 'Ada', limit: 2 })).text).toMatch(/Person \(.*\):\nping, Ada\n\nBot \(.*\):\npong from Ada/);

    let finish: (s: string) => void = () => undefined;
    runtime.reply = () => new Promise<string>((r) => { finish = r; });
    const later = await say('send_message', { bot: 'Ben', text: 'a long one', new_chat: true, wait_seconds: 0 });
    expect(later.text).toMatch(/Ben is still working \(chat (\S+), message (\S+)\)/);
    const [, chat, message] = /chat (\S+), message ([^)\s]+)\)/.exec(later.text)!;
    expect((await say('list_chats', { bot: 'Ben' })).text).toContain(`id ${chat}`);
    const waiting = say('wait_for_reply', { chat, message, wait_seconds: 5 });
    await new Promise((r) => setTimeout(r, 100));
    finish('All done.');
    expect((await waiting).text).toBe('All done.');

    const slow = await say('send_message', { bot: 'Ben', text: 'slow', wait_seconds: 0 });
    expect(slow.text).toContain('still working');
    expect((await say('interrupt', { bot: 'Ben' })).text).toContain('Stopped');

    const models = await say('list_models', { bot: 'Ben' });
    const pick = /id ([^,)\s]+)\)(?![\s\S]*id )/.exec(models.text)![1]!;
    expect((await say('switch_model', { bot: 'Ben', model: pick })).text).toBe(`Ben now uses ${pick}.`);
    expect((await say('send_message', { bot: 'Nobody', text: 'hi' })).isError).toBe(true);

    core.services.api.set({ mcp: false });
    const off = await say('list_bots');
    expect(off.isError).toBe(true);
    await client.close();
  });
});

describe('where keys count', () => {
  it('from this computer, and from Tailscale only when that is on', () => {
    const { key } = core.services.api.createKey(ada.id);
    const api = core.services.api;
    expect(api.verify(key, 'local')).toEqual({ botId: ada.id });
    expect(api.verify(key, 'tailscale')).toBeNull();
    api.set({ tailscale: true });
    expect(api.verify(key, 'tailscale')).toEqual({ botId: ada.id });
    for (const route of ['lan', 'connect', 'cloud'] as const) expect(api.verify(key, route)).toBeNull();
    api.set({ tailscale: false });
    expect(api.verify(key, 'tailscale')).toBeNull();
  });

  it('takes a key in the Authorization header only, and answers no web page', async () => {
    const { key } = core.services.api.createKey(ada.id);
    expect((await fetch(`${base}/bots?token=${key}`)).status).toBe(401);
    const pre = await fetch(`${base}/bots`, { method: 'OPTIONS', headers: { origin: 'https://example.com', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('gives a server\'s MCP mode to the person\'s own computer, over Tailscale only, kept there in a file of its own', () => {
    core.services.api.set({ mcp: false, tailscale: false });
    expect(() => core.services.api.mcpAccess()).toThrow(/MCP server on/);
    core.services.api.set({ mcp: true });
    expect(() => core.services.api.mcpAccess()).toThrow(/Tailscale/);
    const { mcpConfig } = core.services.api.useRemote({ name: 'My VPS', url: 'http://100.64.0.9:7890/api/v1', key: 'appubot-mcp-0123456789' });
    const server = JSON.parse(mcpConfig).mcpServers['appubot-my-vps'];
    const access = server.env.APPUBOT_MCP_ACCESS as string;
    expect(access).toMatch(/mcp-access-my-vps\.json$/);
    expect(JSON.parse(readFileSync(access, 'utf8'))).toEqual({ url: 'http://100.64.0.9:7890', key: 'appubot-mcp-0123456789' });
    expect(statSync(access).mode & 0o777).toBe(0o600);
  });

  it('is made and ended from the computer\'s own window only', () => {
    for (const method of ['api.status', 'api.createKey', 'api.revokeKey', 'api.set', 'api.mcpAccess', 'api.useRemote'] as const) {
      expect(() => checkRole(method, { botId: ada.id }, { role: 'full', deviceId: 'phone' })).toThrow();
      expect(() => checkRole(method, { botId: ada.id }, { role: 'limited', deviceId: 'phone' })).toThrow();
      expect(() => checkRole(method, { botId: ada.id }, { role: 'agent', deviceId: 'a', agent: { threadId: 't', botId: ada.id } })).toThrow();
      expect(() => checkRole(method, { botId: ada.id }, { role: 'owner', deviceId: 'desktop' })).not.toThrow();
    }
  });
});
