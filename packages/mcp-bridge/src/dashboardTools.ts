/**
 * The Dashboard's tools (`agent.dashboard.*`): the bot lists, adds, changes and removes cards on the person's Dashboard
 * page. A card's refresh (a URL or a command, run on a schedule without the bot) waits for the person's Allow on the
 * card, which a tool can never give: the tools say so, so the bot tells the person.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DASHBOARD_COLUMNS, DASHBOARD_ROWS_MAX, DashboardCardKind, type MethodName } from '@appubot/protocol';

const DATA_HELP = [
  'number: {value, unit?, change? ("+12%"), trend? (up|down|flat), spark? (recent values, drawn as a small line)}',
  'chart: {type: line|bar|area|pie, labels: [...], series: [{name, values: [...]}], stacked?}',
  'note: {text} (Markdown; ```lang code blocks are highlighted and ```mermaid blocks drawn)',
  'table: {columns: [...], rows: [[...], ...]}',
  'list: {items: [{text, meta?, done?, tone? (ok|warn|bad|info)}]}',
  'progress: {items: [{label, value, max? (100 if left out), tone?}]}',
  'image: {path (absolute path of a PNG, JPEG, GIF or WebP file on this computer) or url (an https link, shown once the user allows its site), alt?, fit? (cover|contain)}',
  'code: {code, language? ("ts", "python", "sql"…), filename?, wrap?} e.g. {"code": "SELECT count(*) FROM orders;", "language": "sql"}',
  'mermaid: {source} e.g. {"source": "graph LR\\n  A[Order] --> B[Invoice] --> C[Paid]"}',
  'kpis: {items: [{label, value, unit?, change?, trend?}]} (up to 12 numbers side by side) e.g. {"items": [{"label": "MRR", "value": "$12.4K", "change": "+8%", "trend": "up"}, {"label": "Churn", "value": 1.9, "unit": "%"}]}',
  'gauge: {value, min? (0), max? (100), unit?, label?, tone?} e.g. {"value": 72, "unit": "%", "label": "Disk used", "tone": "warn"}',
  'heatmap: {days: [{date: "YYYY-MM-DD", value}], unit?} (a calendar of weeks, up to a year) e.g. {"days": [{"date": "2026-12-01", "value": 3}, {"date": "2026-12-02", "value": 7}], "unit": "commits"}',
  'timeline: {items: [{time, title, detail?, tone?}]} e.g. {"items": [{"time": "09:40", "title": "Deployed 1.4", "tone": "ok"}, {"time": "11:02", "title": "Error rate up", "detail": "API p95 1.8 s", "tone": "bad"}]}',
  'kanban: {columns: [{name, tone?, cards: [{text, meta?, tone?}]}]} (up to 6 columns) e.g. {"columns": [{"name": "To do", "cards": [{"text": "Renew domain", "meta": "Fri"}]}, {"name": "Done", "tone": "ok", "cards": []}]}',
  'media: {path (absolute path of a video (MP4, M4V, WebM, MOV) or a sound (MP3, M4A, AAC, WAV, OGG, Opus, FLAC) on this computer, 100 MB at most) or url (an https link) with type (video|audio), name?} e.g. {"path": "/Users/me/Movies/demo.mp4"}',
  'app: {html} (an interactive card: your own page, HTML with inline <style> and <script>, 200 KB at most: a calculator, a timer, a small game, a slider that redraws a chart, a form that works something out. It runs sandboxed, with no access to the app, other cards, storage or forms, and no network unless you list origins in network) e.g. {"html": "<input type=range id=r value=40><b id=o>40</b><script>r.oninput=()=>o.textContent=r.value</script>"}',
].join('; ');

export const DASHBOARD_TOOLS = {
  dashboard_list_cards: {
    description: 'The user\'s Dashboard (a part of the AppuBot app any bot can add cards to): its pages (the user\'s own, and bots\' own spaces), then each card\'s id, kind, title, page, size and place, data, and its refresh with whether the user allowed it. Look before changing a card someone else made.',
    input: z.object({}),
  },
  dashboard_set_card: {
    description: `Add a card to the user's Dashboard, or change one (same id): a number, a chart, a note, a table, a list, progress bars, a picture, code, a Mermaid diagram, a row of numbers (kpis), a gauge, a calendar heatmap, a timeline, a kanban board, a video or sound (media), or an interactive card of your own (app: HTML, CSS and JavaScript). The user moves, resizes and removes cards themselves. For data that changes, give the card a refresh (not an interactive card, a picture or a media card): a URL (read with GET) or a shell command (run in your folder), every few minutes, whose answer replaces the card's data with no model call: JSON shaped like the card's data (or the part at pick), or plain text for a number, a gauge, a note, code or a Mermaid diagram. An interactive card reaches the internet only at the https origins you list in network (e.g. ["https://api.coingecko.com"]) and a linked picture or video only at its own; the user allows them once on the card (and again when the list changes), and until then the card has no network: tell the user to allow it. A refresh runs only after the user taps Allow on the card, and asks again when its URL or command changes; tell the user to allow it. Data by kind: ${DATA_HELP}.`,
    input: z.object({
      id: z.string().max(60).optional().describe('The card to change, or a new card\'s own id (letters, digits, - and _), e.g. "sales-today"; left out, a new id'),
      title: z.string().max(80).describe('A short title, e.g. "Open issues"'),
      kind: DashboardCardKind,
      data: z.record(z.string(), z.unknown()).describe('The card\'s data, shaped by its kind (see above)'),
      page: z.string().max(60).optional().describe('The Dashboard page it goes on: a page\'s id or name from dashboard_list_cards, "mine" for your own page (made with your name if you have none), or a new name to make that page. Left out: a new card on the first page; a card you change stays where it is'),
      width: z.number().int().min(2).max(DASHBOARD_COLUMNS).optional().describe(`Columns of ${DASHBOARD_COLUMNS} (number 3, chart 6, kanban 8 if left out)`),
      height: z.number().int().min(2).max(DASHBOARD_ROWS_MAX).optional().describe('Rows (number 2, chart 4 if left out)'),
      refresh: z.object({
        url: z.string().optional().describe('An http(s) URL that answers JSON or text'),
        command: z.string().optional().describe('A shell command that prints JSON or text; it gets a bare environment (PATH, HOME), not your keys'),
        every_minutes: z.number().positive().describe('How often (1 minute at least)'),
        pick: z.string().optional().describe('A dot path into the JSON answer, e.g. "data.total" or "items.0"'),
      }).nullable().optional().describe('Keep the card up to date on its own (url or command); null takes the refresh away; left out keeps the card\'s'),
      network: z.array(z.string()).max(10).nullable().optional().describe('An interactive card\'s https origins on the internet, e.g. ["https://api.coingecko.com"] (public hosts only, the user allows them); null takes them away; left out keeps the card\'s'),
    }),
  },
  dashboard_remove_card: {
    description: 'Remove a card from the user\'s Dashboard.',
    input: z.object({ id: z.string() }),
  },
} as const;

type Call = (method: MethodName, params: Record<string, unknown>) => Promise<unknown>;
type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };
const text = (t: string): Result => ({ content: [{ type: 'text', text: t }] });
const fail = (e: unknown): Result => ({ content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });

/** Registers the Dashboard's tools on the bridge's server. Returns their names. */
export function addDashboardTools(server: McpServer, call: Call): string[] {
  const names: string[] = [];
  const add = <K extends keyof typeof DASHBOARD_TOOLS>(name: K, run: (a: z.infer<(typeof DASHBOARD_TOOLS)[K]['input']>) => Promise<Result>) => {
    const t = DASHBOARD_TOOLS[name];
    server.registerTool(name, { description: t.description, inputSchema: t.input.shape, _meta: { 'anthropic/alwaysLoad': true } }, (async (a: z.infer<(typeof DASHBOARD_TOOLS)[K]['input']>) => {
      try { return await run(a); } catch (e) { return fail(e); }
    }) as never);
    names.push(name);
  };
  add('dashboard_list_cards', async () => text(((await call('agent.dashboard.list', {})) as { text: string }).text));
  add('dashboard_set_card', async (a) => {
    const refresh = a.refresh === null ? null : a.refresh
      ? { ...(a.refresh.url !== undefined ? { url: a.refresh.url } : {}), ...(a.refresh.command !== undefined ? { command: a.refresh.command } : {}), everyMinutes: a.refresh.every_minutes, ...(a.refresh.pick !== undefined ? { pick: a.refresh.pick } : {}) }
      : undefined;
    const r = await call('agent.dashboard.set', {
      ...(a.id !== undefined ? { id: a.id } : {}), title: a.title, kind: a.kind, data: a.data,
      ...(a.width !== undefined ? { w: a.width } : {}), ...(a.height !== undefined ? { h: a.height } : {}),
      ...(a.page !== undefined ? { page: a.page } : {}),
      ...(refresh !== undefined ? { refresh } : {}),
      ...(a.network !== undefined ? { network: a.network } : {}),
    }) as { text: string };
    return text(r.text);
  });
  add('dashboard_remove_card', async (a) => text(((await call('agent.dashboard.remove', { id: a.id })) as { text: string }).text));
  return names;
}
