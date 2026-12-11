/**
 * What a bot may look up about the app around it (2026-12-05: "agents should reach the Library, the routines'
 * calendar and the Marketplace"): the routines due on given days (every bot's, as the Planning page shows them), the
 * files shared in the chats (the Library: their paths, so the bot can read or send one), and the apps it could be
 * given (the Marketplace's directory). Text answers, short and in order, for the model to read.
 */
import { Cron } from 'croner';
import { backgroundTasks, cronToHuman, liveSubagents, liveTasks, SIDE_WORK_KEEP_MS, subagents } from '@appubot/chat-core';
import { currentChat, type MethodParams } from '@appubot/protocol';
import type { CoreCtx } from '../context';
import type { AgentContext } from '../auth';

const DAY = 86_400_000;
const startOfDay = (ts: number) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
const dayText = (ts: number) => new Date(ts).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const timeText = (ts: number) => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** Every run of the routines from `from` for `days` days, by day. */
export function planning(ctx: CoreCtx, a: AgentContext, params: MethodParams<'agent.planning'>): { text: string } {
  const p = params ?? {};
  const bots = new Map(ctx.s.bots.list().map((b) => [b.id, b]));
  const want = p.bot ? [...bots.values()].find((b) => b.id === p.bot || b.name.toLowerCase() === p.bot!.toLowerCase()) : undefined;
  if (p.bot && !want) return { text: `No bot named "${p.bot}". The bots: ${[...bots.values()].map((b) => b.name).join(', ')}.` };
  const from = p.from ? startOfDay(Date.parse(p.from)) : startOfDay(Date.now());
  if (Number.isNaN(from)) return { text: `"${p.from}" isn't a date: use YYYY-MM-DD.` };
  const days = Math.min(31, Math.max(1, p.days ?? 1));
  const to = from + days * DAY;
  const runs: { at: number; line: string }[] = [];
  const routines = ctx.s.routines.list().filter((r) => (p.paused || r.enabled) && (!want || r.botId === want.id) && bots.has(r.botId));
  for (const r of routines) {
    let job: Cron;
    try { job = new Cron(r.schedule, { paused: true }); } catch { continue; }
    let prev = new Date(from - 1000);
    let n = 0;
    for (;;) {
      const next = job.nextRun(prev);
      if (!next || next.getTime() >= to || n >= 48) break;
      const bot = bots.get(r.botId)!;
      runs.push({ at: next.getTime(), line: `${timeText(next.getTime())}  ${r.name} — ${bot.name}${bot.id === a.botId ? ' (you)' : ''}${r.enabled ? '' : ' [paused]'} (id ${r.id}, ${cronToHuman(r.schedule)}): ${r.prompt.replace(/\s+/g, ' ').slice(0, 140)}` });
      prev = next;
      n += 1;
    }
    job.stop();
  }
  runs.sort((x, y) => x.at - y.at);
  if (!runs.length) return { text: `No routine runs from ${dayText(from)}${days > 1 ? ` for ${days} days` : ''}${want ? ` for ${want.name}` : ''}.` };
  const out: string[] = [];
  let day = -1;
  for (const r of runs.slice(0, 300)) {
    const d = startOfDay(r.at);
    if (d !== day) { out.push(`${out.length ? '\n' : ''}${dayText(d)}:`); day = d; }
    out.push(`- ${r.line}`);
  }
  if (runs.length > 300) out.push(`…and ${runs.length - 300} more.`);
  return { text: `Times are this computer's local time (now ${new Date().toLocaleString('en-GB')}).\n${out.join('\n')}` };
}

/** Files shared in the chats, newest first, by name, kind, who shared it, bot and age. */
export function library(ctx: CoreCtx, params: MethodParams<'agent.library'>): { text: string } {
  const p = params ?? {};
  const bots = new Map(ctx.s.bots.list().map((b) => [b.id, b]));
  const want = p.bot ? [...bots.values()].find((b) => b.id === p.bot || b.name.toLowerCase() === p.bot!.toLowerCase()) : undefined;
  const q = (p.query ?? '').trim().toLowerCase();
  const after = p.days ? Date.now() - p.days * DAY : 0;
  const kindOk = (mime: string) => !p.kind || p.kind === 'any'
    || (p.kind === 'image' && mime.startsWith('image/')) || (p.kind === 'video' && mime.startsWith('video/'))
    || (p.kind === 'audio' && mime.startsWith('audio/')) || (p.kind === 'document' && !/^(image|video|audio)\//.test(mime));
  const files = ctx.store.files.get();
  const out: string[] = [];
  let total = 0;
  for (let i = files.length - 1; i >= 0; i--) {
    const f = files[i]!;
    if (f.internal || f.createdAt < after || !kindOk(f.mimeType)) continue;
    const botId = f.threadId ? ctx.s.threads.get(f.threadId)?.botId : undefined;
    if (want && botId !== want.id) continue;
    if (p.from && p.from !== 'any' && (f.from ?? 'you') !== (p.from === 'bots' ? 'bot' : 'you')) continue;
    if (q && !`${f.name} ${f.caption ?? ''}`.toLowerCase().includes(q)) continue;
    total += 1;
    if (out.length >= (p.limit ?? 30)) continue;
    const who = f.from === 'bot' ? `sent by ${botId ? bots.get(botId)?.name ?? 'a bot' : 'a bot'}` : `from the user${botId ? ` to ${bots.get(botId)?.name ?? 'a bot'}` : ''}`;
    out.push(`- ${f.name} (${f.mimeType}, ${Math.max(1, Math.round(f.size / 1024))} KB, ${new Date(f.createdAt).toLocaleString('en-GB')}, ${who})${f.caption ? ` "${f.caption.slice(0, 80)}"` : ''}\n  path: ${f.storedPath}`);
  }
  if (!out.length) return { text: 'No file in the Library matches.' };
  return { text: `${total} file(s) match${total > out.length ? `, the newest ${out.length} shown` : ''}. Read one at its path, or hand it to the user with send_file.\n${out.join('\n')}` };
}

/** Apps of the Marketplace's directory matching what the bot looks for. */
export function market(ctx: CoreCtx, a: AgentContext, p: MethodParams<'agent.market'>): { text: string } {
  const apps = ctx.s.composioFor(ctx.s.logins.scopeOfBotId(a.botId));
  const r = apps.catalog({ search: p.query, limit: Math.min(30, p.limit ?? 12) });
  if (!r.toolkits.length) return { text: `Nothing in the Marketplace for "${p.query}".` };
  const lines = r.toolkits.map((x) => `- ${x.name} (slug ${x.slug})${x.categories.length ? ` [${x.categories.slice(0, 3).join(', ')}]` : ''}${x.description ? `: ${x.description.slice(0, 140)}` : ''}`);
  return { text: `${r.total ?? r.toolkits.length} app(s) in the Marketplace match. To use one, ask the user to connect it with apps_request (its slug).\n${lines.join('\n')}` };
}

/* ------------------------------------------------------------------ the whole app, for a bot to know and explain it */

/**
 * The interface, as a map a bot can guide the user with (2026-12-06: "the agents know the interface and can guide us
 * if we don't find something"). Kept here, read on demand, so it costs no tokens in every turn.
 */
const GUIDE = `AppuBot's window, left to right:
- Activity bar (far left, icons): Bots (the list of bots), Search (messages, bots, files, routines and settings at once), Dashboard (cards of numbers, charts, notes and tables bots put up and keep fresh; it opens in a window of its own too), Library (every file shared in the chats: pictures, videos, audio, documents), Planning (the routines' calendar by day; "New routine" picks the bot), Marketplace (apps to connect: Gmail, Notion, Slack…), Usage (this computer's CPU, memory, disk, and the tokens and cost the agents used), Journal (hidden at first, under ⋯: what each proactive bot did when it woke by itself, stayed quiet or wrote, and the things it keeps open to follow up). A bot turns proactive in its settings panel (the Proactive card: how often, which hours). At the bottom: the computer switcher (this computer, an AppuBot Cloud computer, a self-hosted one like a VPS) and the profile picture, which opens Settings.
- Sidebar: the bots, pinned ones first, in folders the user makes by dragging a bot onto another or into a folder; a bot's threads unfold when its arrow is clicked. Search sits at its top (⌘K / Ctrl+K: bots, threads, messages, settings and actions).
- Chat: a tab per open bot in the top bar (+ opens a bot or a new thread; subagents a bot starts open there as read-only tabs). On the right of the top bar: the background terminals ("1 task") and subagents menus while there are some, the model picker, the browser view, pin, and the side panel toggle. Above the message box: the bot's to-do list while it has one. In the message box: / for commands and skills, @ for bots, files and connected apps.
- Side panel (right): the bot's threads, its settings (name, look, job, instructions, agent, model, effort, mode, computer use, apps), skills, memory, routines, files, computer and browser live views.
- Settings (full page, from the profile picture): General, Appearance (theme, palettes, zoom, Dots), Agents (sign in to Claude Code, Codex, OpenCode…, default agent and model, backup models), Instructions (for every bot), About you, Vault (passwords, cards, API keys), Apps, Devices (phones paired with a QR code, AppuBot Connect, Tailscale), Computer use, Channels (Telegram, WhatsApp…), Voice, Usage, Storage, Server (version and self-updates of a self-hosted server), Account, Billing, About.
- A phone pairs from Settings › Devices › "Pair a phone" (a QR code to scan with the AppuBot phone app); a self-hosted computer shows its own QR with its public address.`;

const ago = (ts?: number) => {
  if (!ts) return '';
  const m = Math.round((Date.now() - ts) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

function botsPart(ctx: CoreCtx, a: AgentContext): string {
  const st = ctx.s.settings.get();
  const threads = ctx.s.threads.list({ limit: 100_000 });
  const providers = new Map(ctx.s.providers.list().map((p) => [p.id, p]));
  const lines = ctx.s.bots.list().map((b) => {
    const chat = currentChat(threads, b.id);
    const model = chat?.models?.find((m) => m.id === (chat.modelId ?? b.modelId))?.name ?? b.modelId ?? (b.providerId === st.defaultProviderId && st.defaultModelId ? st.defaultModelId : "its agent's default");
    const bits = [
      `agent ${providers.get(b.providerId)?.name ?? b.providerId}`, `model ${model}`,
      ...(b.effort ? [`effort ${b.effort}`] : []), ...(b.fast ? ['fast'] : []), ...(b.modeId ? [`mode ${b.modeId}`] : []),
      `computer use ${b.computerUse ? 'on' : 'off'}`, ...(b.chief ? ['chief'] : []), ...(b.pinned ? ['pinned'] : []), ...(b.folder ? [`folder "${b.folder}"`] : []),
    ];
    const now = chat ? `${chat.status}${chat.title ? ` in "${chat.title}"` : ''}${chat.updatedAt ? `, ${ago(chat.updatedAt)}` : ''}` : 'no chat yet';
    return `- ${b.name}${b.id === a.botId ? ' (you)' : ''}${b.title ? `, ${b.title}` : ''} [id ${b.id}]: ${now}. ${bits.join(', ')}.${b.job ? ` Job: ${b.job}` : ''}`;
  });
  return `Bots (${lines.length}):\n${lines.join('\n')}`;
}

function activityPart(ctx: CoreCtx, a: AgentContext): string {
  const threads = ctx.s.threads.list({ limit: 100_000 });
  const bots = new Map(ctx.s.bots.list().map((b) => [b.id, b]));
  const out: string[] = [];
  const recent = threads.filter((t) => t.status !== 'idle' || (t.updatedAt ?? 0) > Date.now() - SIDE_WORK_KEEP_MS);
  for (const t of recent.slice(0, 30)) {
    const bot = bots.get(t.botId);
    if (!bot) continue;
    const msgs = ctx.s.threads.messages(t.id, { limit: 60 });
    const tasks = liveTasks(backgroundTasks(msgs));
    const subs = liveSubagents(subagents(msgs));
    if (t.status === 'idle' && !tasks.length && !subs.length) continue;
    out.push(`${bot.name}${bot.id === a.botId ? ' (you)' : ''}, thread "${t.title || 'untitled'}" [${t.id}]: ${t.status}`);
    for (const x of tasks) out.push(`  - terminal ${x.state}: ${x.command.slice(0, 120)}${x.description ? ` (${x.description})` : ''}${x.output ? `; last output: ${x.output.split('\n').slice(-2).join(' ').slice(0, 160)}` : ''}`);
    for (const s of subs) out.push(`  - subagent ${s.name}${s.kind ? ` (${s.kind})` : ''} ${s.state}: ${s.task}${s.steps.length ? `, ${s.steps.length} steps` : ''}`);
  }
  return out.length ? `At work now (and side work of the last hour):\n${out.join('\n')}` : 'Nothing at work right now: every bot is idle, no terminals or subagents running.';
}

function settingsPart(ctx: CoreCtx): string {
  const st = ctx.s.settings.get();
  const providers = ctx.s.providers.list().filter((p) => p.installed);
  return [
    'Settings:',
    `- New bots start on ${providers.find((p) => p.id === st.defaultProviderId)?.name ?? st.defaultProviderId}${st.defaultModelId ? `, model ${st.defaultModelId}` : ''}${st.defaultEffort ? `, effort ${st.defaultEffort}` : ''}${st.defaultFast ? ', fast mode' : ''}, mode ${st.defaultModeId}${st.defaultBackups?.length ? `; backup models: ${st.defaultBackups.map((b) => `${b.providerId}/${b.modelId}`).join(', ')}` : ''}.`,
    `- Theme ${st.theme}${st.palette ? `, palette ${st.palette}` : ''}; chat view ${st.chatView}.`,
    `- Notifications: desktop ${st.notifications.desktop ? 'on' : 'off'}, phone ${st.notifications.mobile ? 'on' : 'off'}.`,
    `- Computer use ${st.computer.enabled ? 'allowed' : 'off'}${st.computer.background ? ' (background mode)' : ''}; approvals ${st.approvals.policy}.`,
    `- AppuBot Connect ${st.connect.enabled ? 'on' : 'off'}; keep awake ${st.power.keepAwake ? 'on' : 'off'}; start at login ${st.launchAtLogin ? 'on' : 'off'}.`,
    `- Agents installed: ${providers.map((p) => `${p.name}${p.enabled ? '' : ' (off)'}${p.auth?.state === 'logged_out' || p.authStatus === 'needs_auth' ? ' (signed out)' : ''}`).join(', ') || 'none'}.`,
  ].join('\n');
}

async function computerPart(ctx: CoreCtx): Promise<string> {
  const info = ctx.s.system.info();
  const out = [`This computer: AppuBot ${info.version}${ctx.deps.selfHosted ? ' (a self-hosted server)' : ctx.deps.cloud ? ' (an AppuBot Cloud computer)' : ''}.`];
  try {
    const s = await ctx.s.system.stats();
    const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
    out.push(`- ${s.hostName}, ${s.platform} ${s.osRelease}, ${s.cpuModel} (${s.cores} cores): CPU ${Math.round(s.cpuPct)} %, memory ${gb(s.memUsed)} of ${gb(s.memTotal)}, disk ${gb(s.diskUsed)} of ${gb(s.diskTotal)}; AppuBot uses ${gb(s.appMem)}; ${s.busy} chat${s.busy === 1 ? '' : 's'} at work.`);
  } catch { /* no stats */ }
  try {
    const u = await ctx.s.usage.summary('today', 'bots');
    out.push(`- Bots used today: ${u.totals.tokens.toLocaleString('en')} tokens, about $${u.totals.costUsd.toFixed(2)}${u.models.length ? ` (most: ${u.models.slice(0, 3).map((m) => `${m.name} $${m.costUsd.toFixed(2)}`).join(', ')})` : ''}.`);
  } catch { /* no usage */ }
  const devices = ctx.s.devices.list();
  out.push(`- Paired devices: ${devices.length ? devices.map((d) => `${d.name}${d.online ? ' (online)' : ''}`).join(', ') : 'none (Settings › Devices › Pair a phone shows a QR code)'}.`);
  try {
    const others = ctx.s.selfHosted.list().computers;
    if (others.length) out.push(`- Other computers it switches to: ${others.map((c) => `${c.name} (${c.publicUrl})`).join(', ')}.`);
  } catch { /* none */ }
  try {
    const apps = ctx.s.composio.connectedSlugs();
    out.push(`- Connected apps: ${apps.length ? apps.map((slug) => ctx.s.composio.appName(slug)).join(', ') : 'none'}.`);
  } catch { /* apps off */ }
  return out.join('\n');
}

/** How much of each agent's plan is used, per window, and when it resets (the Usage page's limits). */
async function usagePart(ctx: CoreCtx): Promise<string> {
  const out = ['## Usage'];
  let limits: Awaited<ReturnType<typeof ctx.s.limits.request>>['limits'] = [];
  try { limits = (await ctx.s.limits.request('', undefined, 'stale')).limits; } catch { limits = ctx.s.limits.list(''); }
  const name = (id: string) => ctx.s.providers.list().find((p) => p.id === id)?.name ?? id;
  const resets = (ts?: number) => (ts ? `, resets ${new Date(ts).toLocaleString()}` : '');
  for (const l of limits) {
    if (l.status === 'unavailable' || l.status === 'signed_out') { out.push(`- ${name(l.providerId)}: ${l.status === 'signed_out' ? 'not signed in' : 'no plan limits (API key or local model)'}.`); continue; }
    const windows = l.windows.map((w) => `${w.label} ${Math.round(w.usedPercent)}% used${w.status && w.status !== 'ok' ? ` (${w.status})` : ''}${resets(w.resetsAt)}${w.models ? ` [${w.models}]` : ''}`);
    const extra = l.extra?.enabled ? `; extra usage USD ${l.extra.usedUsd ?? 0}${l.extra.limitUsd ? ` of ${l.extra.limitUsd}` : ''}` : '';
    out.push(`- ${name(l.providerId)}${l.plan ? ` (${l.plan})` : ''}: ${windows.length ? windows.join('; ') : l.message ?? 'nothing read yet'}${extra}.`);
  }
  if (out.length === 1) out.push('- No agent reports plan limits here.');
  return out.join('\n');
}

export async function overview(ctx: CoreCtx, a: AgentContext, params: MethodParams<'agent.overview'>): Promise<{ text: string }> {
  const part = params?.part ?? 'all';
  const parts: string[] = [];
  if (part === 'all' || part === 'bots') parts.push(botsPart(ctx, a));
  if (part === 'all' || part === 'activity') parts.push(activityPart(ctx, a));
  if (part === 'all' || part === 'settings') parts.push(settingsPart(ctx));
  if (part === 'all' || part === 'computer' || part === 'usage') parts.push(await computerPart(ctx));
  if (part === 'all' || part === 'usage') parts.push(await usagePart(ctx));
  if (part === 'guide') parts.push(GUIDE);
  return { text: parts.join('\n\n') };
}

/** Opens a page in the user's windows that show this computer. */
export function navigate(ctx: CoreCtx, a: AgentContext, p: MethodParams<'agent.navigate'>): { text: string } {
  let botId: string | undefined;
  if (p.bot) {
    const q = p.bot.trim().toLowerCase();
    const all = ctx.s.bots.list();
    const bot = all.find((b) => b.id === p.bot) ?? all.find((b) => b.name.toLowerCase() === q) ?? all.find((b) => b.name.toLowerCase().startsWith(q));
    if (!bot) return { text: `No bot "${p.bot}". The bots: ${all.map((b) => b.name).join(', ')}.` };
    botId = bot.id;
  } else if (p.to === 'chat' || p.to === 'bot-settings') botId = a.botId;
  ctx.bus.emit('ui.navigate', { to: p.to, ...(p.section ? { section: p.section } : {}), ...(botId ? { botId } : {}), ...(p.query ? { query: p.query } : {}) });
  return { text: `Opened ${p.to}${p.section ? ` › ${p.section}` : ''} in the user's AppuBot window${ctx.deps.selfHosted ? ' (if they have it open on this computer)' : ''}. Tell them what to look at there.` };
}

/** The app's defaults a bot may change for the user; each applies at once and the windows follow (`settings.updated`). */
export function updateSettings(ctx: CoreCtx, p: MethodParams<'agent.settings.update'>): { text: string } {
  const st = ctx.s.settings.get();
  const patch: Record<string, unknown> = {};
  const said: string[] = [];
  if (p.defaultProviderId !== undefined) {
    const prov = ctx.s.providers.list().find((x) => x.id === p.defaultProviderId && x.installed && x.enabled);
    if (!prov) return { text: `No agent "${p.defaultProviderId}". Agents: ${ctx.s.providers.list().filter((x) => x.installed && x.enabled).map((x) => x.id).join(', ')}.` };
    patch.defaultProviderId = prov.id; said.push(`new bots start on ${prov.name}`);
    if (p.defaultModelId === undefined) patch.defaultModelId = '';
  }
  if (p.defaultModelId !== undefined) { patch.defaultModelId = p.defaultModelId; said.push(`default model ${p.defaultModelId || "the agent's own"}`); }
  if (p.defaultEffort !== undefined) { patch.defaultEffort = p.defaultEffort; said.push(`default effort ${p.defaultEffort || "the model's own"}`); }
  if (p.defaultFast !== undefined) { patch.defaultFast = p.defaultFast; said.push(`fast mode by default ${p.defaultFast ? 'on' : 'off'}`); }
  if (p.notifyDesktop !== undefined || p.notifyMobile !== undefined) {
    patch.notifications = { ...st.notifications, ...(p.notifyDesktop !== undefined ? { desktop: p.notifyDesktop } : {}), ...(p.notifyMobile !== undefined ? { mobile: p.notifyMobile } : {}) };
    said.push('notifications updated');
  }
  if (p.chatView !== undefined) { patch.chatView = p.chatView; said.push(`chat view ${p.chatView}`); }
  if (!said.length) return { text: 'Nothing to change: send at least one setting.' };
  ctx.s.settings.update(patch as Parameters<typeof ctx.s.settings.update>[0]);
  return { text: `Saved: ${said.join('; ')}.` };
}
