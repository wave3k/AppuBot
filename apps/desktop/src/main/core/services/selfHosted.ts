/**
 * Self-hosted computers (protocol `selfHosted.ts`): other AppuBots this computer pairs with and the window switches
 * to, a VPS running the headless server or another PC running the app. Pairing takes the other computer's pairing
 * link (`appubot://pair?h=…&p=…&c=…&k=…`): its addresses are tried in turn (a health check first, so an address that
 * doesn't answer costs seconds, not the pairing's timeout), and on the first that answers `POST /api/pair` goes through
 * the end-to-end channel at `<address>/secure` with the link's key pinned, exactly as a phone pairs on the same Wi-Fi.
 * Nothing goes through AppuBot's servers.
 *
 * Kept in `<dataDir>/self-hosted.json` (0600), each device token sealed with the OS keychain where there is one
 * (`deps.secretBox`). The window reads a token only through `connection` (owner only, never in an event).
 */
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { checkHealth, cloudDirectUrl, directSession, relayFetch } from '@appubot/client';
import {
  SELF_HOSTED_MAX, fromBase64Url, hostUrl, newId, parsePairUrl, selfHostedTarget,
  type CloudConnection, type PairResponse, type SelfHostedComputer, type SelfHostedList,
} from '@appubot/protocol';
import type { CoreCtx } from '../context';
import { writeFileAtomic } from '../store';
import { errMsg, RpcError } from '../util';
import { t } from '../i18n';

interface StoredComputer {
  id: string;
  /** the person's own name for it (absent: `hostName`) */
  name?: string;
  hostName: string;
  publicUrl: string;
  /** the other computer's X25519 key (base64url), pinned for its channel */
  key: string;
  token: string;
  sealed: boolean;
  deviceId: string;
  role: 'owner' | 'full' | 'limited';
  pairedAt: number;
}

interface StoredFile { v: 1; computers: StoredComputer[] }

/** how long one address may take to answer its health line before the next is tried */
const HEALTH_TIMEOUT_MS = 4000;
/** the pairing itself: the channel's handshake and `/api/pair` */
const PAIR_TIMEOUT_MS = 30_000;

/** An address typed by the person: a scheme added when missing (`http:`), the path dropped; null when it isn't one. */
export function normalizeBaseUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

/** The addresses a pairing tries, in order: the one the person typed, else the link's own. */
export function pairCandidates(link: { hosts: string[]; port: number }, url?: string): string[] {
  if (url) {
    const one = normalizeBaseUrl(url);
    return one ? [one] : [];
  }
  return [...new Set(link.hosts.map((h) => hostUrl(h, link.port)))];
}

export class SelfHostedService {
  private items: StoredComputer[];

  constructor(private ctx: CoreCtx) {
    this.items = this.read();
  }

  private get file(): string { return join(this.ctx.paths.dataDir, 'self-hosted.json'); }

  private read(): StoredComputer[] {
    try {
      if (!existsSync(this.file)) return [];
      const f = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<StoredFile>;
      return Array.isArray(f.computers) ? f.computers.filter((c) => c && typeof c.id === 'string' && typeof c.token === 'string' && typeof c.publicUrl === 'string') : [];
    } catch (e) {
      this.ctx.log.warn('self-hosted: reading the computers failed', errMsg(e));
      // set aside, so the next save doesn't write over it
      try { renameSync(this.file, `${this.file}.corrupt-${Date.now()}`); } catch { /* gone or locked */ }
      return [];
    }
  }

  private save(): void {
    try {
      writeFileAtomic(this.file, JSON.stringify({ v: 1, computers: this.items } satisfies StoredFile), 0o600);
    } catch (e) {
      this.ctx.log.warn('self-hosted: saving the computers failed', errMsg(e));
    }
    this.ctx.bus.emit('selfHosted.updated', this.list());
  }

  private seal(plain: string): { value: string; sealed: boolean } {
    const box = this.ctx.deps.secretBox;
    if (!box) return { value: plain, sealed: false };
    try { return { value: box.encrypt(plain), sealed: true }; } catch (e) { this.ctx.log.warn('self-hosted: sealing a token failed; kept as is', errMsg(e)); return { value: plain, sealed: false }; }
  }

  private open(c: StoredComputer): string | null {
    if (!c.sealed) return c.token;
    try { return this.ctx.deps.secretBox?.decrypt(c.token) ?? null; } catch (e) { this.ctx.log.warn('self-hosted: opening a token failed', errMsg(e)); return null; }
  }

  private find(id: string): StoredComputer {
    const c = this.items.find((x) => x.id === id);
    if (!c) throw new RpcError('not_found', t('main.selfHosted.notFound'));
    return c;
  }

  private publicOf(c: StoredComputer): SelfHostedComputer {
    return { id: c.id, name: c.name || c.hostName, hostName: c.hostName, publicUrl: c.publicUrl, role: c.role, pairedAt: c.pairedAt };
  }

  list(): SelfHostedList {
    return { computers: this.items.map((c) => this.publicOf(c)) };
  }

  /** Pair with another AppuBot from its pairing link (see the file's note). */
  async add(p: { link: string; url?: string; name?: string }): Promise<SelfHostedComputer> {
    const link = parsePairUrl(p.link.trim());
    if (!link) throw new RpcError('bad_link', t('main.selfHosted.badLink'));
    const key = link.connectKey ? fromBase64Url(link.connectKey) : null;
    if (!key || key.length !== 32) throw new RpcError('bad_link', t('main.selfHosted.noKey'));
    const candidates = pairCandidates(link, p.url);
    if (!candidates.length) throw new RpcError('bad_url', t('main.selfHosted.badUrl'));
    const again = this.items.find((c) => c.key === link.connectKey);
    if (!again && this.items.length >= SELF_HOSTED_MAX) throw new RpcError('too_many', t('main.selfHosted.tooMany', { max: SELF_HOSTED_MAX }));

    // the first address whose health line answers (all asked at once), else each in turn for the pairing itself
    const fetchImpl = this.ctx.deps.fetch ?? fetch;
    const answering = await Promise.all(candidates.map((u) => checkHealth(u, fetchImpl, HEALTH_TIMEOUT_MS).then((h) => (h.ok ? u : null)).catch(() => null)));
    const order = [...answering.filter((u): u is string => !!u), ...candidates.filter((u) => !answering.includes(u))];

    const deviceId = this.ctx.s.cloudAccount.pairId();
    const device = { id: deviceId, name: this.ctx.deps.hostName.slice(0, 80) || 'My computer', platform: 'desktop' as const, appVersion: this.ctx.deps.version };
    let lastError = '';
    for (const base of order) {
      const session = directSession({ url: cloudDirectUrl(base), macKey: key, WebSocketImpl: WebSocket, idleMs: 1000, requestTimeoutMs: PAIR_TIMEOUT_MS, log: (...a) => this.ctx.log.debug('self-hosted pair', a.map(String).join(' ')) });
      let res: Response;
      try {
        res = await relayFetch(session)(`${base}/api/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: link.code, device }) });
      } catch (e) {
        lastError = errMsg(e);
        this.ctx.log.info(`self-hosted: ${base} unreachable: ${lastError}`);
        session.close();
        continue;
      }
      try {
        const text = await res.text();
        let body: PairResponse | { error?: string };
        try { body = text ? (JSON.parse(text) as PairResponse | { error?: string }) : {}; } catch { body = { error: text.slice(0, 200) }; }
        // the computer answered: a refusal (wrong or used code, too many devices) is final, no other address will do better
        if (!res.ok || !('token' in body)) {
          throw new RpcError(res.status === 409 ? 'device_limit' : 'pair_failed', t('main.selfHosted.refused', { name: link.hostName, error: ('error' in body && body.error) || `HTTP ${res.status}` }));
        }
        const sealed = this.seal(body.token);
        const stored: StoredComputer = {
          id: again?.id ?? newId('sh').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60),
          ...(p.name?.trim() ? { name: p.name.trim() } : again?.name ? { name: again.name } : {}),
          hostName: body.hostName || link.hostName,
          publicUrl: base,
          key: link.connectKey!,
          token: sealed.value,
          sealed: sealed.sealed,
          deviceId: body.deviceId,
          role: body.role,
          pairedAt: Date.now(),
        };
        this.items = again ? this.items.map((c) => (c.id === again.id ? stored : c)) : [...this.items, stored];
        this.save();
        this.ctx.log.info(`self-hosted: paired with ${stored.hostName} at ${base} as ${body.role}`);
        return this.publicOf(stored);
      } finally {
        session.close();
      }
    }
    throw new RpcError('unreachable', t('main.selfHosted.unreachable', { name: link.hostName, error: lastError || '—' }));
  }

  rename(id: string, name: string): SelfHostedComputer {
    const c = this.find(id);
    c.name = name.trim();
    this.save();
    return this.publicOf(c);
  }

  remove(id: string): { ok: true } {
    this.find(id);
    this.items = this.items.filter((c) => c.id !== id);
    this.save();
    return { ok: true };
  }

  /** The computer's channel socket (`<publicUrl>/secure`), for the gateway's pipe from the window; null: not paired. */
  /** Each computer's health line, asked at once: up (and how long it took) or down. */
  async status(only?: string): Promise<{ computers: Record<string, { up: boolean; ms?: number }> }> {
    const fetchImpl = this.ctx.deps.fetch ?? fetch;
    const out: Record<string, { up: boolean; ms?: number }> = {};
    await Promise.all(this.items.filter((c) => !only || c.id === only).map(async (c) => {
      const at = Date.now();
      const ok = await checkHealth(c.publicUrl, fetchImpl, HEALTH_TIMEOUT_MS).then((h) => h.ok).catch(() => false);
      out[c.id] = ok ? { up: true, ms: Date.now() - at } : { up: false };
    }));
    return { computers: out };
  }

  channelUrl(id: string): string | null {
    const c = this.items.find((x) => x.id === id);
    return c ? cloudDirectUrl(c.publicUrl) : null;
  }

  /** How the window reaches it (null: its token can't be opened). Owner only; never in an event. */
  connection(id: string): CloudConnection | null {
    const c = this.find(id);
    const token = this.open(c);
    if (!token) return null;
    return { publicUrl: c.publicUrl, key: c.key, token, deviceId: c.deviceId, hostName: c.name || c.hostName, role: c.role === 'owner' ? 'owner' : 'full', pairedAt: c.pairedAt, team: selfHostedTarget(c.id) };
  }
}
