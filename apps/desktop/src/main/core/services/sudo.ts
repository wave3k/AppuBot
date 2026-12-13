/**
 * sudo for the bots the person gives it to (`Bot.sudo`, 2026-12-13). The computer's password stays with AppuBot:
 * `<dataDir>/sudo.json` (0600, sealed with the keychain when there is one), set from the bot's panel and checked
 * with sudo first.
 *
 * A bot with sudo gets, in its agent's environment, a `sudo` of AppuBot's first on its PATH (`<dataDir>/sudo-bin`):
 * the real sudo with `-A -k`, so sudo asks AppuBot's askpass for the password on every command (never a cached
 * one). The askpass reads the command from the sudo that started it (its parent process: what really runs, not what
 * the bot says), and asks the gateway (`POST /agent/sudo`, with the session's token). AppuBot answers with the
 * password only for a bot whose access is on: at `ask`, once the person said yes to that command (its approval card,
 * or one the askpass opens itself), at `trust` at once. The floor (`neverAllowed`) holds here too. A bot without
 * access has none of this: sudo then has no password to get, and fails.
 */
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { FLOOR_TEXT, neverAllowed, type Bot } from '@appubot/protocol';
import type { AgentContext } from '../auth';
import type { CoreCtx } from '../context';
import { writeFileAtomic } from '../store';
import { RpcError } from '../util';
import { t } from '../i18n';
import { defaultBridgeLauncher } from './bridgeEnv';

const FILE = 'sudo.json';
const BIN = 'sudo-bin';
/** after the person's yes to a command with sudo, its sudo calls get the password this long (`sudo a && sudo b`) */
const GRANT_MS = 90_000;
/** where sudo usually is; the first one there is the one AppuBot's own `sudo` runs */
const SUDO_PATHS = ['/usr/bin/sudo', '/bin/sudo', '/usr/local/bin/sudo', '/run/wrappers/bin/sudo', '/opt/homebrew/bin/sudo'];

interface Sealed { v: string; enc?: boolean }

/** The real sudo, or undefined where there is none (Windows, a container without it). */
export function realSudo(): string | undefined {
  if (process.platform === 'win32') return undefined;
  return SUDO_PATHS.find((p) => existsSync(p));
}

/** What the askpass runs: the command line of the sudo that started it, sent to AppuBot; the password back on stdout. */
const ASKPASS_JS = `'use strict';
// AppuBot's askpass for sudo: AppuBot hands over the password only once the person allowed the command
const fs = require('fs'), http = require('http'), cp = require('child_process');
let command = '';
try { command = fs.readFileSync('/proc/' + process.ppid + '/cmdline', 'utf8').split('\\0').filter(Boolean).join(' '); }
catch { try { command = cp.execFileSync('ps', ['-o', 'args=', '-p', String(process.ppid)], { encoding: 'utf8' }).trim(); } catch {} }
const fail = (m) => { process.stderr.write('AppuBot: ' + m + '\\n'); process.exit(1); };
let url;
try { url = new URL(process.env.APPUBOT_SUDO_URL || ''); } catch { fail('sudo is not available to this bot'); }
const body = JSON.stringify({ command });
const req = http.request(url, { method: 'POST', headers: { authorization: 'Bearer ' + (process.env.APPUBOT_SUDO_TOKEN || ''), 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
  let d = '';
  res.setEncoding('utf8');
  res.on('data', (c) => { d += c; });
  res.on('end', () => {
    let o = {};
    try { o = JSON.parse(d); } catch {}
    if (res.statusCode === 200 && typeof o.password === 'string') { process.stdout.write(o.password + '\\n'); process.exit(0); }
    fail(o.error || 'sudo was refused');
  });
});
req.on('error', (e) => fail(e.message));
req.end(body);
`;

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export class SudoService {
  /** threads whose person said yes to a command with sudo, until when */
  private grants = new Map<string, number>();

  constructor(private ctx: CoreCtx) {}

  private get file(): string { return join(this.ctx.paths.dataDir, FILE); }
  private get bin(): string { return join(this.ctx.paths.dataDir, BIN); }

  supported(): boolean { return !this.ctx.deps.cloud && !!realSudo(); }

  status(): { supported: boolean; saved: boolean; user: string } {
    return { supported: this.supported(), saved: !!this.password(), user: safeUser() };
  }

  /** Saves the password once sudo takes it (`sudo -S -k -v`), or forgets it (null). */
  async setPassword(password: string | null): Promise<{ saved: boolean }> {
    if (password === null) {
      rmSync(this.file, { force: true });
      return { saved: false };
    }
    const sudo = realSudo();
    if (!sudo || this.ctx.deps.cloud) throw new RpcError('unavailable', t('main.sudo.unsupported'));
    if (!(await checkPassword(sudo, password))) throw new RpcError('invalid_params', t('main.sudo.wrong', { user: safeUser() }));
    const box = this.ctx.deps.secretBox;
    const sealed: Sealed = box ? { v: box.encrypt(password), enc: true } : { v: password };
    writeFileAtomic(this.file, JSON.stringify(sealed), 0o600);
    return { saved: true };
  }

  private password(): string | undefined {
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8')) as Sealed;
      if (!s.enc) return s.v || undefined;
      return this.ctx.deps.secretBox?.decrypt(s.v) || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The environment that gives a bot's agent AppuBot's sudo (`token`: its session's), or undefined for a bot without
   * access: its agent starts with none of it.
   */
  envFor(bot: Pick<Bot, 'sudo'>, token: string): Record<string, string> | undefined {
    if (!bot.sudo || bot.sudo === 'off' || !this.supported()) return undefined;
    const bin = this.writeBin();
    if (!bin) return undefined;
    return {
      APPUBOT_PATH_FIRST: bin,
      SUDO_ASKPASS: join(bin, 'askpass'),
      APPUBOT_SUDO_URL: `http://127.0.0.1:${this.ctx.gateway.port}/agent/sudo`,
      APPUBOT_SUDO_TOKEN: token,
    };
  }

  /** AppuBot's `sudo` and askpass, written (again) with this run's sudo and launcher. */
  private writeBin(): string | undefined {
    const sudo = realSudo();
    if (!sudo) return undefined;
    const bin = this.bin;
    try {
      mkdirSync(bin, { recursive: true, mode: 0o700 });
      const launcher = this.ctx.deps.bridgeLauncher ?? defaultBridgeLauncher();
      const env = Object.entries(launcher.env).map(([k, v]) => `${k}=${sh(v)} `).join('');
      writeFileAtomic(join(bin, 'askpass.cjs'), ASKPASS_JS, 0o700);
      writeFileAtomic(join(bin, 'askpass'), `#!/bin/sh\n# AppuBot: sudo's askpass (see askpass.cjs)\nexec env ${env}${sh(launcher.command)} ${sh(join(bin, 'askpass.cjs'))}\n`, 0o700);
      writeFileAtomic(join(bin, 'sudo'), `#!/bin/sh\n# AppuBot: sudo asks AppuBot for the password on every command (the person allows it; the bot never sees it)\nexec ${sh(sudo)} -A -k "$@"\n`, 0o700);
      for (const f of ['askpass', 'sudo', 'askpass.cjs']) chmodSync(join(bin, f), 0o700);
      return bin;
    } catch (e) {
      this.ctx.log.warn('could not write AppuBot\'s sudo', e instanceof Error ? e.message : String(e));
      return undefined;
    }
  }

  /** The person said yes to a command with sudo in `threadId`: its sudo calls get the password for a moment. */
  grant(threadId: string): void { this.grants.set(threadId, Date.now() + GRANT_MS); }
  /** the turn is over: what it was allowed ends with it */
  endTurn(threadId: string): void { this.grants.delete(threadId); }

  /** The askpass's question (`POST /agent/sudo`): the password, or why not. */
  async askpass(agent: AgentContext, command: string): Promise<{ password: string } | { error: string }> {
    const bot = this.ctx.s.bots.get(agent.botId);
    const access = bot?.sudo ?? 'off';
    if (!bot || access === 'off') return { error: t('main.sudo.off') };
    // the floor reads through sudo and its options itself
    const floor = neverAllowed(command, homedir());
    if (floor) return { error: t('main.sudo.floor', { why: FLOOR_TEXT[floor] }) };
    const password = this.password();
    if (!password) return { error: t('main.sudo.noPassword') };
    if (access === 'trust') return { password };
    const until = this.grants.get(agent.threadId);
    if (until && until > Date.now()) return { password };
    const ok = await this.ctx.s.chat.confirmSudo(agent.threadId, shownCommand(command));
    if (!ok) return { error: t('main.sudo.refused') };
    this.grant(agent.threadId);
    return { password };
  }
}

/** the command as the person reads it: AppuBot's own `-A -k` taken off */
export function shownCommand(command: string): string {
  return command.replace(/^(\S*sudo)\s+-A\s+-k(?=\s|$)/, 'sudo').trim() || 'sudo';
}

function safeUser(): string {
  try { return userInfo().username; } catch { return process.env.USER ?? ''; }
}

/** Whether sudo takes `password` (a fresh check: no cached credentials count). */
function checkPassword(sudo: string, password: string): Promise<boolean> {
  return new Promise((resolve) => {
    const p = spawn(sudo, ['-S', '-k', '-v', '-p', ''], { stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, LC_ALL: 'C' } });
    const timer = setTimeout(() => { p.kill(); resolve(false); }, 15_000);
    p.on('error', () => { clearTimeout(timer); resolve(false); });
    p.on('exit', (code) => { clearTimeout(timer); resolve(code === 0); });
    p.stdin.end(`${password}\n`);
  });
}
