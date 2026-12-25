import { describe, expect, it, vi } from 'vitest';
import { BackgroundTasksService } from './bgTasks';

function setup() {
  const ownTurn = vi.fn(() => 'msg');
  const ctx = {
    s: { bots: { require: () => ({ id: 'bot_1', name: 'Ada', workspace: process.cwd() }) }, threads: { get: () => ({ id: 't1' }) }, chat: { ownTurn } },
    log: { info: () => undefined, warn: () => undefined },
  } as never;
  return { svc: new BackgroundTasksService(ctx), ownTurn, a: { botId: 'bot_1', threadId: 't1' } as never };
}

const until = async (test: () => boolean) => { for (let i = 0; i < 200 && !test(); i++) await new Promise((r) => setTimeout(r, 25)); };

describe('a bot\'s background tasks', () => {
  it('wakes the bot with the output when the command ends', async () => {
    const { svc, ownTurn, a } = setup();
    const id = await svc.start(a, { command: 'echo hello-from-task', name: 'Say hello' });
    await until(() => ownTurn.mock.calls.length > 0);
    const [thread, text, o] = ownTurn.mock.calls[0] as unknown as [string, string, { notify: boolean; note: { task: { id: string; state: string } } }];
    expect(thread).toBe('t1');
    expect(text).toContain('hello-from-task');
    expect(o.notify).toBe(true);
    expect(o.note.task).toEqual({ id, name: 'Say hello', state: 'done' });
    expect(svc.output(a, id)).toMatch(/status: completed, exit code 0/);
  });

  it('wakes it on a watched line while the command runs, and stops quietly', async () => {
    const { svc, ownTurn, a } = setup();
    const id = await svc.start(a, { command: 'echo ready on 3000; sleep 30', notifyOn: 'ready on' });
    await until(() => ownTurn.mock.calls.length > 0);
    expect((ownTurn.mock.calls[0] as unknown as [string, string])[1]).toContain('ready on 3000');
    expect(svc.stop(a, id)).toMatch(/killed/);
    await new Promise((r) => setTimeout(r, 200));
    expect(ownTurn).toHaveBeenCalledTimes(1);
  });

  it('gives up on a pattern that would freeze everything, and still says when the command ends', async () => {
    const { svc, ownTurn, a } = setup();
    const t0 = Date.now();
    const id = await svc.start(a, { command: 'echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!', notifyOn: '(a+)+$' });
    await until(() => ownTurn.mock.calls.length > 0);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(ownTurn).toHaveBeenCalledTimes(1);
    expect(svc.output(a, id)).toContain('takes too long');
  });
});
