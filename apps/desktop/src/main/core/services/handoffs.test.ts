/**
 * Bots handing each other work (2026-12-10, after OpenBot): "@Ledger check this invoice" in the user's chat with Ada
 * stays Ada's, with a note to hand Ledger its part with message_bot; message_bot doesn't wait by default, and Ada is
 * woken once with every answer it waits on; Stop in Ada's chat stops the work it handed out; and a chat's bot can't
 * keep handing work out without the user.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot, Message } from '@appubot/protocol';
import { createCore, type Core } from '../app';
import { FakeRuntime } from '../testing/fakeRuntime';
import { silentLogger } from '../util';

let core: Core;
let root: string;
let runtime: FakeRuntime;
let ada: Bot, ledger: Bot;
/** what each bot answers, by the words it gets */
let says: Record<'Ada' | 'Ledger' | 'Cy', (text: string) => string>;
/** every prompt each bot got, in order */
let heard: Record<'Ada' | 'Ledger' | 'Cy', string[]>;

const until = async (ok: () => boolean, ms = 5000) => { const t0 = Date.now(); while (!ok()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };
const msgs = (threadId: string): Message[] => core.services.threads.messages(threadId);
const idle = (threadId: string) => !core.services.chat.hasWork(threadId) && !msgs(threadId).some((m) => m.status === 'streaming');
const send = (threadId: string, text: string) => core.services.chat.send({ threadId, text, attachments: [], images: [] }, 'desktop');

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'appubot-handoff-'));
  core = createCore({
    paths: { dataDir: join(root, 'data'), botsRoot: join(root, 'bots'), filesDir: join(root, 'data', 'files'), logsDir: join(root, 'logs'), bridgePath: '/nonexistent/bridge.mjs' },
    runtime: (hooks) => (runtime = new FakeRuntime(hooks)),
    openExternal: () => undefined, openTerminal: () => undefined, nativeNotify: () => undefined,
    version: '0.0.0-test', hostName: 'test-mac', log: silentLogger, validate: true, port: 0, quiet: true,
    computerBackends: () => [], helperTransport: () => null,
  });
  await core.start();
  await core.services.providers.refresh();
  ada = core.services.bots.update(core.services.bots.list()[0]!.id, { name: 'Ada' });
  ledger = core.services.bots.create({ name: 'Ledger', providerId: ada.providerId, computerUse: false });
  core.services.bots.create({ name: 'Cy', providerId: ada.providerId, computerUse: false });
  runtime.reply = (text) => {
    // a message Ada sent with message_bot reaches Ledger or Cy in its own chat, with AppuBot's preface naming Ada
    const asked = text.includes('A message from the bot Ada');
    const bot = asked ? (/to (Ledger|Cy)\b/.exec(text)?.[1] as 'Ledger' | 'Cy' | undefined) ?? 'Ledger' : 'Ada';
    heard[bot].push(text);
    return says[bot](text);
  };
});
afterAll(async () => {
  await core.stop();
  rmSync(root, { recursive: true, force: true });
});

let chat: string;
beforeEach(async () => {
  says = { Ada: () => 'Ada here.', Ledger: () => 'Ledger here.', Cy: () => 'Cy here.' };
  heard = { Ada: [], Ledger: [], Cy: [] };
  // a new chat with Ada, its opening line said
  chat = core.services.chat.startThread(ada.id).id;
  if (msgs(chat).some((m) => m.role === 'user')) chat = core.services.chat.startThread(ada.id).id;
  await until(() => idle(chat));
  heard.Ada = [];
});

const bridge = () => core.services.agentBridge;
const ask = (to: string, text: string, wait?: boolean) => bridge().messageBot({ threadId: chat, botId: ada.id }, { bot: to, text, ...(wait === undefined ? {} : { wait }) });

describe('bots handing each other work', () => {
  it('keeps a message naming another bot for the chat’s own bot, with a note to hand it its part', async () => {
    send(chat, '@Ledger check the Acme invoice');
    await until(() => heard.Ada.length === 1 && idle(chat));
    expect(heard.Ledger).toHaveLength(0);
    expect(msgs(chat).some((m) => m.from)).toBe(false);
    expect(heard.Ada[0]).toContain(`names another bot: Ledger (id ${ledger.id})`);
    expect(heard.Ada[0]).toContain('hand each of them the part that is theirs with message_bot');
    expect(heard.Ada[0]).toContain('@Ledger check the Acme invoice');
  });

  it('adds no note to a message that names no other bot', async () => {
    send(chat, 'Hello @Ada, mail me at x@ledger.com');
    await until(() => heard.Ada.length === 1 && idle(chat));
    expect(heard.Ada[0]).not.toContain('names another bot');
  });

  it('sends without waiting, and wakes the bot that asked once every answer is in', async () => {
    says.Ledger = () => 'Status: done\nResult: VAT charged twice, $70 too much.\nEvidence: line 4';
    says.Cy = () => 'Status: done\nResult: Paid on the 3rd.\nEvidence: none';
    says.Ada = (t) => (t.includes('answered') ? 'Ledger and Cy are done.' : 'ok');
    const one = await ask('Ledger', 'Goal: check the Acme invoice, to Ledger');
    const two = await ask('Cy', 'Goal: was it paid? to Cy');
    expect(one).toMatchObject({ reply: null, timedOut: false });
    expect(two).toMatchObject({ reply: null, timedOut: false });
    await until(() => heard.Ada.length === 1 && idle(chat));
    // one wake with both answers, as reports
    const woke = heard.Ada[0]!;
    expect(woke).toContain('the bots you handed work to answered');
    expect(woke).toContain('## Ledger\nStatus: done\nResult: VAT charged twice');
    expect(woke).toContain('## Cy\nStatus: done\nResult: Paid on the 3rd.');
    // the asked bot read a request it reports back on, not orders
    expect(heard.Ledger[0]).toContain('end with a short report for it: "Status: done | partial | blocked"');
    expect(heard.Ledger[0]).toContain('Only the user approves anything risky');
  });

  it('counts the chat as waiting on its teammates until their answers are in (its turn then notifies nobody)', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    says.Ledger = () => 'Status: done\nResult: ok';
    says.Ada = () => 'ok';
    const before = runtime.reply!;
    runtime.reply = (text, sid) => (text.includes('to Ledger') ? held.then(() => before(text, sid)) : before(text, sid));
    await ask('Ledger', 'Goal: check it, to Ledger');
    expect(bridge().awaitsAnswers(chat)).toBe(true);
    release();
    await until(() => !bridge().awaitsAnswers(chat) && heard.Ada.length === 1 && idle(chat));
    runtime.reply = before;
  });

  it('still waits when asked to, and returns the answer', async () => {
    says.Ledger = () => 'Status: done\nResult: 42';
    const r = await ask('Ledger', 'quick: how much? to Ledger', true);
    expect(r.reply).toContain('Result: 42');
    await new Promise((res) => setTimeout(res, 100));
    expect(heard.Ada).toHaveLength(0);
  });

  it('stops the work it handed out when Stop is pressed in its chat, and doesn’t wake it', async () => {
    let release!: () => void;
    const held = new Promise<void>((res) => { release = res; });
    says.Ledger = () => 'late';
    const was = runtime.reply;
    runtime.reply = async (text, sid) => { if (text.includes('A message from the bot Ada')) await held; return was!(text, sid); };
    const r = await ask('Ledger', 'Goal: a long job, to Ledger');
    const ledgerChat = r.threadId;
    await until(() => core.services.chat.isBusy(ledgerChat));
    await core.services.chat.cancel(chat);
    await until(() => !core.services.chat.isBusy(ledgerChat));
    release();
    runtime.reply = was;
    await new Promise((res) => setTimeout(res, 150));
    expect(heard.Ada).toHaveLength(0);
  });

  it('stops a chat’s bot handing work out again and again without the user', async () => {
    says.Ledger = () => 'done';
    // counted from the user's last message in the chat (the tests before left some)
    send(chat, 'go');
    await until(() => idle(chat));
    for (let i = 0; i < 8; i++) await ask('Ledger', `job ${i}, to Ledger`);
    await expect(ask('Ledger', 'one more, to Ledger')).rejects.toThrow(/stop here and tell the user/);
    // a new message of the user's starts the count again
    send(chat, 'carry on');
    await until(() => idle(chat));
    await expect(ask('Ledger', 'again, to Ledger')).resolves.toMatchObject({ reply: null });
  });
});

describe('replying to a message, and forwarding one', () => {
  it('keeps what a message replies to, and gives the bot that message in full', async () => {
    says.Ada = () => 'Plan: 1. draft the mail 2. send it on Monday';
    send(chat, 'what is the plan?');
    await until(() => heard.Ada.length === 1 && idle(chat));
    const reply = msgs(chat).filter((m) => m.role === 'agent').at(-1)!;
    says.Ada = () => 'ok';
    const r = core.services.chat.send({ threadId: chat, text: 'make it Tuesday', attachments: [], images: [], replyTo: { messageId: reply.id } }, 'desktop');
    expect(r.userMessage.replyTo).toMatchObject({ messageId: reply.id, role: 'agent', name: 'Ada', excerpt: 'Plan: 1. draft the mail 2. send it on Monday' });
    await until(() => heard.Ada.length === 2 && idle(chat));
    expect(heard.Ada[1]).toContain('replies to your earlier reply');
    expect(heard.Ada[1]).toContain('> Plan: 1. draft the mail 2. send it on Monday');
    expect(heard.Ada[1]).toContain('make it Tuesday');
  });

  it('passes a message of another chat on, with the user’s words about it', async () => {
    const ledgerChat = core.services.threads.chatFor(ledger.id).id;
    const said: Message = { id: `msg_fwd${Date.now()}`, threadId: ledgerChat, role: 'agent', parts: [{ type: 'text', text: 'Invoice total: $420' }], status: 'complete', via: 'desktop', createdAt: Date.now(), updatedAt: Date.now() };
    core.services.threads.addMessage(said);
    const r = core.services.chat.send({ threadId: chat, text: 'pay this one', attachments: [], images: [], forward: { threadId: ledgerChat, messageId: said.id } }, 'desktop');
    expect(r.userMessage.forwarded).toMatchObject({ messageId: said.id, threadId: ledgerChat, role: 'agent', name: 'Ledger', chat: 'Ledger', text: 'Invoice total: $420' });
    await until(() => heard.Ada.length === 1 && idle(chat));
    expect(heard.Ada[0]).toContain('forwarded you a message from Ledger in the user\'s chat with Ledger');
    expect(heard.Ada[0]).toContain('> Invoice total: $420');
    expect(heard.Ada[0]).toContain('pay this one');
    // with no words of the user's, it still goes
    const bare = core.services.chat.send({ threadId: chat, text: '', attachments: [], images: [], forward: { threadId: ledgerChat, messageId: said.id } }, 'desktop');
    expect(bare.userMessage.parts).toEqual([]);
    await until(() => heard.Ada.length === 2 && idle(chat));
    expect(heard.Ada[1]).toContain('The user added nothing');
  });
});
