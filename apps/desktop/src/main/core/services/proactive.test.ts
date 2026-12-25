/**
 * Proactive bots (2026-12-11): a bot turned proactive wakes by itself once its chat has been quiet long enough and
 * something is open, in a turn nobody sees; it writes one message marked as its own initiative, or stays quiet; and
 * every guard (off, its hours, its wakes a day, a recent message, unanswered messages) keeps it asleep.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot, Message } from '@appubot/protocol';
import { createCore, type Core } from '../app';
import { FakeRuntime } from '../testing/fakeRuntime';
import { silentLogger } from '../util';
import { checkHiddenTurn } from '../handlers';
import { backoffMs, fingerprint, inHours, isReadTool, watchItems } from './proactive';

let core: Core;
let root: string;
let runtime: FakeRuntime;
let ada: Bot;
let chat: string;
/** what Ada answers a wake with (null: the default reply) */
let onWake: ((text: string) => string) | null;
let wakes: string[];

const H = 3600_000;
const until = async (ok: () => boolean, ms = 5000) => { const t0 = Date.now(); while (!ok()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };
const msgs = (threadId: string): Message[] => core.services.threads.messages(threadId);
const idle = (threadId: string) => !core.services.chat.hasWork(threadId) && !msgs(threadId).some((m) => m.status === 'streaming');
const pro = () => core.services.proactive;
const turnOn = (patch: Partial<NonNullable<Bot['proactive']>> = {}) => { ada = core.services.bots.update(ada.id, { proactive: { on: true, level: 'normal', from: 0, to: 24, ...patch } }); };

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'appubot-proactive-'));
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
  runtime.reply = (text) => {
    if (text.includes('Proactive wake')) { wakes.push(text); return onWake ? onWake(text) : 'Found it.'; }
    return 'ok';
  };
});
afterAll(async () => {
  await core.stop();
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  onWake = null;
  wakes = [];
  for (const b of core.services.bots.list()) pro().forgetBot(b.id);
  ada = core.services.bots.update(ada.id, { proactive: { on: false, level: 'normal', from: 0, to: 24 } });
  chat = core.services.chat.startThread(ada.id).id;
  await until(() => idle(chat));
  core.services.chat.send({ threadId: chat, text: 'Is Nano Banana 3 on Treg yet?', attachments: [], images: [] }, 'desktop');
  await until(() => idle(chat) && msgs(chat).some((m) => m.role === 'agent' && m.status === 'complete'));
});

describe('proactive bots', () => {
  it('keeps a bot’s open loops, closes them, and forgets them with the bot', () => {
    const { id } = pro().note({ botId: ada.id, threadId: chat }, { what: 'Check Treg for Nano Banana 3', why: 'launch visuals' });
    expect(pro().loops(ada.id)[0]).toMatchObject({ id, what: 'Check Treg for Nano Banana 3', why: 'launch visuals', status: 'open', attempts: 0 });
    pro().close(ada.id, { id, status: 'done', outcome: 'It is out' });
    expect(pro().loops(ada.id)[0]).toMatchObject({ status: 'done', outcome: 'It is out' });
    expect(() => pro().close('someone-else', { id, status: 'done' })).toThrow();
  });

  it('sleeps while off, out of its hours, right after a message, and once its wakes for the day are used', () => {
    const later = Date.now() + 4 * H;
    expect(pro().wakeFor(ada, later)).toBeNull();
    turnOn();
    expect(pro().wakeFor(ada, Date.now())).toBeNull();
    expect(pro().wakeFor(ada, later)).toEqual({ threadId: chat });
    const h = new Date(later).getHours();
    turnOn({ from: (h + 1) % 24, to: (h + 2) % 24 || 24 });
    expect(pro().wakeFor(ada, later)).toBeNull();
  });

  it('wakes in a turn nobody sees and posts what it found, marked as its own initiative', async () => {
    turnOn();
    pro().note({ botId: ada.id, threadId: chat }, { what: 'Check Treg for Nano Banana 3', checkInHours: 1 });
    onWake = () => 'Yesterday you asked about Nano Banana 3: it is on Treg now.';
    const before = msgs(chat).length;
    expect(await pro().tick(Date.now() + 4 * H)).toBe(ada.id);
    expect(wakes[0]).toContain('Check Treg for Nano Banana 3');
    const posted = msgs(chat).slice(before);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ role: 'agent', proactive: { reason: 'Check Treg for Nano Banana 3' } });
    expect(posted[0]!.parts[0]).toMatchObject({ type: 'text', text: 'Yesterday you asked about Nano Banana 3: it is on Treg now.' });
    // the loop it looked at and didn't close waits longer
    expect(pro().loops(ada.id)[0]).toMatchObject({ status: 'open', attempts: 1 });
    // and it doesn't wake again right away
    expect(pro().wakeFor(ada, Date.now() + 4 * H)).toBeNull();
  });

  it('posts nothing when it stays quiet', async () => {
    turnOn();
    onWake = () => { core.services.chat.markQuiet(chat); return 'Nothing new.'; };
    const before = msgs(chat).length;
    expect(await pro().tick(Date.now() + 4 * H)).toBe(ada.id);
    expect(wakes).toHaveLength(1);
    expect(msgs(chat).length).toBe(before);
  });

  it('waits for the person after two of its messages went unanswered', async () => {
    turnOn({ level: 'active' });
    onWake = () => 'Something new.';
    let at = Date.now() + 4 * H;
    expect(await pro().tick(at)).toBe(ada.id);
    // talk since its wake gives it a reason to wake again, a spell later
    at += 2 * H;
    pro().note({ botId: ada.id, threadId: chat }, { what: 'Look again', checkInHours: 1 });
    expect(await pro().tick(at + 2 * H)).toBe(ada.id);
    expect(pro().wakeFor(ada, at + 6 * H)).toBeNull();
  });

  it('posts nothing when it only says there is nothing new (its tools down, no stay_quiet), and keeps that in its activity', async () => {
    turnOn();
    onWake = () => "(Aucune nouveauté à signaler — la connexion aux outils est coupée à l'instant.)";
    const before = msgs(chat).length;
    expect(await pro().tick(Date.now() + 4 * H)).toBe(ada.id);
    expect(msgs(chat).length).toBe(before);
    expect(pro().activity(ada.id)[0]).toMatchObject({ outcome: 'quiet', threadId: chat });
  });

  it('hears the person’s word on its message: not useful waits longer, stop drops what it followed up', async () => {
    turnOn();
    const { id } = pro().note({ botId: ada.id, threadId: chat }, { what: 'Check Treg', checkInHours: 1 });
    onWake = () => 'Treg added Nano Banana 3 this morning.';
    const at = Date.now() + 4 * H;
    await pro().tick(at);
    const mine = msgs(chat).at(-1)!;
    expect(mine.proactive).toMatchObject({ loopIds: [id] });
    expect(pro().activity(ada.id)[0]).toMatchObject({ outcome: 'posted', due: ['Check Treg'] });
    pro().feedback({ threadId: chat, messageId: mine.id, verdict: 'not_useful' }, at);
    expect(msgs(chat).at(-1)!.proactive?.feedback).toBe('not_useful');
    // a new loop due and a spell later: still waiting, as it was told it wasn't useful
    pro().note({ botId: ada.id, threadId: chat }, { what: 'Something else', checkInHours: 1 });
    expect(pro().wakeFor(ada, at + 4 * H)).toBeNull();
    // the next wake hears of it
    expect(await pro().tick(at + 7 * H)).toBe(ada.id);
    expect(wakes.at(-1)).toContain('not useful: "Treg added Nano Banana 3 this morning."');
    pro().feedback({ threadId: chat, messageId: mine.id, verdict: 'stop' });
    expect(pro().loops(ada.id).find((l) => l.id === id)?.status).toBe('dropped');
  });

  it('wakes at the time it set itself, even soon after the chat was busy', async () => {
    turnOn();
    const { at } = pro().schedule({ botId: ada.id, threadId: chat }, { inHours: 0.5, what: 'Check the launch' });
    // the chat's last message was a moment ago: a plain wake would wait for the spell
    expect(pro().wakeFor(ada, at + 60_000)).toEqual({ threadId: chat });
    expect(pro().wakeFor(ada, at - 60_000)).toBeNull();
  });

  it('with nothing due, looks around by itself now and then, and posts each finding apart with one notification', async () => {
    turnOn();
    const at = Date.now() + 4 * H;
    // the person's question was answered: talk since its last wake makes the first wake a follow-up, not a look around
    expect(await pro().tick(at)).toBe(ada.id);
    expect(wakes[0]).not.toContain('go and look');
    // a spell later, nothing due and no talk since: it looks around
    onWake = () => 'Your Cloudflare invoice is due today.\n---\nAlso: Sam is waiting for your answer since Monday.';
    const before = msgs(chat).length;
    expect(pro().wakeFor(ada, at + 4 * H)).toEqual({ threadId: chat, explore: true });
    expect(await pro().tick(at + 4 * H)).toBe(ada.id);
    expect(wakes[1]).toContain('go and look');
    const posted = msgs(chat).slice(before);
    expect(posted.map((m) => m.parts[0])).toEqual([{ type: 'text', text: 'Your Cloudflare invoice is due today.' }, { type: 'text', text: 'Also: Sam is waiting for your answer since Monday.' }]);
    expect(posted.every((m) => m.proactive)).toBe(true);
    // not again before its exploring spell (6 h at normal)
    expect(pro().wakeFor(ada, at + 8 * H)).toBeNull();
  });

  it('looks around less and less often while it finds nothing', async () => {
    turnOn();
    const at = Date.now() + 4 * H;
    expect(await pro().tick(at)).toBe(ada.id);
    onWake = () => { core.services.chat.markQuiet(chat); return 'Nothing new.'; };
    expect(await pro().tick(at + 4 * H)).toBe(ada.id);
    // one look found nothing: the next one waits twice as long (12 h at normal)
    expect(pro().wakeFor(ada, at + 11 * H)).toBeNull();
    expect(pro().wakeFor(ada, at + 17 * H)).toEqual({ threadId: chat, explore: true });
    expect(await pro().tick(at + 17 * H)).toBe(ada.id);
    // then four times (24 h)
    expect(pro().wakeFor(ada, at + 30 * H)).toBeNull();
    expect(pro().wakeFor(ada, at + 42 * H)).toEqual({ threadId: chat, explore: true });
  });

  it('watches an app by itself and wakes the bot only with what is new', async () => {
    turnOn();
    let inbox = [{ id: 'm1', subject: 'Welcome', from: 'news@x.com' }];
    const services = core.services as unknown as { composioFor: unknown };
    const real = services.composioFor;
    services.composioFor = () => ({ offersApps: () => false, execute: async () => ({ text: JSON.stringify({ data: { messages: inbox } }), isError: false }) });
    try {
      await expect(pro().addWatch({ botId: ada.id, threadId: chat }, { what: 'Invoice from Cloudflare', tool_slug: 'GMAIL_SEND_EMAIL', arguments: {}, everyMinutes: 30 })).rejects.toThrow(/only read/);
      const at = Date.now();
      const { id, items } = await pro().addWatch({ botId: ada.id, threadId: chat }, { what: 'Invoice from Cloudflare', tool_slug: 'GMAIL_FETCH_EMAILS', arguments: { query: 'from:cloudflare.com' }, everyMinutes: 30 }, at);
      expect(items).toBe(1);
      // nothing new: no news, no wake for it
      await pro().checkWatches(at + 31 * 60_000);
      expect(pro().watches(ada.id)[0]).toMatchObject({ id, fired: 0 });
      inbox = [...inbox, { id: 'm2', subject: 'Your invoice is ready', from: 'billing@cloudflare.com' }];
      await pro().checkWatches(at + 62 * 60_000);
      expect(pro().watches(ada.id)[0]).toMatchObject({ fired: 1 });
      onWake = () => 'Cloudflare sent your invoice: 20 € due on the 15th.';
      expect(pro().wakeFor(ada, at + 63 * 60_000)).toEqual({ threadId: chat, kind: 'watch' });
      expect(await pro().tick(at + 63 * 60_000)).toBe(ada.id);
      expect(wakes.at(-1)).toContain('Your invoice is ready');
      expect(wakes.at(-1)).not.toContain('Welcome');
      expect(pro().activity(ada.id)[0]).toMatchObject({ kind: 'watch', outcome: 'posted', due: ['Invoice from Cloudflare'] });
      pro().dropWatch(id);
      expect(pro().watches(ada.id)[0]!.status).toBe('stopped');
    } finally { services.composioFor = real; }
  });

  it('writes its summary of the day once, at the hour set, outside its waking hours too', async () => {
    const nine = new Date(); nine.setHours(9, 0, 0, 0);
    const at = Math.max(nine.getTime(), Date.now() + 20 * 60_000);
    turnOn({ from: 12, to: 13, digest: 0 });
    onWake = () => 'Today: your call with Sam at 3 pm, and the Cloudflare invoice is due.';
    expect(pro().wakeFor(ada, at)?.kind).toBe('digest');
    expect(await pro().tick(at)).toBe(ada.id);
    expect(wakes.at(-1)).toContain('summary of the day');
    expect(pro().wakeFor(ada, at + 60_000)?.kind).not.toBe('digest');
  });

  it('keeps what a watch saw when its wake does not run, and ignores an empty answer', async () => {
    turnOn();
    let inbox = [{ id: 'm1', subject: 'Welcome' }];
    const services = core.services as unknown as { composioFor: unknown };
    const real = services.composioFor;
    services.composioFor = () => ({ offersApps: () => false, execute: async () => ({ text: JSON.stringify({ data: { messages: inbox } }), isError: false }) });
    const proactiveTurn = core.services.chat.proactiveTurn;
    try {
      const at = Date.now();
      await pro().addWatch({ botId: ada.id, threadId: chat }, { what: 'Mail', tool_slug: 'GMAIL_FETCH_EMAILS', arguments: {}, everyMinutes: 30 }, at);
      inbox = [];
      await pro().checkWatches(at + 31 * 60_000);
      inbox = [{ id: 'm1', subject: 'Welcome' }];
      await pro().checkWatches(at + 62 * 60_000);
      expect(pro().watches(ada.id)[0]).toMatchObject({ fired: 0 });
      inbox = [...inbox, { id: 'm2', subject: 'Invoice' }];
      await pro().checkWatches(at + 93 * 60_000);
      // the person writes meanwhile, or the agent fails: the wake gives nothing
      core.services.chat.proactiveTurn = async () => null;
      expect(await pro().tick(at + 94 * 60_000)).toBe(ada.id);
      core.services.chat.proactiveTurn = proactiveTurn;
      onWake = () => 'The invoice is here.';
      expect(await pro().tick(at + 100 * 60_000)).toBe(ada.id);
      expect(wakes.at(-1)).toContain('Invoice');
      expect(pro().wakeFor(ada, at + 200 * 60_000)?.kind).not.toBe('watch');
    } finally { services.composioFor = real; core.services.chat.proactiveTurn = proactiveTurn; }
  });

  it('runs a wake as one, with tools to look and prepare only', async () => {
    turnOn();
    let during = false;
    onWake = () => { during = core.services.chat.isWakeTurn(chat) && core.services.chat.isHiddenTurn(chat); return 'QUIET'; };
    expect(await pro().tick(Date.now() + 4 * H)).toBe(ada.id);
    expect(during).toBe(true);
    const cx = { role: 'agent' as const, deviceId: 'd', host: '', agent: { botId: ada.id, threadId: chat } } as unknown as Parameters<typeof checkHiddenTurn>[1];
    const call = (method: Parameters<typeof checkHiddenTurn>[0], params: unknown, wake: boolean) => () => checkHiddenTurn(method, cx, () => true, () => wake, params);
    const tools = (...slugs: string[]) => ({ tools: slugs.map((tool_slug) => ({ tool_slug, arguments: {} })) });
    expect(call('agent.proactive.quiet', {}, true)).not.toThrow();
    expect(call('agent.apps.execute', tools('GMAIL_FETCH_EMAILS', 'GMAIL_CREATE_EMAIL_DRAFT'), true)).not.toThrow();
    for (const bad of ['GMAIL_SEND_EMAIL', 'GMAIL_SEND_DRAFT', 'GOOGLESHEETS_FIND_REPLACE', 'GOOGLEDOCS_FIND_AND_REPLACE_TEXT']) expect(call('agent.apps.execute', tools('GMAIL_FETCH_EMAILS', bad), true)).toThrow(/proactive wake/);
    expect(call('agent.connectors.call', { name: 'listIssues', arguments: {} }, true)).not.toThrow();
    expect(call('agent.connectors.call', { name: 'createIssue', arguments: {} }, true)).toThrow();
    expect(call('browser.act', { action: { do: 'snapshot' } }, true)).not.toThrow();
    expect(call('browser.act', { action: { do: 'click', ref: 'e1' } }, true)).toThrow();
    expect(call('agent.askForm', {}, true)).toThrow();
    // any other hidden turn: memory only
    expect(call('agent.proactive.quiet', {}, false)).toThrow(/no tools in this turn/);
  });

  it('reads items out of an app’s answer, and only lets a watch read', () => {
    const text = JSON.stringify({ data: { results: [{ response: { data: { messages: [{ messageId: 'a', subject: 'Hi', from: 'x' }, { messageId: 'b', subject: 'Yo' }] } } }] }, log_id: 'l1' });
    expect(watchItems(text).map((i) => i.id)).toEqual(['messageId:a', 'messageId:b']);
    expect(watchItems(text)[0]!.line).toBe('subject: Hi | from: x');
    expect(fingerprint('{"price": 3, "log_id": "a"}')).toBe(fingerprint('{"price": 3, "log_id": "b"}'));
    expect(fingerprint('{"price": 3}')).not.toBe(fingerprint('{"price": 4}'));
    for (const t of ['GMAIL_FETCH_EMAILS', 'GOOGLECALENDAR_EVENTS_LIST', 'GITHUB_LIST_ISSUES', 'NOTION_SEARCH']) expect(isReadTool(t)).toBe(true);
    for (const t of ['GMAIL_SEND_EMAIL', 'GMAIL_DELETE_MESSAGE', 'GITHUB_CREATE_ISSUE', 'SLACK_POST_MESSAGE', 'GMAIL_FETCH_AND_MARK_READ']) expect(isReadTool(t)).toBe(false);
  });

  it('speaks again once the person reads its chat, or after a long wait, instead of staying shut for good', async () => {
    turnOn({ level: 'active' });
    onWake = () => 'Something new.';
    let at = Date.now() + 4 * H;
    expect(await pro().tick(at)).toBe(ada.id);
    at += 2 * H;
    pro().note({ botId: ada.id, threadId: chat }, { what: 'Look again', checkInHours: 1 });
    expect(await pro().tick(at + 2 * H)).toBe(ada.id);
    const stuck = at + 6 * H;
    expect(pro().wakeFor(ada, stuck)).toBeNull();
    // after a day and a half it may try once more
    expect(pro().wakeFor(ada, stuck + 40 * H)).not.toBeNull();
  });

  it('opens its chat to it again when the person reads what it wrote', async () => {
    turnOn({ level: 'active' });
    onWake = () => 'Something new.';
    let at = Date.now() + 4 * H;
    expect(await pro().tick(at)).toBe(ada.id);
    at += 2 * H;
    pro().note({ botId: ada.id, threadId: chat }, { what: 'Look again', checkInHours: 1 });
    expect(await pro().tick(at + 2 * H)).toBe(ada.id);
    expect(pro().wakeFor(ada, at + 6 * H)).toBeNull();
    pro().noticeRead(chat);
    expect(pro().wakeFor(ada, at + 6 * H)).not.toBeNull();
  });

  it('follows the hours the person writes in once it knows them, the hour before they arrive included', () => {
    pro().forgetHours();
    turnOn({ from: 0, to: 24 });
    const day = new Date(); day.setDate(day.getDate() + 1); day.setHours(0, 0, 0, 0);
    // nothing known yet: the hours it was given
    expect(pro().activeHours(day.getTime())).toBeNull();
    for (let h = 10; h <= 18; h++) for (let i = 0; i < 6; i++) pro().noticePerson(day.getTime() + h * H);
    const at = (h: number) => day.getTime() + h * H + 30 * 60_000;
    expect(pro().activeHours(day.getTime())).toEqual({ from: 8, to: 20 });
    expect(pro().wakeFor(ada, at(14))).not.toBeNull();
    expect(pro().wakeFor(ada, at(9))).not.toBeNull();
    expect(pro().wakeFor(ada, at(3))).toBeNull();
    expect(pro().wakeFor(ada, at(22))).toBeNull();
    // set to its own hours it ignores them
    turnOn({ from: 0, to: 24, auto: false });
    expect(pro().wakeFor(ada, at(3))).not.toBeNull();
    pro().forgetHours();
  });

  it('reads its hours over midnight and waits longer after each look', () => {
    const at = (h: number) => new Date(2026, 11, 11, h).getTime();
    expect(inHours(22, 7, at(23))).toBe(true);
    expect(inHours(22, 7, at(3))).toBe(true);
    expect(inHours(22, 7, at(12))).toBe(false);
    expect(inHours(9, 22, at(22))).toBe(false);
    expect(backoffMs(1)).toBe(6 * H);
    expect(backoffMs(2)).toBe(12 * H);
    expect(backoffMs(9)).toBe(72 * H);
  });
});
