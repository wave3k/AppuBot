/**
 * The server itself, loaded by index.ts once the update guard has run (see there for how to start it).
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createAgentRuntime } from '@appubot/agent-runtime';
import { createCore, type Core } from '../main/core/app';
import type { CorePaths } from '../main/core/context';
import { errMsg } from '../main/core/util';
import { fileLogger } from '../main/electron/logger';
import { UPDATE_EXIT_CODE, startAutoUpdate, type ServerControl } from './autoUpdate';
import { virtualScreen } from './virtualScreen';

// this file's folder (`src/server`), from the script Node was given: the same under tsx and as a bundle
const here = dirname(realpathSync(process.argv[1] ?? '.'));
const repoRoot = resolve(here, '../../../..');
const dataDir = resolve(process.env.APPUBOT_DATA_DIR ?? join(homedir(), '.appubot-server'));
const pidFile = join(dataDir, 'server.pid');
const linkFile = join(dataDir, 'pair-link.txt');
/** how long a printed pairing link is good for */
const PAIR_TTL_SEC = 600;

function version(): string {
  try { return (JSON.parse(readFileSync(join(here, '../../package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0'; } catch { return '0.0.0'; }
}

function paths(): CorePaths {
  return {
    dataDir,
    botsRoot: resolve(process.env.APPUBOT_BOTS_ROOT ?? join(homedir(), 'AppuBot')),
    filesDir: join(dataDir, 'files'),
    logsDir: join(dataDir, 'logs'),
    bridgePath: process.env.APPUBOT_BRIDGE_PATH ?? join(repoRoot, 'packages', 'mcp-bridge', 'dist', 'bridge.mjs'),
  };
}

const publicHosts = (process.env.APPUBOT_PUBLIC_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);

/** `pair`: asks the running server (by its pid file) for a new owner pairing link and prints it. */
async function pairCommand(): Promise<void> {
  if (!existsSync(pidFile)) { console.error(`No server is running with data in ${dataDir} (no ${pidFile}).`); process.exit(1); }
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  // (an empty file is a server that stopped; 0 or less would signal a whole process group)
  if (!Number.isInteger(pid) || pid <= 1) { console.error(`No server is running with data in ${dataDir}.`); process.exit(1); }
  const before = existsSync(linkFile) ? statSync(linkFile).mtimeMs : 0;
  try { process.kill(pid, 'SIGUSR2'); } catch (e) { console.error(`The server (pid ${pid}) isn't running: ${errMsg(e)}`); process.exit(1); }
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (existsSync(linkFile) && statSync(linkFile).mtimeMs > before) {
      console.log(readFileSync(linkFile, 'utf8').trim());
      return;
    }
  }
  console.error('The server did not answer. Look at its log.');
  process.exit(1);
}

async function printPairing(core: Core): Promise<void> {
  try {
    const info = await core.ctx.s.devices.startPairing(PAIR_TTL_SEC, { role: 'owner' });
    writeFileSync(linkFile, `${info.url}\n`, { mode: 0o600 });
    const line = '─'.repeat(72);
    console.log(`\n${line}\nPair your AppuBot app with this server (good for ${PAIR_TTL_SEC / 60} minutes, one device):\n\n  ${info.url}\n\nIn the app: the computer menu › Add a computer, and paste the link.${publicHosts.length ? '' : '\n(No APPUBOT_PUBLIC_HOSTS: only its Tailscale and local-network addresses are in it.)'}\n${line}\n`);
  } catch (e) {
    console.error('Making a pairing link failed:', errMsg(e));
  }
}

/**
 * The headless server's `secretBox`: a key file beside the data (0600, in the 0700 data folder), AES-256-GCM with a
 * fresh IV per secret — so the Vault, connector/cloud/self-hosted tokens are sealed at rest here too, not kept as
 * typed just because a server has no OS keychain. The `fb1:` prefix marks the format (a desktop's keychain-sealed
 * values never wear it); secrets saved unsealed before this existed are sealed on first read by their services.
 */
export function fileSecretBox(dir: string): { encrypt(plain: string): string; decrypt(sealed: string): string } {
  const keyFile = join(dir, 'secretbox.key');
  let key: Buffer;
  if (existsSync(keyFile)) {
    key = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex');
    if (key.length !== 32) throw new Error(`the secret box key in ${keyFile} is not 32 bytes: refusing to start rather than lose what's sealed with it`);
  } else {
    if (existsSync(join(dir, 'vault.json')) || existsSync(join(dir, 'apps.json'))) {
      console.error(`WARNING: ${keyFile} is missing and there is saved data: a new key is made, and the secrets sealed with the old one can't be opened. Put the old key back to get them.`);
    }
    key = randomBytes(32);
    writeFileSync(keyFile, key.toString('hex') + '\n', { mode: 0o600 });
  }
  return {
    encrypt: (plain) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return `fb1:${iv.toString('base64url')}:${ct.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}`;
    },
    decrypt: (sealed) => {
      const parts = sealed.split(':');
      if (parts.length !== 4 || parts[0] !== 'fb1') throw new Error('not a value this server sealed');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1]!, 'base64url'));
      decipher.setAuthTag(Buffer.from(parts[3]!, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(parts[2]!, 'base64url')), decipher.final()]).toString('utf8');
    },
  };
}

/** the pid of another server already running on this data, if any: two would overwrite each other's files */
function otherServer(): number | undefined {
  if (process.platform !== 'linux') return undefined;
  try {
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) return undefined;
    // a pid is reused: only one that runs a server counts
    return /server[\\/]index\.ts/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8')) ? pid : undefined;
  } catch { return undefined; }
}

async function main(): Promise<void> {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const other = otherServer();
  if (other) throw new Error(`a server is already running on ${dataDir} (pid ${other})`);
  const p = paths();
  mkdirSync(p.logsDir, { recursive: true });
  const log = fileLogger(p.logsDir, process.env.APPUBOT_DEBUG === '1');
  if (!existsSync(p.bridgePath)) log.warn(`the MCP bridge isn't built (${p.bridgePath}): run \`pnpm -C packages/mcp-bridge build\` first, or the bots have no tools`);

  // a screen for computer use: the display there is, else a virtual one (virtualScreen.ts)
  const screen = await virtualScreen(log);
  // what drives the updates is made once the core is up; its `server.*` methods reach it through this
  let updates: ServerControl | undefined;
  const core = createCore({
    serverControl: () => updates,
    ...(screen ? { importCua: (entry: '' | '/electron') => (entry ? import('@trycua/cua-driver/electron') : import('@trycua/cua-driver')) } : {}),
    paths: p,
    runtime: (hooks) => createAgentRuntime({ hooks, dataDir }),
    openExternal: (url) => { log.info(`a link to open (no browser here): ${url}`); },
    openTerminal: (command) => { log.info(`a command to run in a terminal (none here): ${command}`); },
    nativeNotify: (title, body) => { log.info(`notification: ${title}: ${body}`); },
    version: version(),
    hostName: process.env.APPUBOT_NAME?.trim() || hostname(),
    log,
    selfHosted: true,
    secretBox: fileSecretBox(dataDir),
    ...(publicHosts.length ? { publicHosts } : {}),
    // pairing doesn't need an AppuBot account here: the link printed below is the only way in
    accountRequired: false,
    threadOpeners: true,
    ...(process.env.APPUBOT_PORT ? { port: Number(process.env.APPUBOT_PORT) } : {}),
  });

  // reached from the internet: every peer is admitted, and gets nothing in the clear but the health line and the
  // end-to-end channel (gateway `plainLan`); without public hosts, the desktop's defaults (Tailscale, the local network)
  // taken back when the hosts are taken out: the bind there was before is noted beside the data
  const boundBefore = join(dataDir, 'bind-before-public');
  const g = core.ctx.s.settings.get().gateway;
  if (publicHosts.length) {
    if (g.bind !== 'all') {
      writeFileSync(boundBefore, g.bind);
      core.ctx.s.settings.update({ gateway: { ...g, bind: 'all' } });
    }
  } else if (existsSync(boundBefore)) {
    core.ctx.s.settings.update({ gateway: { ...g, bind: readFileSync(boundBefore, 'utf8').trim() as typeof g.bind } });
    rmSync(boundBefore, { force: true });
  }

  await core.start();
  writeFileSync(pidFile, String(process.pid), { mode: 0o600 });
  log.info(`AppuBot server ${version()} on port ${core.gateway.port}, data in ${dataDir}${publicHosts.length ? `, public at ${publicHosts.join(', ')}` : ''}`);

  // the first start (no device paired yet) prints a link at once; `pair` (SIGUSR2) prints a new one any time
  if (!core.ctx.s.devices.list().length) await printPairing(core);
  else console.log('Run `… server/index.ts pair` for a new pairing link.');
  process.on('SIGUSR2', () => { void printPairing(core); });

  let stopping = false;
  const stop = (sig: string, code = 0): void => {
    if (stopping) return;
    stopping = true;
    log.info(`stopping (${sig})`);
    void Promise.race([core.stop(), new Promise((r) => setTimeout(r, 8000))]).finally(() => {
      screen?.stop();
      try { if (readFileSync(pidFile, 'utf8').trim() === String(process.pid)) writeFileSync(pidFile, ''); } catch { /* fine */ }
      process.exit(code);
    });
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  // new commits on its branch: pulled and set up while no bot is at work, then a restart by the service manager
  updates = startAutoUpdate({
    repoRoot,
    dataDir,
    log,
    busy: () => core.ctx.s.tasks.busy() || core.ctx.store.threads.list().some((t) => core.ctx.s.chat.isBusy(t.id)),
    restart: () => stop('update', UPDATE_EXIT_CODE),
  });
}

if (process.argv[2] === 'pair') void pairCommand();
else void main().catch((e) => { console.error('AppuBot server failed to start:', e); process.exit(1); });
