/**
 * A turn the model refuses, or an agent that went away (2026-12-17): the agent starts again once from the chat as
 * AppuBot has it (text only, its own resume point forgotten), and once more without the files in the request; the reply
 * says so in one line. A refusal that comes again after that is the turn's own failure.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot, Message } from '@appubot/protocol';
import { t } from '../i18n';
import { createCore, type Core } from '../app';
import { FakeRuntime } from '../testing/fakeRuntime';
import { silentLogger } from '../util';

let core: Core;
let root: string;
let runtime: FakeRuntime;
let ada: Bot;
let chat: string;
/** what the agent says to each message: an error to throw, or the words to answer with */
let script: (n: number, text: string) => string;
let asked: number;

const until = async (ok: () => boolean, ms = 5000) => { const t0 = Date.now(); while (!ok()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)); } };
const msgs = (): Message[] => core.services.threads.messages(chat);
const idle = () => !core.services.chat.hasWork(chat) && !msgs().some((m) => m.status === 'streaming');
const lastAgent = () => [...msgs()].reverse().find((m) => m.role === 'agent')!;
const say = async (text: string) => {
  core.services.chat.send({ threadId: chat, text, attachments: [], images: [] }, 'desktop');
  await until(() => idle() && lastAgent()?.status !== 'streaming' && msgs().some((m) => m.role === 'user' && m.parts.some((p) => p.type === 'text' && p.text === text)));
};
const notes = (m: Message) => m.parts.filter((p) => p.type === 'system' && p.text === t('main.turn.startedOver')).length;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'appubot-startover-'));
  core = createCore({
    paths: { dataDir: join(root, 'data'), botsRoot: join(root, 'bots'), filesDir: join(root, 'data', 'files'), logsDir: join(root, 'logs'), bridgePath: '/nonexistent/bridge.mjs' },
    runtime: (hooks) => (runtime = new FakeRuntime(hooks)),
    openExternal: () => undefined, openTerminal: () => undefined, nativeNotify: () => undefined,
    version: '0.0.0-test', hostName: 'test-mac', log: silentLogger, validate: true, port: 0, quiet: true,
    computerBackends: () => [], helperTransport: () => null,
  });
  await core.start();
  await core.services.providers.refresh();
  ada = core.services.bots.list()[0]!;
  runtime.reply = (text) => {
    if (text.includes('Proactive wake')) return undefined;
    asked += 1;
    const out = script(asked, text);
    if (out.startsWith('throw:')) throw new Error(out.slice(6));
    return out;
  };
});
afterAll(async () => {
  await core.stop();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(async () => {
  asked = 0;
  script = () => 'ok';
  chat = core.services.chat.startThread(ada.id).id;
  await until(() => idle());
});

describe('a turn the model refuses', () => {
  it('starts the agent again from the chat and answers, saying so in one line', async () => {
    script = (n) => (n === 1 ? 'throw:AI.Error.InvalidRequest: Invalid input' : 'Here you go.');
    const sessions = runtime.created.length;
    await say('Read my file');
    const reply = lastAgent();
    expect(reply.status).toBe('complete');
    expect(reply.parts.some((p) => p.type === 'text' && p.text.includes('Here you go.'))).toBe(true);
    expect(notes(reply)).toBe(1);
    expect(runtime.created.length).toBeGreaterThan(sessions);
  });

  it('forgets the agent’s own copy of the chat, so the new session is not a resume of it', async () => {
    core.services.threads.update(chat, { acpSessionId: 'old-session' }, false);
    script = (n) => (n === 1 ? 'throw:400 Bad Request: unsupported media type' : 'Fine.');
    await say('Look at this');
    // the first start tried to resume it; the one after the refusal did not
    expect(runtime.created.at(-1)!.resumeSessionId).toBeUndefined();
    expect(lastAgent().status).toBe('complete');
  });

  it('gives up after two fresh starts and shows the turn’s own error', async () => {
    script = () => 'throw:AI.Error.InvalidRequest: Invalid input';
    await say('Again');
    expect(asked).toBe(3);
    expect(lastAgent().status).toBe('error');
  });

  it('leaves a usage limit alone: no fresh start for what a new session would not change', async () => {
    script = () => 'throw:You have hit your usage limit';
    await say('Hello');
    expect(asked).toBe(1);
    expect(notes(lastAgent())).toBe(0);
  });
});

describe('an agent that went away', () => {
  it('starts again once and answers', async () => {
    script = (n) => (n === 1 ? 'throw:ACP connection closed' : 'Back.');
    await say('Are you there');
    expect(lastAgent().status).toBe('complete');
    expect(asked).toBe(2);
  });
});
