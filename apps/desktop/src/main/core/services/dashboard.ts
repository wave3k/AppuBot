/**
 * The Dashboard (protocol dashboard.ts): its cards, kept in `<dataDir>/dashboard.json` (written whole and atomically,
 * `JsonFile`), and their refreshes. A card's source (a URL read, or a command run in its bot's folder) runs on its
 * interval with no model asked, but only while the person's Allow for that exact URL or command stands: the Allow is
 * kept apart from the card (`allowed`: card id → the source's key), only `dashboard.allow` writes it (the computer's
 * own window, handlers.ts), and a source a bot changes no longer matches it, so it pauses until allowed again. A
 * command gets a bare environment (the login PATH and the few variables a shell needs), never AppuBot's own. Refreshes
 * are at least DASHBOARD_REFRESH_MIN_S apart, and one that fails waits twice as long each time, up to
 * DASHBOARD_BACKOFF_MAX_S. A card's origins on the internet (an interactive card's, a linked picture's or video's) wait for
 * the same kind of Allow (`allowedNetwork`: card id → the origins' key, `dashboard.allowNetwork`); until then the card's
 * page (`/dashboard-pages/:id`, the gateway) has no network at all.
 */
import { exec } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getPathString } from '@appubot/agent-runtime';
import {
  DASHBOARD_AUDIO_SIZE, DASHBOARD_BACKOFF_MAX_S, DASHBOARD_CARDS_MAX, DASHBOARD_DATA, DASHBOARD_REFRESH_MAX_S, DASHBOARD_REFRESH_MIN_S, DASHBOARD_SIZES, DashboardCardSchema,
  DASHBOARD_ORIGINS_MAX, DASHBOARD_PAGES_MAX, DashboardPageSchema, clampBox, dashboardNetworkKey, dashboardSourceKey, freeSpot, newId, settleBoxes,
  type Dashboard, type DashboardCard, type DashboardPage, type DashboardCardKind, type DashboardSetParams, type DashboardSource, type MethodResult,
} from '@appubot/protocol';
import type { AgentContext } from '../auth';
import type { CoreCtx } from '../context';
import { JsonFile } from '../store';
import { errMsg, RpcError } from '../util';

type StoredCard = Omit<DashboardCard, 'source' | 'network' | 'page'> & { source?: DashboardSource; network?: string[] };
interface DashboardFile { cards: StoredCard[]; allowed: Record<string, string>; allowedNetwork: Record<string, string>; pages: DashboardPage[] }

/** the first page of a board from before pages: every card it had */
const FIRST_PAGE: DashboardPage = { id: 'main', name: '' };

/** the page a card is on: its own, or the first one (cards from before pages, a page that went) */
const pageOfCard = (c: Pick<StoredCard, 'pageId'>, pages: readonly DashboardPage[]): string =>
  (c.pageId && pages.some((p) => p.id === c.pageId) ? c.pageId : pages[0]!.id);

/** Overlaps settled page by page (`moved` keeps its place on its own page): a page's cards never push another's. */
function settlePages(cards: StoredCard[], pages: readonly DashboardPage[], moved?: string): StoredCard[] {
  const byPage = new Map<string, StoredCard[]>();
  for (const c of cards) {
    const k = pageOfCard(c, pages);
    byPage.set(k, [...(byPage.get(k) ?? []), c]);
  }
  const placed = new Map<string, StoredCard>();
  for (const list of byPage.values()) for (const c of settleBoxes(list, moved)) placed.set(c.id, c);
  return cards.map((c) => placed.get(c.id) ?? c);
}

const FILE = 'dashboard.json';
/** how often the schedule looks for a card due */
const TICK_MS = 5_000;
const FETCH_TIMEOUT_MS = 15_000;
const COMMAND_TIMEOUT_MS = 20_000;
/** the most a source may answer */
export const ANSWER_MAX = 512 * 1024;
/** refreshes running at once */
const RUNNING_MAX = 2;
/** a number card's line keeps this many of its latest values */
const SPARK_KEEP = 30;
const ERROR_MAX = 300;
const IMAGE_MAX = 5 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MEDIA_MAX = 100 * 1024 * 1024;
const MEDIA_TYPES: Record<string, { type: 'video' | 'audio'; mime: string }> = {
  '.mp4': { type: 'video', mime: 'video/mp4' }, '.m4v': { type: 'video', mime: 'video/mp4' }, '.webm': { type: 'video', mime: 'video/webm' }, '.mov': { type: 'video', mime: 'video/quicktime' },
  '.mp3': { type: 'audio', mime: 'audio/mpeg' }, '.m4a': { type: 'audio', mime: 'audio/mp4' }, '.aac': { type: 'audio', mime: 'audio/aac' }, '.wav': { type: 'audio', mime: 'audio/wav' },
  '.ogg': { type: 'audio', mime: 'audio/ogg' }, '.oga': { type: 'audio', mime: 'audio/ogg' }, '.opus': { type: 'audio', mime: 'audio/ogg' }, '.flac': { type: 'audio', mime: 'audio/flac' },
};
/** where a bare answer (a text, a number or an array) goes in each kind's data */
const ANSWER_TEXT: Partial<Record<DashboardCardKind, string>> = { code: 'code', mermaid: 'source' };
const ANSWER_ARRAY: Partial<Record<DashboardCardKind, string>> = { kpis: 'items', timeline: 'items', heatmap: 'days', kanban: 'columns' };
const CARD_ID = /^[\w-]{1,60}$/;
/** kinds that may reach the internet: an interactive card, and a picture, video or sound from a link */
const NETWORKED: readonly DashboardCardKind[] = ['app', 'image', 'media'];
const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|0\.0\.0\.0|\[.*\])$/i;

/** An https origin a card may name: on the internet (never this computer, its network or a tailnet), nothing after it. */
export function cardOrigin(raw: string): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new RpcError('invalid_params', `Not an origin: ${raw}`); }
  if (u.protocol !== 'https:') throw new RpcError('invalid_params', `${raw}: only https origins.`);
  if (u.username || u.password || PRIVATE_HOST.test(u.hostname) || /^\d+$/.test(u.hostname.split('.').pop() ?? '')) throw new RpcError('invalid_params', `${raw}: only a public host (not this computer or its network).`);
  return u.origin;
}
/** the origin of a picture's or a video's https link, or none for one of the computer's files */
const linkOrigin = (url: unknown): string | undefined => (typeof url === 'string' && /^https:\/\//i.test(url) ? cardOrigin(url) : undefined);
const attr = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** How long a source waits before its next run: its interval, doubled for each failure in a row, up to the cap. */
export function refreshDelayMs(everyS: number, failures: number): number {
  return Math.min(everyS * 2 ** Math.max(0, failures), Math.max(everyS, DASHBOARD_BACKOFF_MAX_S)) * 1000;
}

/** A command's environment: the login PATH and the variables a shell needs (HOME, USER, SHELL…), nothing of AppuBot's. */
export async function commandEnv(): Promise<Record<string, string>> {
  return { ...getDefaultEnvironment(), PATH: await getPathString().catch(() => getDefaultEnvironment().PATH ?? '') };
}

/** Runs a command line in `cwd` with `env` alone: its output, or an error with the last line it printed. */
export function runCommand(command: string, cwd: string, env: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(command, { cwd, env, timeout: COMMAND_TIMEOUT_MS, maxBuffer: ANSWER_MAX, windowsHide: true, encoding: 'utf8' }, (e, stdout, stderr) => {
      if (!e) { resolve(stdout); return; }
      const last = (stderr || '').trim().split(/\r?\n/).pop();
      reject(new Error(e.killed ? 'The command took too long' : last || e.message));
    });
  });
}

/** Reads a URL (GET, no cookies) as text: its answer, or an error naming the HTTP status. */
export async function readUrl(fetchFn: typeof fetch, url: string): Promise<string> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetchFn(url, { signal: ctl.signal, redirect: 'follow', headers: { accept: 'application/json, text/plain;q=0.9, */*;q=0.5' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    if (Number(r.headers.get('content-length') ?? 0) > ANSWER_MAX) throw new Error('The answer is too big');
    const body = new Uint8Array(await r.arrayBuffer());
    if (body.byteLength > ANSWER_MAX) throw new Error('The answer is too big');
    return new TextDecoder().decode(body);
  } catch (e) {
    if (ctl.signal.aborted) throw new Error('The URL took too long to answer');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const NUMBER = /^-?\d+(?:\.\d+)?$/;
const numberOrText = (v: number | string): number | string => (typeof v === 'number' ? v : NUMBER.test(v.trim()) ? Number(v.trim()) : v.trim().slice(0, 40));
const short = (s: string): string => (s.length > ERROR_MAX ? `${s.slice(0, ERROR_MAX - 1)}…` : s);
const problem = (e: z.ZodError): string => short(z.prettifyError(e).replace(/\s*\n\s*/g, '; '));

/** The part of an answer at a dot path ("data.total", "items.0.name"). */
export function pickPath(v: unknown, path: string): unknown {
  let at = v;
  for (const key of path.split('.').filter(Boolean)) {
    if (Array.isArray(at) && /^\d+$/.test(key)) at = at[Number(key)];
    else if (isObject(at) && key in at) at = at[key];
    else throw new Error(`No "${path}" in the answer`);
  }
  return at;
}

function tableOf(rows: unknown[], columns: string[]): unknown {
  if (rows.every(Array.isArray)) return { columns, rows };
  const objects = rows.filter(isObject);
  const keys = [...new Set(objects.flatMap((o) => Object.keys(o)))].slice(0, 10);
  const cell = (v: unknown) => (typeof v === 'number' ? v : v === undefined || v === null ? '' : typeof v === 'string' ? v.slice(0, 200) : JSON.stringify(v).slice(0, 200));
  return { columns: keys, rows: objects.slice(0, 100).map((o) => keys.map((k) => cell(o[k]))) };
}

/**
 * A card's data after its source answered `raw`: JSON (at `pick`, if given) or plain text. A number takes a bare
 * value (and adds it to its line), a note a bare text, a list an array of texts or items, a table an array of rows or
 * of objects, progress a bare value for its first bar; an object is laid over the data the card has. Throws when the
 * result doesn't fit the card's kind.
 */
export function answerData(kind: DashboardCardKind, data: Record<string, unknown>, raw: string, pick?: string): Record<string, unknown> {
  const text = raw.trim();
  let v: unknown;
  try { v = JSON.parse(text); } catch { v = text; }
  if (pick) v = pickPath(v, pick);
  let next: Record<string, unknown>;
  switch (kind) {
    case 'number': {
      next = typeof v === 'number' || typeof v === 'string' ? { ...data, value: numberOrText(v) } : { ...data, ...(isObject(v) ? v : {}) };
      const value = next.value;
      const n = typeof value === 'number' ? value : typeof value === 'string' && NUMBER.test(value) ? Number(value) : null;
      if (n !== null && !(isObject(v) && 'spark' in v)) next.spark = [...(Array.isArray(data.spark) ? (data.spark as number[]) : []), n].slice(-SPARK_KEEP);
      break;
    }
    case 'note':
      next = typeof v === 'string' || typeof v === 'number' ? { text: String(v) } : { ...data, ...(isObject(v) ? v : {}) };
      break;
    case 'list':
      next = Array.isArray(v) ? { items: v.slice(0, 40).map((i) => (typeof i === 'string' || typeof i === 'number' ? { text: String(i) } : i)) } : { ...data, ...(isObject(v) ? v : {}) };
      break;
    case 'table':
      next = Array.isArray(v) ? (tableOf(v, Array.isArray(data.columns) ? (data.columns as string[]) : []) as Record<string, unknown>) : { ...data, ...(isObject(v) ? v : {}) };
      break;
    case 'progress': {
      const items = Array.isArray(data.items) ? (data.items as Record<string, unknown>[]) : [];
      const n = typeof v === 'number' ? v : typeof v === 'string' && NUMBER.test(v) ? Number(v) : null;
      next = n !== null ? { items: items.map((it, i) => (i === 0 ? { ...it, value: n } : it)) } : Array.isArray(v) ? { items: v } : { ...data, ...(isObject(v) ? v : {}) };
      break;
    }
    case 'gauge': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && NUMBER.test(v) ? Number(v) : null;
      next = n !== null ? { ...data, value: n } : { ...data, ...(isObject(v) ? v : {}) };
      break;
    }
    default: {
      const textKey = ANSWER_TEXT[kind];
      const arrayKey = ANSWER_ARRAY[kind];
      next = textKey && (typeof v === 'string' || typeof v === 'number') ? { ...data, [textKey]: String(v) }
        : arrayKey && Array.isArray(v) ? { ...data, [arrayKey]: v }
          : { ...data, ...(isObject(v) ? v : {}) };
    }
  }
  if (!isObject(v) && !Array.isArray(v) && ['chart', 'image', 'media'].includes(kind)) throw new Error(`A ${kind} card needs a JSON object`);
  const r = DASHBOARD_DATA[kind].safeParse(next);
  if (!r.success) throw new Error(`The answer doesn't fit a ${kind} card: ${problem(r.error)}`);
  return r.data as Record<string, unknown>;
}

const cut = (v: unknown, n: number): string | undefined => (typeof v === 'string' ? v.slice(0, n) : undefined);

/**
 * A card as our own Dashboard kept it before the owner took upstream's (2026-12-10): its data under a field named after
 * its kind (`number: {…}`), a `refresh` of its own, an `html` kind. Turned into this shape, so the cards already on the
 * board stay; a refresh comes back not allowed (the person allows it again on the card). Anything else as it is.
 */
export function fromOurOldCard(c: Record<string, unknown>): Record<string, unknown> {
  if (c.data !== undefined || typeof c.kind !== 'string') return c;
  const kind = c.kind;
  const old = isObject(c[kind]) ? c[kind] as Record<string, unknown> : null;
  if (!old) return c;
  const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  let next: { kind: string; data: unknown } | null = null;
  switch (kind) {
    case 'number': next = { kind, data: { value: typeof old.value === 'number' ? old.value : cut(old.value, 40) ?? '', ...(cut(old.unit, 16) ? { unit: cut(old.unit, 16) } : {}), ...(cut(old.delta, 24) ? { change: cut(old.delta, 24) } : {}), ...(['up', 'down', 'flat'].includes(old.trend as string) ? { trend: old.trend } : {}), ...(Array.isArray(old.spark) ? { spark: old.spark.filter((x) => typeof x === 'number').slice(-60) } : {}) } }; break;
    case 'chart': next = { kind, data: { type: old.type, labels: arr(old.labels).slice(0, 100).map((l) => String(l).slice(0, 40)), series: arr(old.series).slice(0, 6).map((x) => ({ name: cut((x as Record<string, unknown>)?.name, 40) ?? '', values: arr((x as Record<string, unknown>)?.values).filter((v) => typeof v === 'number').slice(0, 100) })), ...(old.stacked ? { stacked: true } : {}) } }; break;
    case 'note': next = { kind, data: { text: cut(old.markdown ?? old.text, 8000) ?? '' } }; break;
    case 'table': next = { kind, data: { columns: arr(old.columns).slice(0, 10).map((x) => String(x).slice(0, 60)), rows: arr(old.rows).slice(0, 100).map((r) => arr(r).slice(0, 10).map((x) => (typeof x === 'number' ? x : String(x ?? '').slice(0, 200)))) } }; break;
    case 'list': next = { kind, data: { items: arr(old.items).slice(0, 40).map((x) => { const i = isObject(x) ? x : {}; return { text: cut(i.text, 200) ?? '', ...(cut(i.meta, 40) ? { meta: cut(i.meta, 40) } : {}), ...(i.done !== undefined ? { done: !!i.done } : {}), ...(['ok', 'warn', 'bad', 'info'].includes(i.tone as string) ? { tone: i.tone } : {}) }; }) } }; break;
    case 'progress': next = { kind, data: { items: arr(old.items).slice(0, 10).map((x) => { const i = isObject(x) ? x : {}; return { label: cut(i.label, 60) ?? '', value: typeof i.value === 'number' ? i.value : 0, ...(typeof i.max === 'number' && i.max > 0 ? { max: i.max } : {}) }; }) } }; break;
    case 'html': next = { kind: 'app', data: { html: cut(old.html, 200_000) ?? '' } }; break;
    case 'image': next = { kind, data: { url: old.url, ...(cut(old.caption, 200) ? { alt: cut(old.caption, 200) } : {}), ...(old.fit === 'cover' || old.fit === 'contain' ? { fit: old.fit } : {}) } }; break;
  }
  if (!next) return c;
  const { [kind]: _old, refresh, look: _l, color: _c, icon, hideTitle: _h, ...rest } = c;
  const r = isObject(refresh) ? refresh : null;
  const target = r ? (typeof r.url === 'string' ? r.url : typeof r.command === 'string' ? r.command : '') : '';
  const source = r && target ? { kind: typeof r.url === 'string' ? 'url' : 'command', target, everyS: Math.max(DASHBOARD_REFRESH_MIN_S, Math.min(DASHBOARD_REFRESH_MAX_S, Math.round(Number(r.everyMin) * 60) || DASHBOARD_REFRESH_MIN_S)), ...(typeof r.path === 'string' && r.path ? { pick: r.path } : {}), allowed: false } : undefined;
  const title = `${typeof icon === 'string' && icon ? `${icon} ` : ''}${typeof rest.title === 'string' ? rest.title : ''}`.slice(0, 80);
  return { ...rest, title, ...next, ...(source ? { source } : {}) };
}

/** The file as read: cards that still fit their shape (one that doesn't is dropped), and the Allows of cards still there. */
function normalize(raw: unknown): DashboardFile {
  const file = isObject(raw) ? raw : {};
  const cards: StoredCard[] = [];
  for (const raw of Array.isArray(file.cards) ? file.cards : []) {
    if (!isObject(raw)) continue;
    const c = fromOurOldCard(raw);
    const r = DashboardCardSchema.safeParse({ ...c, ...(isObject(c.source) ? { source: { ...c.source, allowed: false } } : {}), ...(Array.isArray(c.network) ? { network: { origins: c.network, allowed: false } } : {}) });
    if (!r.success || cards.some((x) => x.id === r.data.id)) continue;
    const { source, network, page: _p, ...rest } = r.data;
    const card: StoredCard = source ? { ...rest, source: { kind: source.kind, target: source.target, everyS: source.everyS, ...(source.pick ? { pick: source.pick } : {}) } } : rest;
    cards.push(network ? { ...card, network: network.origins } : card);
  }
  const keep = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (isObject(v)) for (const [id, key] of Object.entries(v)) if (typeof key === 'string' && cards.some((c) => c.id === id)) out[id] = key;
    return out;
  };
  const pages: DashboardPage[] = [];
  for (const raw of Array.isArray(file.pages) ? file.pages : []) {
    const r = DashboardPageSchema.safeParse(raw);
    if (r.success && !pages.some((p) => p.id === r.data.id) && pages.length < DASHBOARD_PAGES_MAX) pages.push(r.data);
  }
  if (!pages.length) pages.push(FIRST_PAGE);
  // a card on a page that went is on the first page; each page keeps its own cap
  const count = new Map<string, number>();
  const kept = cards.filter((c) => {
    const k = pageOfCard(c, pages);
    count.set(k, (count.get(k) ?? 0) + 1);
    return count.get(k)! <= DASHBOARD_CARDS_MAX;
  // every card says its page from here on (from before pages: the first), so reordering pages never moves one
  }).map((c) => ({ ...c, pageId: pageOfCard(c, pages) }));
  return { cards: kept, allowed: keep(file.allowed), allowedNetwork: keep(file.allowedNetwork), pages };
}

const minutes = (s: number): string => {
  const m = s / 60;
  return m >= 60 && m % 60 === 0 ? `${m / 60} h` : `${Number.isInteger(m) ? m : m.toFixed(1)} min`;
};

/** another computer's card pages kept to frame here (`hostPage`) */
const HOSTED_MAX = 40;

export class DashboardService {
  private file: JsonFile<DashboardFile>;
  /** each allowed card's next run and its failures in a row (this run only: a restart starts them over) */
  private due = new Map<string, { at: number; failures: number }>();
  private running = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** how a command runs and a URL is read (tests put their own in) */
  run = async (command: string, cwd: string): Promise<string> => runCommand(command, cwd, await commandEnv());
  read = (url: string): Promise<string> => readUrl(this.ctx.deps.fetch ?? fetch, url);
  now = (): number => Date.now();

  constructor(private ctx: CoreCtx) {
    this.file = new JsonFile<DashboardFile>(join(ctx.paths.dataDir, FILE), () => ({ cards: [], allowed: {}, allowedNetwork: {}, pages: [FIRST_PAGE] }), 150, ctx.log, normalize);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.file.flush();
  }

  /* ---------- the board ---------- */

  private cards(): StoredCard[] { return this.file.get().cards; }
  private card(id: string): StoredCard {
    const c = this.cards().find((x) => x.id === id);
    if (!c) throw new RpcError('not_found', `No card "${id}" on the Dashboard`);
    return c;
  }
  /** whether the person allowed the card's source as it is now */
  isAllowed(c: StoredCard): boolean {
    return !!c.source && this.file.get().allowed[c.id] === dashboardSourceKey(c.source);
  }

  /** whether the person allowed the card's origins as they are now */
  isNetworkAllowed(c: StoredCard): boolean {
    return !!c.network?.length && this.file.get().allowedNetwork[c.id] === dashboardNetworkKey(c.network);
  }

  /** an interactive card, or a picture, video or sound from a link: drawn by the gateway's `/dashboard-pages/:id` */
  private framed(c: StoredCard): boolean {
    return c.kind === 'app' || ((c.kind === 'image' || c.kind === 'media') && /^https:/.test((c.data as { url: string }).url));
  }

  /** the gateway's path to a framed card's page, with its viewing key; a change to the card is a new path */
  private pagePath(c: StoredCard): string {
    return `/dashboard-pages/${c.id}?v=${this.ctx.s.files.pageViewKey(`dashboard:${c.id}`)}&at=${c.updatedAt}`;
  }

  /**
   * Card pages of another computer (a self-hosted server's) this window shows: its gateway can't be framed from here,
   * so the window brings the page over its channel and this computer serves it (`/hosted-dashboard-pages/…`) under the
   * same policy, with a viewing key of its own. Kept in memory, the latest few only.
   */
  private hosted = new Map<string, { id: string; html: string; origins: string[]; app: boolean }>();

  hostPage(p: { computer: string; id: string; html: string; origins: string[]; app: boolean }): string {
    const key = `${p.computer}~${p.id}`;
    this.hosted.delete(key);
    this.hosted.set(key, { id: p.id, html: p.html, origins: p.origins, app: p.app });
    while (this.hosted.size > HOSTED_MAX) this.hosted.delete(this.hosted.keys().next().value!);
    return `/hosted-dashboard-pages/${encodeURIComponent(key)}?v=${this.ctx.s.files.pageViewKey(`hosted-dashboard:${key}`)}&at=${Date.now()}`;
  }

  hostedPageOf(key: string): { id: string; html: string; origins: string[]; app: boolean } | null {
    return this.hosted.get(key) ?? null;
  }

  /** what the gateway serves for a card's page: its document and the origins it may reach (none until allowed) */
  pageOf(id: string): { html: string; origins: string[]; app: boolean } | null {
    const c = this.cards().find((x) => x.id === id);
    if (!c || !this.framed(c)) return null;
    const origins = this.isNetworkAllowed(c) ? c.network! : [];
    if (c.kind === 'app') return { html: (c.data as { html: string }).html, origins, app: true };
    const d = c.data as { url: string; alt?: string; fit?: string; type?: string; name?: string };
    const fill = '<style>html,body{height:100%;padding:0;margin:0;overflow:hidden}img,video{display:block;width:100%;height:100%;border-radius:12px}audio{display:block;width:100%;margin-top:8px}</style>';
    const body = c.kind === 'image'
      ? `<img src="${attr(d.url)}" alt="${attr(d.alt ?? '')}" style="object-fit:${d.fit === 'contain' ? 'contain' : 'cover'}">`
      : d.type === 'audio' ? `<audio controls preload="metadata" src="${attr(d.url)}"></audio>` : `<video controls playsinline preload="metadata" src="${attr(d.url)}" style="object-fit:contain;background:#000"></video>`;
    return { html: `<!doctype html><html><head>${fill}</head><body data-appubot-keep>${body}</body></html>`, origins, app: false };
  }

  get(): Dashboard {
    return {
      pages: this.file.get().pages.map((p) => ({ ...p })),
      cards: this.cards().map((c) => ({
        ...c,
        ...(c.source ? { source: { ...c.source, allowed: this.isAllowed(c) } } : {}),
        ...(c.network?.length ? { network: { origins: c.network, allowed: this.isNetworkAllowed(c) } } : {}),
        ...(this.framed(c) ? { page: this.pagePath(c) } : {}),
      }) as DashboardCard),
    };
  }

  private save(fn: (f: DashboardFile) => DashboardFile): Dashboard {
    this.file.set(fn(this.file.get()));
    const board = this.get();
    this.ctx.bus.emit('dashboard.updated', board);
    return board;
  }

  /** the person moved or resized `moved`: every card's place as the window has it, the overlaps settled */
  layout(p: { cards: { id: string; x: number; y: number; w: number; h: number }[]; moved?: string }): Dashboard {
    const given = new Map(p.cards.map((c) => [c.id, c]));
    return this.save((f) => {
      const placed = settlePages(f.cards.map((c) => { const g = given.get(c.id); return g ? { ...c, x: g.x, y: g.y, w: g.w, h: g.h } : c; }), f.pages, p.moved);
      return { ...f, cards: placed };
    });
  }

  remove(id: string): Dashboard {
    this.card(id);
    this.due.delete(id);
    return this.save((f) => {
      const allowed = { ...f.allowed };
      const allowedNetwork = { ...f.allowedNetwork };
      delete allowed[id];
      delete allowedNetwork[id];
      return { ...f, cards: settlePages(f.cards.filter((c) => c.id !== id), f.pages), allowed, allowedNetwork };
    });
  }

  /* ---------- pages ---------- */

  private pages(): DashboardPage[] { return this.file.get().pages; }

  /** a new page at the end; a bot's is named after it unless named */
  addPage(p: { name: string; botId?: string }): Dashboard & { added: string } {
    if (this.pages().length >= DASHBOARD_PAGES_MAX) throw new RpcError('limit', `The Dashboard has ${DASHBOARD_PAGES_MAX} pages at most.`);
    const bot = p.botId ? this.ctx.s.bots.get(p.botId) : undefined;
    if (p.botId && !bot) throw new RpcError('not_found', `No bot "${p.botId}"`);
    const page: DashboardPage = { id: newId('page'), name: (p.name.trim() || bot?.name || '').slice(0, 40), ...(bot ? { botId: bot.id } : {}) };
    return { ...this.save((f) => ({ ...f, pages: [...f.pages, page] })), added: page.id };
  }

  renamePage(id: string, name: string): Dashboard {
    this.page(id);
    return this.save((f) => ({ ...f, pages: f.pages.map((p) => (p.id === id ? { ...p, name: name.trim().slice(0, 40) } : p)) }));
  }

  /** a page goes with its cards; the last one stays */
  removePage(id: string): Dashboard {
    this.page(id);
    if (this.pages().length <= 1) throw new RpcError('invalid_params', 'The Dashboard keeps one page at least.');
    const gone = new Set(this.cards().filter((c) => pageOfCard(c, this.pages()) === id).map((c) => c.id));
    for (const c of gone) this.due.delete(c);
    return this.save((f) => {
      const allowed = Object.fromEntries(Object.entries(f.allowed).filter(([k]) => !gone.has(k)));
      const allowedNetwork = Object.fromEntries(Object.entries(f.allowedNetwork).filter(([k]) => !gone.has(k)));
      const pages = f.pages.filter((p) => p.id !== id);
      return { cards: f.cards.filter((c) => !gone.has(c.id)), allowed, allowedNetwork, pages };
    });
  }

  orderPages(ids: string[]): Dashboard {
    return this.save((f) => {
      const by = new Map(f.pages.map((p) => [p.id, p]));
      const pages = [...new Set(ids)].map((id) => by.get(id)).filter((p): p is DashboardPage => !!p);
      return { ...f, pages: [...pages, ...f.pages.filter((p) => !pages.includes(p))] };
    });
  }

  /** a card to another page, where it has room */
  moveCard(id: string, pageId: string): Dashboard {
    const c = this.card(id);
    this.page(pageId);
    if (pageOfCard(c, this.pages()) === pageId) return this.get();
    this.roomOn(pageId);
    return this.save((f) => {
      const others = f.cards.filter((x) => x.id !== id && pageOfCard(x, f.pages) === pageId);
      const spot = freeSpot(others, c.w, c.h);
      return { ...f, cards: settlePages(f.cards.map((x) => (x.id === id ? { ...x, ...spot, pageId } : x)), f.pages) };
    });
  }

  private page(id: string): DashboardPage {
    const p = this.pages().find((x) => x.id === id);
    if (!p) throw new RpcError('not_found', `No page "${id}" on the Dashboard`);
    return p;
  }

  private roomOn(pageId: string): void {
    if (this.cards().filter((c) => pageOfCard(c, this.pages()) === pageId).length >= DASHBOARD_CARDS_MAX) {
      throw new RpcError('limit', `That Dashboard page is full (${DASHBOARD_CARDS_MAX} cards). Remove one first, or use another page.`);
    }
  }

  /** the page a bot means (`DashboardSetParams.page`): an id, a name, or "mine"; a new name makes that page */
  private pageFor(a: AgentContext, want: string): string {
    const pages = this.pages();
    const w = want.trim();
    const mine = /^(mine|my page|own|my own|me)$/i.test(w);
    const found = mine
      ? pages.find((p) => p.botId === a.botId)
      : pages.find((p) => p.id === w) ?? pages.find((p) => p.name.toLowerCase() === w.toLowerCase()) ?? (/^(dashboard|main|first|home)$/i.test(w) ? pages[0] : undefined);
    if (found) return found.id;
    return this.addPage(mine ? { name: '', botId: a.botId } : { name: w }).added;
  }

  private pageName(id: string): string {
    const i = this.pages().findIndex((p) => p.id === id);
    const p = this.pages()[i];
    return p?.name || (i === 0 ? 'Dashboard' : id);
  }

  /** the person's Allow for the source they were shown (`target`): refused when the card's source is another by now */
  allow(id: string, target: string): Dashboard {
    const c = this.card(id);
    if (!c.source || c.source.target !== target) throw new RpcError('conflict', 'This card\'s refresh changed. Look at it again.');
    const key = dashboardSourceKey(c.source);
    this.due.set(id, { at: this.now(), failures: 0 });
    const board = this.save((f) => ({ ...f, allowed: { ...f.allowed, [id]: key } }));
    queueMicrotask(() => this.tick());
    return board;
  }

  /** the person's Don't allow: the card keeps its data, and its source goes */
  deny(id: string): Dashboard {
    this.card(id);
    this.due.delete(id);
    return this.save((f) => {
      const allowed = { ...f.allowed };
      delete allowed[id];
      return { ...f, allowed, cards: f.cards.map((c) => { if (c.id !== id) return c; const { source: _s, error: _e, ...rest } = c; return rest; }) };
    });
  }

  /** the person's Allow for the origins they were shown: refused when the card's are another list by now */
  allowNetwork(id: string, origins: string[]): Dashboard {
    const c = this.card(id);
    if (!c.network?.length || dashboardNetworkKey(c.network) !== dashboardNetworkKey(origins)) throw new RpcError('conflict', 'This card\'s internet access changed. Look at it again.');
    const key = dashboardNetworkKey(c.network);
    return this.save((f) => ({ ...f, allowedNetwork: { ...f.allowedNetwork, [id]: key } }));
  }

  /** the person's Don't allow: the card stays, with no network (a linked picture or video then shows nothing) */
  denyNetwork(id: string): Dashboard {
    this.card(id);
    return this.save((f) => {
      const allowedNetwork = { ...f.allowedNetwork };
      delete allowedNetwork[id];
      return { ...f, allowedNetwork, cards: f.cards.map((c) => { if (c.id !== id) return c; const { network: _n, ...rest } = c; return rest; }) };
    });
  }

  /** refresh an allowed card now (the card's Refresh) */
  async refresh(id: string): Promise<Dashboard> {
    const c = this.card(id);
    if (!this.isAllowed(c)) throw new RpcError('forbidden', 'This card\'s refresh isn\'t allowed');
    await this.refreshCard(id);
    return this.get();
  }

  /* ---------- the schedule ---------- */

  private tick(): void {
    const now = this.now();
    for (const c of this.cards()) {
      if (this.running.size >= RUNNING_MAX) return;
      if (!c.source || this.running.has(c.id)) continue;
      if (!this.isAllowed(c)) { this.due.delete(c.id); continue; }
      let d = this.due.get(c.id);
      if (!d) {
        d = { at: Math.max(now, (c.refreshedAt ?? 0) + c.source.everyS * 1000), failures: 0 };
        this.due.set(c.id, d);
      }
      if (now >= d.at) void this.refreshCard(c.id);
    }
  }

  private cwdOf(c: StoredCard): string {
    const bot = c.botId ? this.ctx.s.bots.get(c.botId) : undefined;
    return bot?.workspace && existsSync(bot.workspace) ? bot.workspace : homedir();
  }

  private async refreshCard(id: string): Promise<void> {
    if (this.running.has(id)) return;
    const c = this.cards().find((x) => x.id === id);
    if (!c?.source || !this.isAllowed(c)) return;
    const source = c.source;
    const key = dashboardSourceKey(source);
    this.running.add(id);
    let data: Record<string, unknown> | null = null;
    let error: string | null = null;
    try {
      const raw = source.kind === 'url' ? await this.read(source.target) : await this.run(source.target, this.cwdOf(c));
      if (raw.length > ANSWER_MAX) throw new Error('The answer is too big');
      data = answerData(c.kind, c.data as Record<string, unknown>, raw, source.pick);
    } catch (e) {
      error = short(errMsg(e) || 'Failed');
    } finally {
      this.running.delete(id);
    }
    // the card, its source and its Allow as they are now: a change meanwhile drops this answer
    const now = this.cards().find((x) => x.id === id);
    if (!now?.source || dashboardSourceKey(now.source) !== key || !this.isAllowed(now)) return;
    const failures = error ? (this.due.get(id)?.failures ?? 0) + 1 : 0;
    const at = this.now();
    this.due.set(id, { at: at + refreshDelayMs(now.source.everyS, failures), failures });
    if (error) this.ctx.log.warn(`dashboard: card ${id} did not refresh (${failures} in a row)`, error);
    this.save((f) => ({
      ...f,
      cards: f.cards.map((x) => {
        if (x.id !== id) return x;
        if (error) return { ...x, error };
        const { error: _e, ...rest } = x;
        return { ...rest, data, refreshedAt: at } as StoredCard;
      }),
    }));
  }

  /* ---------- the bots' tools ---------- */

  /** `dashboard_list_cards`: each card in a line */
  agentList(): MethodResult<'agent.dashboard.list'> {
    const cards = this.cards();
    const pages = this.pages();
    const pageLine = (pg: DashboardPage, i: number) => `- page ${pg.id} · "${this.pageName(pg.id)}"${i === 0 ? ' (first)' : ''}${pg.botId ? ` · ${this.ctx.s.bots.get(pg.botId)?.name ?? 'a bot'}'s own page` : ''} · ${cards.filter((c) => pageOfCard(c, pages) === pg.id).length} card(s)`;
    const head = `${pages.length} page(s):\n${pages.map(pageLine).join('\n')}\n\n`;
    if (!cards.length) return { text: `${head}The Dashboard has no cards.` };
    const line = (c: StoredCard) => {
      const where = `${c.w}×${c.h} at column ${c.x + 1}, row ${c.y + 1}`;
      const refresh = c.source ? `; refresh: ${c.source.kind} ${c.source.target} every ${minutes(c.source.everyS)}, ${this.isAllowed(c) ? (c.error ? `failing: ${c.error}` : 'allowed') : 'waiting for the user\'s Allow'}` : '';
      return `- ${c.id} · ${c.kind} · "${c.title}" · page "${this.pageName(pageOfCard(c, pages))}" · ${where}${refresh}\n  data: ${JSON.stringify(c.data).slice(0, 600)}`;
    };
    return { text: `${head}${cards.length} card(s):\n${cards.map(line).join('\n')}` };
  }

  /** `dashboard_set_card`: a new card, or a change to one; its source, new or changed, waits for the person's Allow */
  agentSet(a: AgentContext, p: DashboardSetParams): MethodResult<'agent.dashboard.set'> {
    const id = p.id?.trim() || newId('card');
    if (!CARD_ID.test(id)) throw new RpcError('invalid_params', 'A card id is letters, digits, - and _ (60 at most).');
    const old = this.cards().find((c) => c.id === id);
    // its page: the one asked for, else where it is, else the first
    const pageId = p.page?.trim() ? this.pageFor(a, p.page) : old ? pageOfCard(old, this.pages()) : this.pages()[0]!.id;
    const moving = !old || pageOfCard(old, this.pages()) !== pageId;
    if (moving) this.roomOn(pageId);
    const data = p.kind === 'image' ? this.imageData(p.data, old) : p.kind === 'media' ? this.mediaData(p.data, old) : this.parseData(p.kind, p.data);
    const source = this.sourceOf(p, old);
    const network = this.networkOf(p, old, data);
    const changedNetwork = !!network && (!old?.network || dashboardNetworkKey(old.network) !== dashboardNetworkKey(network));
    const clamped = !!p.refresh && !!source && Math.round(p.refresh.everyMinutes * 60) !== source.everyS;
    const fresh = p.kind === 'media' && data.type === 'audio' ? DASHBOARD_AUDIO_SIZE : DASHBOARD_SIZES[p.kind];
    const size = { w: p.w ?? (old && old.kind === p.kind ? old.w : fresh.w), h: p.h ?? (old && old.kind === p.kind ? old.h : fresh.h) };
    const changedSource = !!source && (!old?.source || dashboardSourceKey(old.source) !== dashboardSourceKey(source));
    const now = this.now();
    const board = this.save((f) => {
      const others = f.cards.filter((c) => c.id !== id && pageOfCard(c, f.pages) === pageId);
      const box = old && !moving ? clampBox({ id, x: old.x, y: old.y, ...size }) : clampBox({ id, x: 0, y: 0, ...size });
      if (moving) Object.assign(box, freeSpot(others, box.w, box.h));
      const base = { id, title: p.title.trim(), x: box.x, y: box.y, w: box.w, h: box.h, botId: old?.botId ?? a.botId, updatedAt: now, pageId };
      const keep = old && !changedSource && source ? { ...(old.refreshedAt ? { refreshedAt: old.refreshedAt } : {}), ...(old.error ? { error: old.error } : {}) } : {};
      const card = { ...base, ...keep, kind: p.kind, data, ...(source ? { source } : {}), ...(network ? { network } : {}) } as StoredCard;
      const cards = old ? f.cards.map((c) => (c.id === id ? card : c)) : [...f.cards, card];
      const allowed = { ...f.allowed };
      if (!source || changedSource) delete allowed[id];
      const allowedNetwork = { ...f.allowedNetwork };
      if (!network || changedNetwork) delete allowedNetwork[id];
      return { ...f, cards: old && (old.w !== box.w || old.h !== box.h) ? settlePages(cards, f.pages, id) : cards, allowed, allowedNetwork };
    });
    if (!source || changedSource) this.due.delete(id);
    const card = board.cards.find((c) => c.id === id)!;
    let text = `Card "${card.title}" (id ${id}) is on the Dashboard, page "${this.pageName(pageId)}".`;
    if (card.source) {
      const what = `${card.source.kind === 'url' ? 'reading' : 'running'} ${card.source.target} every ${minutes(card.source.everyS)}`;
      text += card.source.allowed
        ? ` It keeps refreshing, ${what}.`
        : ` Its refresh (${what}) waits for the user's Allow on the card; until then it shows the data you gave. Tell the user to allow it on the Dashboard.`;
      if (clamped) text += ` (The interval is between ${minutes(DASHBOARD_REFRESH_MIN_S)} and ${minutes(DASHBOARD_REFRESH_MAX_S)}.)`;
    }
    if (card.network) {
      text += card.network.allowed
        ? ` It may reach ${card.network.origins.join(', ')}.`
        : ` Its internet access (${card.network.origins.join(', ')}) waits for the user's Allow on the card; until then it has no network. Tell the user to allow it on the Dashboard.`;
    }
    return { id, text };
  }

  /** `dashboard_remove_card` */
  agentRemove(id: string): MethodResult<'agent.dashboard.remove'> {
    const c = this.card(id);
    this.remove(id);
    return { text: `Removed "${c.title}" from the Dashboard.` };
  }

  private parseData(kind: DashboardCardKind, data: unknown): Record<string, unknown> {
    const r = DASHBOARD_DATA[kind].safeParse(data);
    if (!r.success) throw new RpcError('invalid_params', `data doesn't fit a ${kind} card: ${problem(r.error)}`);
    return r.data as Record<string, unknown>;
  }

  /** an image card's picture: a file on this computer (`data.path`), kept by AppuBot; without one the card's own stays */
  private imageData(data: Record<string, unknown>, old: StoredCard | undefined): Record<string, unknown> {
    const alt = typeof data.alt === 'string' ? data.alt.slice(0, 200) : undefined;
    const fit = data.fit === 'cover' || data.fit === 'contain' ? data.fit : undefined;
    const extra = { ...(alt ? { alt } : {}), ...(fit ? { fit } : {}) };
    const path = typeof data.path === 'string' ? data.path.trim() : '';
    const link = this.link(data.url);
    if (link) return { url: link, ...extra };
    if (!path) {
      if (old?.kind === 'image') return { ...old.data, ...extra };
      throw new RpcError('invalid_params', 'An image card needs data.path (the absolute path of a PNG, JPEG, GIF or WebP file on this computer) or data.url (an https link).');
    }
    const type = IMAGE_TYPES[extname(path).toLowerCase()];
    if (!isAbsolute(path) || !type) throw new RpcError('invalid_params', 'data.path must be the absolute path of a PNG, JPEG, GIF or WebP file.');
    let size: number;
    try { size = statSync(path).size; } catch { throw new RpcError('not_found', `No file at ${path}`); }
    if (size > IMAGE_MAX) throw new RpcError('invalid_params', 'The picture is over 5 MB.');
    const file = this.ctx.s.files.upload(new Uint8Array(readFileSync(path)), basename(path), type);
    return { url: file.url, ...extra };
  }

  /** the card's origins after this change (its own and its link's): left out keeps the old ones, null takes them away */
  private networkOf(p: DashboardSetParams, old: StoredCard | undefined, data: Record<string, unknown>): string[] | undefined {
    const linked = p.kind === 'image' || p.kind === 'media' ? linkOrigin(data.url) : undefined;
    if (p.network?.length && !NETWORKED.includes(p.kind)) throw new RpcError('invalid_params', 'Only an interactive (app) card, a picture or a media card reaches the internet.');
    const named = p.network === null ? [] : p.network === undefined ? (old && NETWORKED.includes(old.kind) && old.kind === p.kind ? (old.network ?? []) : []) : p.network.map(cardOrigin);
    const all = [...new Set([...(p.kind === 'app' ? named : []), ...(linked ? [linked] : [])])];
    if (all.length > DASHBOARD_ORIGINS_MAX) throw new RpcError('invalid_params', `A card reaches ${DASHBOARD_ORIGINS_MAX} origins at most.`);
    return all.length ? all : undefined;
  }

  /** a picture's or a video's https link as given (its origin checked), or none when it gives no link */
  private link(url: unknown): string | undefined {
    if (typeof url !== 'string' || !url.trim() || url.trim().startsWith('/files/')) return undefined;
    const u = url.trim();
    if (!/^https:\/\//i.test(u) || u.length > 2000 || /[\s"'<>\\]/.test(u)) throw new RpcError('invalid_params', 'data.url must be an https link.');
    linkOrigin(u);
    return u;
  }

  /** a media card's video or sound: a file on this computer (`data.path`), kept by AppuBot; without one the card's own stays */
  private mediaData(data: Record<string, unknown>, old: StoredCard | undefined): Record<string, unknown> {
    const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim().slice(0, 120) : undefined;
    const path = typeof data.path === 'string' ? data.path.trim() : '';
    const link = this.link(data.url);
    if (link) {
      const type = data.type === 'video' || data.type === 'audio' ? data.type : MEDIA_TYPES[extname(new URL(link).pathname).toLowerCase()]?.type;
      if (!type) throw new RpcError('invalid_params', 'A media card from a link needs data.type: "video" or "audio".');
      return { url: link, type, ...(name ? { name } : {}) };
    }
    if (!path) {
      if (old?.kind === 'media') return { ...old.data, ...(name ? { name } : {}) };
      throw new RpcError('invalid_params', 'A media card needs data.path (the absolute path of a video: MP4, WebM, MOV, or a sound: MP3, M4A, WAV, OGG, FLAC on this computer) or data.url (an https link).');
    }
    const media = MEDIA_TYPES[extname(path).toLowerCase()];
    if (!isAbsolute(path) || !media) throw new RpcError('invalid_params', 'data.path must be the absolute path of an MP4, M4V, WebM or MOV video, or an MP3, M4A, AAC, WAV, OGG, Opus or FLAC sound.');
    let size: number;
    try { size = statSync(path).size; } catch { throw new RpcError('not_found', `No file at ${path}`); }
    if (size > MEDIA_MAX) throw new RpcError('invalid_params', 'The file is over 100 MB.');
    const file = this.ctx.s.files.upload(new Uint8Array(readFileSync(path)), basename(path), media.mime);
    return { url: file.url, type: media.type, name: name ?? basename(path).slice(0, 120) };
  }

  /** the card's source after this change: left out keeps the old one, null takes it away */
  private sourceOf(p: DashboardSetParams, old: StoredCard | undefined): DashboardSource | undefined {
    if (p.refresh === null) return undefined;
    const still = p.kind === 'image' || p.kind === 'media' || p.kind === 'app';
    if (p.refresh === undefined) return still ? undefined : old?.source;
    if (still) throw new RpcError('invalid_params', `A${p.kind === 'image' ? 'n image' : p.kind === 'app' ? 'n interactive' : ' media'} card doesn't refresh${p.kind === 'app' ? ': it fetches from its allowed origins itself' : ''}.`);
    const { url, command, everyMinutes, pick } = p.refresh;
    if (!!url === !!command) throw new RpcError('invalid_params', 'refresh takes a url or a command (one of them).');
    if (url) {
      let u: URL;
      try { u = new URL(url.trim()); } catch { throw new RpcError('invalid_params', `Not a URL: ${url}`); }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new RpcError('invalid_params', 'refresh.url must be an http or https URL.');
    }
    const everyS = Math.min(DASHBOARD_REFRESH_MAX_S, Math.max(DASHBOARD_REFRESH_MIN_S, Math.round(everyMinutes * 60)));
    return { kind: url ? 'url' : 'command', target: (url ?? command)!.trim(), everyS, ...(pick?.trim() ? { pick: pick.trim() } : {}) };
  }
}
