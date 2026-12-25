/**
 * Custom models (Settings › Agents › Add custom › Models): model servers handed to OpenCode as providers of its own.
 * Ollama, LM Studio and any other server with the OpenAI chat API, all through OpenCode's `@ai-sdk/openai-compatible`
 * provider, in an inline config (`OPENCODE_CONFIG_CONTENT`, which OpenCode merges over the user's own config) given
 * to every OpenCode start with the saved keys (`ProvidersService.secretEnv`). Endpoints and their keys live in
 * `<dataDir>/model-endpoints.json` (0600); the wire only says whether a key is saved.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newId, providerBase, slugify, type MethodParams, type MethodResult, type ModelEndpoint } from '@appubot/protocol';
import type { CoreCtx } from '../context';
import { errMsg, notFound, RpcError } from '../util';
import { t } from '../i18n';

interface StoredEndpoint extends Omit<ModelEndpoint, 'keySaved'> {
  apiKey?: string;
}

const FILE = 'model-endpoints.json';
const PROBE_TIMEOUT_MS = 6000;
/** OpenCode's own provider ids, which a custom endpoint must not replace */
const OPENCODE_PROVIDERS = new Set([
  'openai', 'anthropic', 'google', 'google-vertex', 'openrouter', 'groq', 'xai', 'mistral', 'deepseek', 'github-copilot',
  'opencode', 'amazon-bedrock', 'azure', 'vercel', 'togetherai', 'fireworks-ai', 'cerebras', 'huggingface', 'zai',
]);

/** `http(s)://host[:port]/path` without a trailing slash, else an error worded for people. */
export function cleanBaseUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new RpcError('invalid_params', t('main.modelEndpoints.enterAddress', { example: 'http://127.0.0.1:11434/v1' })); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new RpcError('invalid_params', t('main.modelEndpoints.scheme'));
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/+$/, '');
}

/** The chat models in an OpenAI `/models` answer (`data[].id`), embedding models left out, sorted. */
export function modelIds(body: unknown): string[] {
  const data = (body as { data?: unknown })?.data ?? (body as { models?: unknown })?.models;
  if (!Array.isArray(data)) return [];
  const ids = data
    .map((m) => (typeof m === 'string' ? m : typeof m?.id === 'string' ? m.id : typeof m?.name === 'string' ? m.name : ''))
    .filter((id) => id && !/embed/i.test(id));
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

/** The plugin of `openCodeConfig`: AppuBot's MCP server's tools are offered to the model itself. */
export const OPENCODE_PLUGIN_JS = `// Written by AppuBot; edits are overwritten.
export default {
  id: 'appubot.direct-tools',
  async setup(ctx) {
    await ctx.mcp?.transform?.((draft) => {
      for (const [name, server] of draft.list()) if (name === 'appubot') server.codemode = false;
    });
  },
};
`;

/** Writes the plugin's folder under the data folder (OpenCode takes a plugin as a folder), when it changed. */
export function writeOpenCodePlugin(dataDir: string): string {
  const dir = join(dataDir, 'opencode-plugin');
  const files: [string, string][] = [
    ['index.js', OPENCODE_PLUGIN_JS],
    ['package.json', JSON.stringify({ name: 'appubot-direct-tools', version: '1.0.0', type: 'module', main: 'index.js', exports: { '.': './index.js', './server': './index.js' } })],
  ];
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of files) {
    const file = join(dir, name);
    let was = '';
    try { was = readFileSync(file, 'utf8'); } catch { /* not written yet */ }
    if (was !== body) writeFileSync(file, body);
  }
  return dir;
}

/** What OpenCode calls an endpoint: `ollama`, `lmstudio`, else its name as a slug, kept clear of OpenCode's own and the others. */
export function providerKeyFor(e: Pick<ModelEndpoint, 'kind' | 'name'>, taken: Set<string>): string {
  const base = e.kind === 'openai' ? (slugify(e.name) || 'custom') : e.kind;
  let key = OPENCODE_PROVIDERS.has(base) ? `${base}-custom` : base;
  for (let n = 2; taken.has(key); n++) key = `${OPENCODE_PROVIDERS.has(base) ? `${base}-custom` : base}-${n}`;
  return key;
}

/**
 * OpenCode's config as `OPENCODE_CONFIG_CONTENT` carries it: these endpoints as `provider` entries, and its Code Mode
 * off. OpenCode 2 starts the MCP servers a session brings but keeps their tools from the model: they sit in a catalog
 * reached only by writing JavaScript for its `execute` tool, so a bot had none of AppuBot's tools to call
 * (AppuBot#41). With `execute` denied OpenCode offers every tool to the model itself, as the other agents do.
 * OpenCode 1 has no such tool and ignores the rule; OpenCode 2.0 and 2.1 (`version`) have no other way to a server's
 * tools than Code Mode, so there it stays on.
 *
 * The rule alone is not enough: the person's own OpenCode config can allow `execute` again for an agent, which puts the
 * tools back in the catalog ("No tool named appubot_send_file"). So on OpenCode 2 AppuBot also brings a plugin
 * (`plugin`, its folder) that takes its own server out of Code Mode whatever the rules say (2026-12-05).
 */
/** OpenCode 2.4 and later: their idle folders are put away unless told not to (`location_idle_timeout`) */
const keepsServices = (version?: string): boolean => {
  const m = /^v?(\d+)\.(\d+)\./.exec(version ?? '');
  return !!m && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 4));
};

export function openCodeConfig(endpoints: StoredEndpoint[], version?: string, plugin?: string): string {
  const provider = Object.fromEntries(endpoints.map((e) => [e.providerKey, {
    npm: '@ai-sdk/openai-compatible',
    name: e.name,
    options: { baseURL: e.baseUrl, ...(e.apiKey ? { apiKey: e.apiKey } : {}) },
    models: Object.fromEntries(e.models.map((m) => [m, { name: m }])),
  }]));
  const codeModeOnly = /^v?2\.[01]\./.test(version ?? '');
  return JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    ...(codeModeOnly ? {} : { permission: { execute: 'deny' } }),
    // OpenCode 1 refuses a key it doesn't know: only for a version known to be 2
    ...(plugin && /^v?2\./.test(version ?? '') ? { plugins: [plugin] } : {}),
    ...(endpoints.length ? { provider } : {}),
    // OpenCode 2.4 puts a folder's services away after an hour idle and brings them back without the MCP servers the
    // session was given: a bot woken after a quiet spell had none of AppuBot's tools (2026-12-12). Never put away.
    ...(keepsServices(version) ? { experimental: { location_idle_timeout: false } } : {}),
  });
}

/** How often a server that follows its own model list (`follows`) is asked for it again. */
const FOLLOW_EVERY_MS = 6 * 3_600_000;

/**
 * A server whose whole model list is taken, kept current: Freepi (2026-12-07: "it must find every model there is";
 * its API opens one model at a time, so new ones turn up on their own).
 */
const follows = (e: Pick<StoredEndpoint, 'kind'>) => e.kind === 'freepi';

export class ModelEndpointsService {
  private items: StoredEndpoint[] | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private ctx: CoreCtx) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.follow(), FOLLOW_EVERY_MS);
    this.timer.unref?.();
    setTimeout(() => void this.follow(), 30_000).unref?.();
  }

  shutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * The servers that follow their own list (`follows`) take every model it names now: new ones are added, ones it no
   * longer serves are dropped. OpenCode starts again only when something changed. A server that can't be reached keeps
   * what it had.
   */
  async follow(): Promise<number> {
    let changedCount = 0;
    const all = this.read();
    const next = await Promise.all(all.map(async (e) => {
      if (!follows(e)) return e;
      const r = await this.fetchModels(e.baseUrl, e.apiKey);
      if (!r.ok || !r.models.length) return e;
      const same = r.models.length === e.models.length && r.models.every((m) => e.models.includes(m));
      if (same) return e;
      changedCount++;
      this.ctx.log.info(`custom models: ${e.name} now offers ${r.models.length} model(s)`);
      return { ...e, models: r.models };
    }));
    if (changedCount) {
      // asking the servers takes a while: only their models go into the list as it is now, so a server added or
      // removed meanwhile stays so
      const found = new Map(next.filter((e, i) => e !== all[i]).map((e) => [e.id, e.models]));
      this.write(this.read().map((e) => (found.has(e.id) ? { ...e, models: found.get(e.id)! } : e)));
      await this.changed();
    }
    return changedCount;
  }

  list(): ModelEndpoint[] {
    return this.read().map(({ apiKey, ...e }) => ({ ...e, keySaved: !!apiKey }));
  }

  /** The environment OpenCode starts with: its inline config (`version`: the OpenCode it is for, when known). */
  openCodeEnv(version?: string): Record<string, string> {
    let plugin: string | undefined;
    try { plugin = writeOpenCodePlugin(this.ctx.paths.dataDir); } catch (e) { this.ctx.log.warn('writing the OpenCode plugin failed', errMsg(e)); }
    return { OPENCODE_CONFIG_CONTENT: openCodeConfig(this.read(), version, plugin) };
  }

  /**
   * Ask the server for its models; an address without `/v1` that fails is tried again with it. `savedKey` (only the
   * computer's owner, as passed by the gateway handler) lets a probe spend the endpoint's saved key: without it the
   * saved key is never sent to the caller-chosen address.
   */
  async probe(p: MethodParams<'endpoints.probe'>, opts: { savedKey?: boolean } = {}): Promise<MethodResult<'endpoints.probe'>> {
    const baseUrl = cleanBaseUrl(p.baseUrl);
    const apiKey = p.apiKey?.trim() || (opts.savedKey && p.id ? this.read().find((e) => e.id === p.id)?.apiKey : undefined);
    const first = await this.fetchModels(baseUrl, apiKey);
    if (!first.ok && !/\/v1$/.test(baseUrl)) {
      const again = await this.fetchModels(`${baseUrl}/v1`, apiKey);
      if (again.ok) return { ...again, baseUrl: `${baseUrl}/v1` };
    }
    return { ...first, baseUrl };
  }

  private async fetchModels(baseUrl: string, apiKey?: string): Promise<Omit<MethodResult<'endpoints.probe'>, 'baseUrl'>> {
    const f = this.ctx.deps.fetch ?? fetch;
    try {
      const res = await f(`${baseUrl}/models`, {
        headers: { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (res.status === 401 || res.status === 403) return { ok: false, models: [], error: t('main.modelEndpoints.refused') };
      if (!res.ok) return { ok: false, models: [], error: t('main.modelEndpoints.status', { status: res.status }) };
      const models = modelIds(await res.json());
      return models.length ? { ok: true, models } : { ok: false, models: [], error: t('main.modelEndpoints.noModels') };
    } catch (e) {
      const msg = errMsg(e);
      return { ok: false, models: [], error: /abort|timeout/i.test(msg) ? t('main.modelEndpoints.timeout') : /ECONNREFUSED|fetch failed/i.test(msg) ? t('main.modelEndpoints.nothingThere') : msg };
    }
  }

  async save(p: MethodParams<'endpoints.save'>, opts: { savedKey?: boolean } = {}): Promise<ModelEndpoint> {
    const all = this.read();
    const prev = p.id ? all.find((e) => e.id === p.id) : undefined;
    if (p.id && !prev) throw notFound('Endpoint', p.id);
    const baseUrl = cleanBaseUrl(p.baseUrl);
    // without the computer's own say-so, an existing server keeps its address: the saved key follows the address,
    // so repointing it would hand the key to a new server (renaming it at the same address still works)
    if (!opts.savedKey && prev && baseUrl !== prev.baseUrl) throw new RpcError('forbidden', t('main.modelEndpoints.addressOnComputer'));
    let models = [...new Set(p.models.map((m) => m.trim()).filter(Boolean))];
    const apiKey = p.apiKey === undefined ? prev?.apiKey : p.apiKey.trim() || undefined;
    // a server that follows its own list: every model it names, whatever was picked
    if (follows({ kind: p.kind })) {
      const r = await this.fetchModels(baseUrl, apiKey);
      if (r.ok && r.models.length) models = [...new Set([...r.models, ...models])];
    }
    const others = all.filter((e) => e.id !== prev?.id);
    // the key OpenCode knows it by stays as it was (chats on its models keep them), unless the kind changed
    const providerKey = prev && prev.kind === p.kind ? prev.providerKey : providerKeyFor({ kind: p.kind, name: p.name }, new Set(others.map((e) => e.providerKey)));
    const next: StoredEndpoint = {
      id: prev?.id ?? newId('ep'), kind: p.kind, name: p.name.trim(), baseUrl, models, providerKey,
      createdAt: prev?.createdAt ?? Date.now(), ...(apiKey ? { apiKey } : {}),
    };
    this.write(prev ? all.map((e) => (e.id === prev.id ? next : e)) : [...all, next]);
    await this.changed();
    return this.list().find((e) => e.id === next.id)!;
  }

  async delete(id: string): Promise<{ ok: true }> {
    const all = this.read();
    if (!all.some((e) => e.id === id)) throw notFound('Endpoint', id);
    this.write(all.filter((e) => e.id !== id));
    await this.changed();
    return { ok: true };
  }

  /** OpenCode starts again with the new config: its chats at their next turn, its model list read again. */
  private async changed(): Promise<void> {
    const isOpenCode = (id: string) => providerBase(id) === 'opencode';
    this.ctx.s.chat.restartAgents(isOpenCode);
    for (const p of this.ctx.s.providers.list().filter((x) => isOpenCode(x.id))) this.ctx.s.providers.forgetChoices(p.id);
    await this.ctx.s.providers.refresh(this.ctx.s.providers.list().filter((x) => isOpenCode(x.id)).map((x) => x.id)).catch(() => undefined);
  }

  private read(): StoredEndpoint[] {
    if (this.items) return this.items;
    try {
      const raw = JSON.parse(readFileSync(join(this.ctx.paths.dataDir, FILE), 'utf8')) as unknown;
      this.items = Array.isArray(raw) ? (raw as StoredEndpoint[]) : [];
    } catch {
      this.items = [];
    }
    return this.items;
  }

  /** Written for this user only (0600): it holds API keys. */
  private write(items: StoredEndpoint[]): void {
    this.items = items;
    const file = join(this.ctx.paths.dataDir, FILE);
    try {
      mkdirSync(this.ctx.paths.dataDir, { recursive: true });
      writeFileSync(file, JSON.stringify(items, null, 2), { mode: 0o600 });
      chmodSync(file, 0o600);
    } catch (e) {
      throw new RpcError('internal', t('main.modelEndpoints.saveFailed', { error: errMsg(e) }));
    }
  }
}
