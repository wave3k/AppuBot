/**
 * The bots reached from outside the app (protocol `outside.ts`, Settings › API): the keys, and the MCP mode's access.
 * The HTTP side is `outsideRoutes.ts`.
 *
 *  - A bot's key opens that bot alone. It is shown once (`createKey`) and kept here as its hash; making another
 *    replaces it, `revokeKey` ends it, and deleting the bot ends it too.
 *  - The MCP mode's key opens every bot. The MCP server (`packages/mcp-bridge/src/outside.ts`, run by an MCP client on
 *    this computer) reads it, with where the gateway is, from `MCP_ACCESS_FILE` in the data folder (0600), which
 *    exists only while the MCP switch is on and is written again at each launch (the gateway's port may move).
 *
 * Both count only from this computer (route `local`), or from Tailscale too while `tailscale` is on: never from the
 * Wi-Fi, AppuBot Connect or an AppuBot Cloud computer's public port. None of it runs on an AppuBot Cloud computer.
 */
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { timingSafeEqual } from 'node:crypto';
import { API_PATH, BOT_KEY_PREFIX, MCP_KEY_PREFIX, type ApiKeyGrant, type ApiStatus, type NetRoute } from '@appubot/protocol';
import type { CoreCtx } from '../context';
import { JsonFile, writeFileAtomic } from '../store';
import { errMsg, randomToken, RpcError, sha256 } from '../util';
import { defaultBridgeLauncher } from './bridgeEnv';

interface StoredKey { botId: string; hash: string; hint: string; createdAt: number; lastUsedAt?: number }
/** `mcp`: the MCP mode's key while it is on (the MCP server must read it, so it is kept as it is, in this 0600 file) */
interface ApiFile { keys: StoredKey[]; mcp?: { key: string; createdAt: number }; tailscale?: boolean }

/** where the MCP server finds the gateway and its key, in the data folder */
export const MCP_ACCESS_FILE = 'mcp-access.json';
/** the MCP server's file beside the agents' bridge (`CorePaths.bridgePath`) */
export const MCP_SERVER_FILE = 'outside.mjs';
/** a key's last use is saved at most this often */
const USED_EVERY_MS = 60_000;

/** Who a key is: one bot's (`botId`), or the MCP mode's, which reaches every bot. */
export interface ApiCaller { botId?: string }

/** this computer's Tailscale address (100.64.0.0/10), if it is on a tailnet */
function tailscaleAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [x, y] = a.address.split('.').map(Number);
      if (x === 100 && y! >= 64 && y! <= 127) return a.address;
    }
  }
  return undefined;
}

const hintOf = (key: string): string => `${key.slice(0, BOT_KEY_PREFIX.length)}…${key.slice(-4)}`;

export class OutsideApiService {
  private file: JsonFile<ApiFile>;

  constructor(private ctx: CoreCtx) {
    this.file = new JsonFile<ApiFile>(join(ctx.paths.dataDir, 'api.json'), () => ({ keys: [] }), 150, ctx.log, (raw) => {
      const r = raw as Partial<ApiFile>;
      return {
        keys: Array.isArray(r.keys) ? r.keys.filter((k) => k && typeof k.botId === 'string' && typeof k.hash === 'string') : [],
        ...(r.mcp && typeof r.mcp.key === 'string' ? { mcp: r.mcp } : {}),
        ...(r.tailscale === true ? { tailscale: true } : {}),
      };
    }, 0o600);
  }

  private get accessPath(): string { return join(this.ctx.paths.dataDir, MCP_ACCESS_FILE); }
  private get url(): string { return `http://127.0.0.1:${this.ctx.gateway.port}`; }
  private assertHere(): void {
    if (this.ctx.deps.cloud) throw new RpcError('unavailable', 'Not on an AppuBot computer.');
  }

  /** At launch, once the gateway listens: keys of bots gone are dropped, and the MCP access names this run's port. */
  start(): void {
    if (this.ctx.deps.cloud) return;
    const bots = new Set(this.ctx.s.bots.list().map((b) => b.id));
    if (this.file.get().keys.some((k) => !bots.has(k.botId))) this.file.update((f) => { f.keys = f.keys.filter((k) => bots.has(k.botId)); });
    if (this.file.get().mcp) this.writeAccess();
    else rmSync(this.accessPath, { force: true });
  }

  /** this computer's MCP clients' config for an MCP server run here that reads `access` (a file of {url, key}) */
  private mcpConfigFor(name: string, access: string): string {
    const launcher = defaultBridgeLauncher();
    return JSON.stringify({
      mcpServers: {
        [name]: {
          command: launcher.command,
          args: [join(dirname(this.ctx.paths.bridgePath), MCP_SERVER_FILE)],
          env: { ...launcher.env, APPUBOT_MCP_ACCESS: access },
        },
      },
    }, null, 2);
  }

  /** The MCP mode from another computer of the person's, over Tailscale (`api.mcpAccess`). */
  mcpAccess(): { url: string; key: string } {
    this.assertHere();
    const f = this.file.get();
    const ip = tailscaleAddress();
    if (!f.mcp) throw new RpcError('invalid_params', 'Turn the MCP server on first.');
    if (!f.tailscale || !ip) throw new RpcError('invalid_params', 'Turn on access over Tailscale first.');
    return { url: `http://${ip}:${this.ctx.gateway.port}`, key: f.mcp.key };
  }

  /**
   * A server of the person's MCP mode, used from this computer (`api.useRemote`): its access in a file of its own here
   * (0600, like this computer's), and the config for this computer's MCP clients.
   */
  useRemote(p: { name: string; url: string; key: string }): { mcpConfig: string } {
    this.assertHere();
    const u = new URL(p.url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new RpcError('invalid_params', 'An http address.');
    const slug = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'server';
    const access = join(this.ctx.paths.dataDir, `mcp-access-${slug}.json`);
    writeFileAtomic(access, JSON.stringify({ url: u.origin, key: p.key }), 0o600);
    return { mcpConfig: this.mcpConfigFor(`appubot-${slug}`, access) };
  }

  status(): ApiStatus {
    this.assertHere();
    const f = this.file.get();
    const bots = new Set(this.ctx.s.bots.list().map((b) => b.id));
    const mcpConfig = this.mcpConfigFor('appubot', this.accessPath);
    return {
      keys: f.keys.filter((k) => bots.has(k.botId)).map((k) => ({ botId: k.botId, hint: k.hint, createdAt: k.createdAt, ...(k.lastUsedAt ? { lastUsedAt: k.lastUsedAt } : {}) })),
      mcp: !!f.mcp,
      tailscale: !!f.tailscale,
      url: `${this.url}${API_PATH}`,
      ...(f.tailscale && tailscaleAddress() ? { tailscaleUrl: `http://${tailscaleAddress()}:${this.ctx.gateway.port}${API_PATH}` } : {}),
      mcpConfig,
    };
  }

  createKey(botId: string): ApiKeyGrant {
    this.assertHere();
    this.ctx.s.bots.require(botId);
    const key = `${BOT_KEY_PREFIX}${randomToken(32)}`;
    this.file.update((f) => { f.keys = [...f.keys.filter((k) => k.botId !== botId), { botId, hash: sha256(key), hint: hintOf(key), createdAt: Date.now() }]; });
    this.file.flush();
    return { key, status: this.status() };
  }

  revokeKey(botId: string): ApiStatus {
    this.assertHere();
    this.file.update((f) => { f.keys = f.keys.filter((k) => k.botId !== botId); });
    this.file.flush();
    return this.status();
  }

  set(p: { mcp?: boolean; tailscale?: boolean }): ApiStatus {
    this.assertHere();
    this.file.update((f) => {
      if (p.tailscale !== undefined) { if (p.tailscale) f.tailscale = true; else delete f.tailscale; }
      if (p.mcp === true && !f.mcp) f.mcp = { key: `${MCP_KEY_PREFIX}${randomToken(32)}`, createdAt: Date.now() };
      if (p.mcp === false) delete f.mcp;
    });
    this.file.flush();
    if (this.file.get().mcp) this.writeAccess();
    else rmSync(this.accessPath, { force: true });
    return this.status();
  }

  private writeAccess(): void {
    const mcp = this.file.get().mcp;
    if (!mcp) return;
    try { writeFileAtomic(this.accessPath, JSON.stringify({ url: this.url, key: mcp.key }), 0o600); }
    catch (e) { this.ctx.log.warn('writing the MCP access failed', errMsg(e)); }
  }

  /** Who a key is, for a request that reached the gateway by `route`; null when it opens nothing from there. */
  verify(key: string | undefined, route: NetRoute): ApiCaller | null {
    if (!key || this.ctx.deps.cloud) return null;
    const f = this.file.get();
    if (route !== 'local' && !(route === 'tailscale' && f.tailscale)) return null;
    if (f.mcp && key.length === f.mcp.key.length && timingSafeEqual(Buffer.from(key), Buffer.from(f.mcp.key))) return {};
    const hash = sha256(key);
    const k = f.keys.find((x) => x.hash === hash);
    if (!k || !this.ctx.s.bots.get(k.botId)) return null;
    const now = Date.now();
    if (!k.lastUsedAt || now - k.lastUsedAt > USED_EVERY_MS) this.file.update(() => { k.lastUsedAt = now; });
    return { botId: k.botId };
  }

  flush(): void { this.file.flush(); }
}
