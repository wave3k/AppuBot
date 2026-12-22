/**
 * A real model as the bot of the computer-use bench: it gets the bot's instructions and the bridge's tools as an
 * agent gets them (the MCP bridge itself, started against the core's gateway), is given a task in a sentence, and
 * works until it says it is done. What is counted is what a bot's task really costs: the model's requests (its
 * turns), its tool calls and which ones, the time in the model and in the tools, and the tokens it read and wrote.
 *
 * The model is Anthropic's Messages API (ANTHROPIC_API_KEY). Nothing of the key is ever printed.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { sleep } from '../../src/main/core/util';

export interface ToolDef { name: string; description: string; input_schema: unknown }
type Block = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface ToolBack { ok: boolean; text?: string; frame?: { data: string; mimeType: string; width: number; height: number }; content: Block[] }
export interface Bridge { tools: ToolDef[]; call(name: string, args: Record<string, unknown>): Promise<ToolBack>; stop(): Promise<void> }

/** A picture's size from its header (PNG or JPEG); 0x0 when it can't be read. */
export function pictureSize(base64: string): { width: number; height: number } {
  const b = Buffer.from(base64.slice(0, 400_000), 'base64');
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const marker = b[i + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return { width: 0, height: 0 };
}

/** The MCP bridge as an agent starts it, with a client on its other end: its computer tools and a way to call them. */
export async function startBridge(o: { bridge: string; port: number; token: string; threadId: string; log?: (line: string) => void }): Promise<Bridge> {
  const transport = new StdioClientTransport({
    // the bridge's TypeScript, run the way this bench is
    command: process.execPath, args: [...process.execArgv, o.bridge],
    env: {
      ...Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA', 'LANG'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []))),
      APPUBOT_GATEWAY_URL: `http://127.0.0.1:${o.port}`, APPUBOT_TOKEN: o.token, APPUBOT_THREAD_ID: o.threadId, APPUBOT_BOT_ID: 'bot_bench', APPUBOT_BOT_NAME: 'Bench', APPUBOT_COMPUTER_USE: '1', APPUBOT_APPS: '0',
    },
    stderr: 'pipe',
  });
  transport.stderr?.on('data', (d: Buffer) => o.log?.(String(d).trimEnd()));
  const client = new Client({ name: 'computer-bench', version: '0' });
  await client.connect(transport);
  const listed = await client.listTools();
  const tools = listed.tools.filter((t) => t.name.startsWith('computer_')).map((t) => ({ name: t.name, description: t.description ?? '', input_schema: t.inputSchema }));
  if (!tools.length) throw new Error('the bridge offers no computer tools');
  return {
    tools,
    call: async (name, args) => {
      const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 })) as { content?: unknown[]; isError?: boolean };
      const content = (r.content ?? []).flatMap((c): Block[] => {
        const x = c as { type?: string; text?: string; data?: string; mimeType?: string };
        if (x.type === 'text' && typeof x.text === 'string') return [{ type: 'text', text: x.text }];
        if (x.type === 'image' && typeof x.data === 'string') return [{ type: 'image', data: x.data, mimeType: x.mimeType ?? 'image/jpeg' }];
        return [];
      });
      const picture = content.find((c) => c.type === 'image') as Extract<Block, { type: 'image' }> | undefined;
      const text = content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
      return { ok: !r.isError, ...(text ? { text } : {}), ...(picture ? { frame: { data: picture.data, mimeType: picture.mimeType, ...pictureSize(picture.data) } } : {}), content };
    },
    stop: () => client.close().catch(() => undefined),
  };
}

/** A tool call the model made: `text` is the start of what it got back in words. */
export interface ModelCall { tool: string; args: Record<string, unknown>; ok: boolean; ms: number; text: string }
export interface ModelRun {
  /** requests to the model: its turns */
  requests: number;
  calls: ModelCall[];
  /** ms waiting for the model, and inside tools */
  modelMs: number; toolMs: number;
  /** tokens the model read (cached or not) and wrote, over all requests */
  read: number; cached: number; wrote: number;
  /** why it stopped: 'end_turn' (it says it is done), 'turn limit', or an error */
  ended: string;
  /** what it said last */
  said: string;
}

interface Usage { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
interface Reply { content?: ({ type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> })[]; stop_reason?: string; usage?: Usage; error?: { type?: string; message?: string } }

async function request(body: unknown): Promise<Reply> {
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let reply: Reply = {};
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY ?? '', 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(120_000),
      });
      status = res.status;
      reply = (await res.json()) as Reply;
      if (res.ok) return reply;
    } catch (e) { reply = { error: { type: 'network', message: e instanceof Error ? e.message : String(e) } }; }
    const again = status === 0 || status === 429 || status >= 500;
    if (!again || attempt >= 5) throw new Error(`the model's API said ${status}: ${reply.error?.type ?? ''} ${(reply.error?.message ?? '').slice(0, 200)}`);
    await sleep(Math.min(30_000, 2000 * 2 ** attempt));
  }
}

/**
 * One task, played by the model from its first request to the one where it calls no tool. `call` runs a tool (the
 * bench times it and notes what came back); `turns` is the most requests it gets.
 */
export async function play(o: {
  model: string; system: string; tools: ToolDef[]; prompt: string; turns: number;
  call: (name: string, args: Record<string, unknown>) => Promise<ToolBack>;
  log?: (line: string) => void;
}): Promise<ModelRun> {
  const run: ModelRun = { requests: 0, calls: [], modelMs: 0, toolMs: 0, read: 0, cached: 0, wrote: 0, ended: 'turn limit', said: '' };
  const tools = o.tools.map((t, i) => (i === o.tools.length - 1 ? { ...t, cache_control: { type: 'ephemeral' } } : t));
  const messages: { role: 'user' | 'assistant'; content: unknown }[] = [{ role: 'user', content: o.prompt }];
  while (run.requests < o.turns) {
    // what was sent before is read from the cache, as with an agent: the newest message carries the mark
    const sent = messages.map((m, i) => (i === messages.length - 1 && Array.isArray(m.content) && m.content.length
      ? { ...m, content: m.content.map((c, k) => (k === (m.content as unknown[]).length - 1 ? { ...(c as object), cache_control: { type: 'ephemeral' } } : c)) } : m));
    const t0 = performance.now();
    let reply: Reply;
    try {
      reply = await request({ model: o.model, max_tokens: 2000, system: [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }], tools, messages: sent });
    } catch (e) { run.ended = e instanceof Error ? e.message : String(e); break; }
    run.modelMs += performance.now() - t0;
    run.requests++;
    const u = reply.usage ?? {};
    run.read += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    run.cached += u.cache_read_input_tokens ?? 0;
    run.wrote += u.output_tokens ?? 0;
    const content = reply.content ?? [];
    const words = content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join(' ').trim();
    if (words) run.said = words;
    const uses = content.flatMap((c) => (c.type === 'tool_use' ? [c] : []));
    if (words) o.log?.(`    model: ${words.replace(/\s+/g, ' ').slice(0, 240)}`);
    if (!uses.length) { run.ended = reply.stop_reason ?? 'end_turn'; break; }
    messages.push({ role: 'assistant', content });
    const results: unknown[] = [];
    for (const use of uses) {
      const t1 = performance.now();
      let back: ToolBack;
      try { back = await o.call(use.name, use.input ?? {}); }
      catch (e) { const text = `Error: ${e instanceof Error ? e.message : String(e)}`; back = { ok: false, text, content: [{ type: 'text', text }] }; }
      const ms = performance.now() - t1;
      run.toolMs += ms;
      run.calls.push({ tool: use.name, args: use.input ?? {}, ok: back.ok, ms: Math.round(ms), text: (back.text ?? '').slice(0, 1500) });
      results.push({
        type: 'tool_result', tool_use_id: use.id, ...(back.ok ? {} : { is_error: true }),
        // a failed call's result may only be text for the API: its picture is left out
        content: ((c) => (c.length ? c : [{ type: 'text', text: back.ok ? 'ok' : 'failed' }]))(back.content.filter((c) => back.ok || c.type === 'text').map((c) => (c.type === 'text' ? c : { type: 'image', source: { type: 'base64', media_type: c.mimeType, data: c.data } }))),
      });
    }
    messages.push({ role: 'user', content: results });
  }
  return run;
}
