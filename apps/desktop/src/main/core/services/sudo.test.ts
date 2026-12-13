import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Bot } from '@appubot/protocol';
import { SudoService, realSudo, shownCommand } from './sudo';

function setup(sudo: Bot['sudo'], { password = 'hunter2', yes = true } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'sudo-'));
  if (password) writeFileSync(join(dataDir, 'sudo.json'), JSON.stringify({ v: password }));
  const confirmSudo = vi.fn(async () => yes);
  const ctx = {
    paths: { dataDir }, deps: {}, gateway: { port: 7890 }, log: { warn() {}, info() {} },
    s: { bots: { get: (id: string) => (id === 'b1' ? { id: 'b1', sudo } : undefined) }, chat: { confirmSudo } },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { svc: new SudoService(ctx as any), confirmSudo, dataDir };
}
const agent = { threadId: 't1', botId: 'b1' };

describe('sudo for bots', () => {
  it('refuses a bot without it', async () => {
    const { svc, confirmSudo } = setup(undefined);
    expect(await svc.askpass(agent, '/usr/bin/sudo -A -k ls')).toHaveProperty('error');
    expect(confirmSudo).not.toHaveBeenCalled();
  });

  it('asks the person before each command at ask, then lets that command\'s other sudo calls through', async () => {
    const { svc, confirmSudo } = setup('ask');
    expect(await svc.askpass(agent, '/usr/bin/sudo -A -k apt update')).toEqual({ password: 'hunter2' });
    expect(confirmSudo).toHaveBeenCalledWith('t1', 'sudo apt update');
    expect(await svc.askpass(agent, '/usr/bin/sudo -A -k apt install htop')).toEqual({ password: 'hunter2' });
    expect(confirmSudo).toHaveBeenCalledTimes(1);
    svc.endTurn('t1');
    await svc.askpass(agent, '/usr/bin/sudo -A -k reboot');
    expect(confirmSudo).toHaveBeenCalledTimes(2);
  });

  it('gives nothing when the person says no', async () => {
    const { svc } = setup('ask', { yes: false });
    expect(await svc.askpass(agent, 'sudo -A -k ls')).toHaveProperty('error');
  });

  it('follows the level at trust, without a card', async () => {
    const { svc, confirmSudo } = setup('trust');
    expect(await svc.askpass(agent, 'sudo -A -k ls')).toEqual({ password: 'hunter2' });
    expect(confirmSudo).not.toHaveBeenCalled();
  });

  it('holds the floor even with sudo', async () => {
    const { svc, confirmSudo } = setup('trust');
    expect(await svc.askpass(agent, '/usr/bin/sudo -A -k rm -rf /')).toHaveProperty('error');
    expect(await svc.askpass(agent, 'sudo -A -k -u root rm -rf /')).toHaveProperty('error');
    expect(confirmSudo).not.toHaveBeenCalled();
  });

  it('says so when no password is saved', async () => {
    const { svc } = setup('trust', { password: '' });
    expect(await svc.askpass(agent, 'sudo -A -k ls')).toHaveProperty('error');
  });

  it.skipIf(!realSudo())('gives only a bot with access its own sudo, private to the user', () => {
    const { svc, dataDir } = setup('ask');
    expect(svc.envFor({ sudo: 'off' }, 'tok')).toBeUndefined();
    expect(svc.envFor({}, 'tok')).toBeUndefined();
    const env = svc.envFor({ sudo: 'ask' }, 'tok')!;
    expect(env.APPUBOT_PATH_FIRST).toBe(join(dataDir, 'sudo-bin'));
    expect(env.APPUBOT_SUDO_TOKEN).toBe('tok');
    expect(env.APPUBOT_SUDO_URL).toBe('http://127.0.0.1:7890/agent/sudo');
    const wrapper = readFileSync(join(dataDir, 'sudo-bin', 'sudo'), 'utf8');
    expect(wrapper).toContain(`'${realSudo()}' -A -k "$@"`);
    expect(statSync(join(dataDir, 'sudo-bin', 'askpass')).mode & 0o777).toBe(0o700);
  });

  it('shows the command without AppuBot\'s own options', () => {
    expect(shownCommand('/usr/bin/sudo -A -k systemctl restart nginx')).toBe('sudo systemctl restart nginx');
  });
});
