/**
 * Dev-only: the Dashboard in the browser preview (`?main=dashboard`): a board of sample cards of every kind but a
 * picture, one of them with a refresh waiting for its Allow. `&dashboard=empty` starts with no cards, `&dashboard=rich`
 * with the richer kinds (code, a diagram, numbers in a row, a gauge, a heatmap, a timeline, a kanban board, a sound),
 * `&dashboard=apps` with interactive cards (a slider-driven chart, a small game, one whose internet access waits for its
 * Allow) and a linked picture waiting for its Allow. An interactive card's page is drawn here as the gateway draws it
 * (`dashboardPageHtml`, framed by mockDocuments.ts).
 */
import { DASHBOARD_SIZES, clampBox, dashboardSourceKey, freeSpot, settleBoxes, type Dashboard, type DashboardCard, type DashboardPage } from '@appubot/protocol';
import type { Handlers } from './mockHandlers';
import type { MockGateway } from './MockGateway';
import { GatewayError } from '../lib/gateway';
import { IDS, ago } from './mockIds';

type DashboardHandlers = Pick<Handlers, 'dashboard.get' | 'dashboard.layout' | 'dashboard.remove' | 'dashboard.addPage' | 'dashboard.renamePage' | 'dashboard.removePage' | 'dashboard.orderPages' | 'dashboard.moveCard' | 'dashboard.refresh' | 'dashboard.allow' | 'dashboard.deny' | 'dashboard.allowNetwork' | 'dashboard.denyNetwork' | 'dashboard.page' | 'dashboard.hostPage' | 'agent.dashboard.list' | 'agent.dashboard.set' | 'agent.dashboard.remove'>;

const MIN = 60_000;
const at = { updatedAt: ago(20 * MIN), botId: IDS.appu };

function sample(): DashboardCard[] {
  return [
    { ...at, id: 'revenue', title: 'Revenue this month', kind: 'number', x: 0, y: 0, w: 3, h: 2, data: { value: '$12.4K', change: '+8.1%', trend: 'up', spark: [6.1, 6.8, 7.2, 7.0, 8.4, 9.1, 9.6, 10.2, 11.0, 11.4, 12.4] } },
    { ...at, id: 'users', title: 'Active users', kind: 'number', x: 3, y: 0, w: 3, h: 2, data: { value: 1284, change: '+6%', trend: 'up', spark: [910, 980, 1010, 1002, 1090, 1150, 1170, 1230, 1284] } },
    { ...at, id: 'issues', title: 'Open issues', kind: 'number', x: 6, y: 0, w: 3, h: 2, data: { value: 23, change: '−4 today', trend: 'down', spark: [31, 30, 29, 30, 28, 27, 27, 23] } },
    { ...at, id: 'uptime', title: 'Uptime', kind: 'number', x: 9, y: 0, w: 3, h: 2, data: { value: '99.98', unit: '%', change: '30 days', trend: 'flat' }, source: { kind: 'url', target: 'https://status.appu.bot/api/uptime.json', everyS: 300, pick: 'month', allowed: true }, refreshedAt: ago(2 * MIN) },
    { ...at, id: 'signups', title: 'Signups', kind: 'chart', x: 0, y: 2, w: 6, h: 4, data: { type: 'area', stacked: true, labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], series: [{ name: 'Desktop', values: [42, 51, 48, 63, 70, 38, 35] }, { name: 'Phone', values: [18, 22, 25, 24, 31, 27, 22] }] } },
    { ...at, botId: IDS.ledger, id: 'agents', title: 'Tokens by agent', kind: 'chart', x: 6, y: 2, w: 3, h: 4, data: { type: 'pie', labels: ['Claude Code', 'Codex', 'OpenCode'], series: [{ name: 'Tokens', values: [612_000, 288_000, 94_000] }] } },
    { ...at, id: 'goals', title: 'This week', kind: 'progress', x: 9, y: 2, w: 3, h: 4, data: { items: [{ label: 'Release 1210', value: 72 }, { label: 'Docs', value: 40 }, { label: 'Invoices sent', value: 9, max: 12, tone: 'ok' }, { label: 'Support inbox', value: 85, tone: 'warn' }] } },
    { ...at, id: 'today', title: 'Today', kind: 'list', x: 0, y: 6, w: 4, h: 4, data: { items: [{ text: 'File October GST return', done: true, meta: '09:40' }, { text: 'Review Acme invoice', tone: 'warn', meta: 'Due 5 pm' }, { text: 'Reply to Anna about Budget 2027', tone: 'info' }, { text: 'Renew the domain', tone: 'bad', meta: '2 days' }, { text: 'Back up the photo library', done: true, meta: '07:12' }] } },
    { ...at, botId: IDS.ledger, id: 'pages', title: 'Top pages', kind: 'table', x: 4, y: 6, w: 5, h: 4, data: { columns: ['Page', 'Views', 'Change'], rows: [['/download', 4210, '+12%'], ['/agents', 2980, '+4%'], ['/compare', 1764, '−2%'], ['/pricing', 1302, '+9%'], ['/releases', 866, '+1%']] } },
    { ...at, id: 'prs', title: 'Open pull requests', kind: 'list', x: 9, y: 6, w: 3, h: 4, data: { items: [{ text: 'Dashboard page' }, { text: 'Voice: faster first word' }] }, source: { kind: 'command', target: "gh pr list --repo sarthakguptadev/AppuBot --json title -q '[.[].title]'", everyS: 900, allowed: false } },
    { ...at, id: 'notes', title: 'Release notes', kind: 'note', x: 0, y: 10, w: 6, h: 3, data: { text: '**2026.1210** goes out Thursday.\n\n- Dashboard page\n- Faster voice replies\n- iMessage through Photon' } },
  ];
}

/** a year of commits, quieter at weekends, a few days off */
function commitDays(): { date: string; value: number }[] {
  const out: { date: string; value: number }[] = [];
  const end = Date.UTC(2026, 11, 10);
  for (let i = 181; i >= 0; i--) {
    const t = end - i * 86_400_000;
    const wd = new Date(t).getUTCDay();
    const v = Math.round(((Math.sin(i * 1.7) + 1) * 3 + (i % 5)) * (wd === 0 || wd === 6 ? 0.25 : 1));
    out.push({ date: new Date(t).toISOString().slice(0, 10), value: i % 23 === 0 ? 0 : v });
  }
  return out;
}

function rich(): DashboardCard[] {
  return [
    { ...at, id: 'kpis', title: 'This month', kind: 'kpis', x: 0, y: 0, w: 9, h: 2, data: { items: [{ label: 'MRR', value: '$12.4K', change: '+8.1%', trend: 'up' }, { label: 'Customers', value: 318, change: '+21', trend: 'up' }, { label: 'Churn', value: 1.9, unit: '%', change: '−0.3', trend: 'down' }, { label: 'NPS', value: 61, change: 'flat', trend: 'flat' }] } },
    { ...at, id: 'disk', title: 'Disk', kind: 'gauge', x: 9, y: 0, w: 3, h: 3, data: { value: 72, unit: '%', label: 'of 1 TB used', tone: 'warn' } },
    { ...at, id: 'query', title: 'Slow query', kind: 'code', x: 0, y: 2, w: 5, h: 5, data: { language: 'sql', filename: 'reports/monthly.sql', code: "-- the month's revenue by plan\nSELECT plan,\n       count(*)          AS customers,\n       sum(amount) / 100 AS revenue\nFROM invoices\nWHERE paid_at >= date_trunc('month', now())\nGROUP BY plan\nORDER BY revenue DESC;" } },
    { ...at, id: 'flow', title: 'Invoice flow', kind: 'mermaid', x: 5, y: 2, w: 4, h: 5, data: { source: 'graph TD\n  A[Order] --> B{Paid?}\n  B -- yes --> C[Invoice]\n  B -- no --> D[Reminder]\n  D --> B\n  C --> E[Ledger]' } },
    { ...at, id: 'deploys', title: 'Today', kind: 'timeline', x: 9, y: 3, w: 3, h: 4, data: { items: [{ time: '09:40', title: 'Deployed 1.4', tone: 'ok' }, { time: '11:02', title: 'Error rate up', detail: 'API p95 1.8 s', tone: 'bad' }, { time: '11:20', title: 'Rolled back', tone: 'warn' }, { time: '14:05', title: 'Deployed 1.4.1', tone: 'ok' }] } },
    { ...at, botId: IDS.ledger, id: 'commits', title: 'Commits', kind: 'heatmap', x: 0, y: 7, w: 5, h: 3, data: { unit: 'commits', days: commitDays() } },
    { ...at, id: 'board', title: 'Launch', kind: 'kanban', x: 5, y: 7, w: 7, h: 4, data: { columns: [{ name: 'To do', cards: [{ text: 'Write the release notes', meta: 'Thu' }, { text: 'Record the demo', tone: 'warn' }] }, { name: 'Doing', tone: 'info', cards: [{ text: 'Dashboard cards', meta: '3 of 4' }] }, { name: 'Done', tone: 'ok', cards: [{ text: 'Voice replies' }, { text: 'iMessage' }] }] } },
    { ...at, id: 'readme', title: 'How it works', kind: 'note', x: 0, y: 10, w: 5, h: 5, data: { text: 'Invoices go out on the 1st.\n\n```ts\nconst due = addDays(issued, 14);\n```\n\n```mermaid\ngraph LR\n  A[Issued] --> B[Due] --> C[Paid]\n```' } },
    { ...at, id: 'standup', title: 'Standup', kind: 'media', x: 5, y: 11, w: 4, h: 2, data: { url: '/files/f_6', type: 'audio', name: 'standup-2026-12-10.wav' } },
  ];
}

const INTEREST = `<style>
  .row{display:flex;align-items:center;gap:10px;margin:0 0 8px;font-size:12px;color:var(--muted)}
  .row b{color:var(--fg);font-weight:600;min-width:64px;text-align:right;font-variant-numeric:tabular-nums}
  input[type=range]{flex:1;-webkit-appearance:none;appearance:none;height:4px;margin:0;border-radius:2px;outline:none;background:linear-gradient(var(--c1),var(--c1)) 0/var(--p,50%) 100% no-repeat,var(--border)}
  input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;border-radius:50%;background:var(--c1);cursor:pointer}
  svg{display:block;width:100%;height:120px;margin-top:6px}
  .total{font-size:26px;font-weight:600;letter-spacing:-.03em;margin:2px 0 6px}
</style>
<div class="total" id="total"></div>
<div class="row">Monthly <input type="range" id="m" min="50" max="2000" step="50" value="500"><b id="mv"></b></div>
<div class="row">Return <input type="range" id="r" min="1" max="15" step="0.5" value="7"><b id="rv"></b></div>
<div class="row">Years <input type="range" id="y" min="1" max="40" value="20"><b id="yv"></b></div>
<svg id="chart" viewBox="0 0 300 120" preserveAspectRatio="none"></svg>
<script>
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => '$' + (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n.toFixed(0));
  function draw() {
    const m = +$('m').value, r = +$('r').value / 100 / 12, y = +$('y').value;
    for (const s of document.querySelectorAll('input')) s.style.setProperty('--p', (s.value - s.min) / (s.max - s.min) * 100 + '%');
    $('mv').textContent = fmt(m); $('rv').textContent = $('r').value + '%'; $('yv').textContent = y;
    let v = 0, paid = 0; const bars = [];
    for (let i = 1; i <= y * 12; i++) { v = v * (1 + r) + m; paid += m; if (i % 12 === 0) bars.push([v, paid]); }
    $('total').textContent = fmt(v);
    const hi = Math.max(...bars.map((b) => b[0])), w = 300 / bars.length;
    $('chart').innerHTML = bars.map((b, i) => '<rect x="' + (i * w + 1) + '" width="' + Math.max(1, w - 2) + '" y="' + (120 - b[0] / hi * 116) + '" height="' + (b[0] / hi * 116) + '" rx="2" fill="var(--c1)"/>'
      + '<rect x="' + (i * w + 1) + '" width="' + Math.max(1, w - 2) + '" y="' + (120 - b[1] / hi * 116) + '" height="' + (b[1] / hi * 116) + '" rx="2" fill="var(--c2)" opacity=".55"/>').join('');
  }
  for (const id of ['m', 'r', 'y']) $(id).addEventListener('input', draw);
  draw();
</script>`;

const GAME = `<style>
  body{padding:0!important;user-select:none}
  #field{position:relative;height:100vh;cursor:crosshair;overflow:hidden}
  #hud{position:absolute;inset:12px 14px auto;display:flex;justify-content:space-between;font-size:12px;color:var(--muted);pointer-events:none}
  #hud b{color:var(--fg);font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
  #dot{position:absolute;width:34px;height:34px;border-radius:50%;background:var(--c1);box-shadow:0 0 0 6px color-mix(in srgb,var(--c1) 25%,transparent);transform:translate(-50%,-50%);transition:left .18s,top .18s}
  #go{position:absolute;inset:0;display:grid;place-items:center}
  #go[hidden]{display:none}
  #go button{background:var(--c1);color:#fff;font-weight:600;padding:8px 16px}
</style>
<div id="field"><div id="hud"><span>Score <b id="s">0</b></span><span>Time <b id="t">20</b></span></div><div id="dot" hidden></div><div id="go"><button id="start">Start</button></div></div>
<script>
  const f = document.getElementById('field'), dot = document.getElementById('dot'), go = document.getElementById('go');
  let score = 0, left = 0, timer = 0;
  const jump = () => { dot.style.left = (10 + Math.random() * 80) + '%'; dot.style.top = (25 + Math.random() * 65) + '%'; };
  dot.addEventListener('pointerdown', (e) => { e.stopPropagation(); if (!left) return; score++; document.getElementById('s').textContent = score; jump(); });
  document.getElementById('start').onclick = () => {
    score = 0; left = 20; document.getElementById('s').textContent = 0; document.getElementById('t').textContent = left;
    go.hidden = true; dot.hidden = false; jump();
    clearInterval(timer);
    timer = setInterval(() => { left--; document.getElementById('t').textContent = left; if (left % 2 === 0) jump(); if (!left) { clearInterval(timer); dot.hidden = true; go.hidden = false; document.getElementById('start').textContent = 'Again'; } }, 1000);
  };
</script>`;

const PRICES = `<div style="font-size:12px;color:var(--muted)">BTC</div><div id="p" style="font-size:26px;font-weight:600">…</div>
<script>fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd').then((r) => r.json()).then((d) => { document.getElementById('p').textContent = '$' + d.bitcoin.usd.toLocaleString(); }).catch(() => { document.getElementById('p').textContent = 'Offline'; });</script>`;

function apps(): DashboardCard[] {
  return [
    { ...at, id: 'interest', title: 'Savings', kind: 'app', x: 0, y: 0, w: 5, h: 5, data: { html: INTEREST } },
    { ...at, id: 'game', title: 'Catch the dot', kind: 'app', x: 5, y: 0, w: 4, h: 5, data: { html: GAME } },
    { ...at, id: 'btc', title: 'Bitcoin', kind: 'app', x: 9, y: 0, w: 3, h: 3, data: { html: PRICES }, network: { origins: ['https://api.coingecko.com'], allowed: false } },
    { ...at, id: 'cover', title: 'Cover art', kind: 'image', x: 9, y: 3, w: 3, h: 3, data: { url: 'https://images.example.com/cover.jpg' }, network: { origins: ['https://images.example.com'], allowed: false } },
  ];
}

/** the cards as the mock has them now, for their pages (`dashboardPageHtml`) */
let current: DashboardCard[] = [];

/** an interactive card's page as the gateway draws it (core dashboard.ts `pageOf`); null for any other card */
export function dashboardPageHtml(id: string): string | null {
  const c = current.find((x) => x.id === id);
  return c?.kind === 'app' ? c.data.html : null;
}

/** where the window frames a card: an interactive card's page, as the gateway names it */
const withPage = (c: DashboardCard): DashboardCard => (c.kind === 'app' ? { ...c, page: `/dashboard-pages/${c.id}?at=${c.updatedAt}` } : c);

export function createDashboardHandlers(g: MockGateway): DashboardHandlers {
  const mode = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('dashboard') : null;
  let cards: DashboardCard[] = mode === 'empty' ? [] : mode === 'rich' ? rich() : mode === 'apps' ? apps() : sample();
  current = cards;
  let pages: DashboardPage[] = [{ id: 'main', name: '' }, { id: 'page_ledger', name: 'Ledger', botId: 'bot_ledger' }];
  cards = cards.map((c) => ({ ...c, pageId: 'main' }));
  const board = (): Dashboard => ({ cards: cards.map(withPage), pages });
  const set = (next: DashboardCard[]): Dashboard => { cards = next; current = next; g.emit('dashboard.updated', board()); return board(); };
  /** overlaps settled page by page, as core does */
  const settle = (list: DashboardCard[], moved?: string): DashboardCard[] => {
    const out = new Map<string, DashboardCard>();
    for (const pg of pages) for (const c of settleBoxes(list.filter((x) => (x.pageId ?? 'main') === pg.id), moved)) out.set(c.id, c);
    return list.map((c) => out.get(c.id) ?? c);
  };
  const find = (id: string): DashboardCard => {
    const c = cards.find((x) => x.id === id);
    if (!c) throw new GatewayError('not_found', `No card "${id}" on the Dashboard`);
    return c;
  };
  return {
    'dashboard.get': () => board(),
    'dashboard.layout': (p) => {
      const given = new Map(p.cards.map((c) => [c.id, c]));
      return set(settle(cards.map((c) => { const b = given.get(c.id); return b ? { ...c, x: b.x, y: b.y, w: b.w, h: b.h } : c; }), p.moved));
    },
    'dashboard.remove': (p) => { find(p.id); return set(settle(cards.filter((c) => c.id !== p.id))); },
    'dashboard.addPage': (p) => {
      const id = `page_${Date.now().toString(36)}`;
      pages = [...pages, { id, name: p.name || (p.botId ? 'Bot' : ''), ...(p.botId ? { botId: p.botId } : {}) }];
      return { ...set(cards), added: id };
    },
    'dashboard.renamePage': (p) => { pages = pages.map((x) => (x.id === p.id ? { ...x, name: p.name } : x)); return set(cards); },
    'dashboard.removePage': (p) => {
      if (pages.length <= 1) throw new GatewayError('invalid_params', 'The Dashboard keeps one page at least.');
      pages = pages.filter((x) => x.id !== p.id);
      return set(cards.filter((c) => c.pageId !== p.id));
    },
    'dashboard.orderPages': (p) => { pages = [...p.ids.map((id) => pages.find((x) => x.id === id)!).filter(Boolean), ...pages.filter((x) => !p.ids.includes(x.id))]; return set(cards); },
    'dashboard.moveCard': (p) => {
      const c = find(p.id);
      const spot = freeSpot(cards.filter((x) => x.pageId === p.pageId), c.w, c.h);
      return set(cards.map((x) => (x.id === p.id ? { ...x, ...spot, pageId: p.pageId } : x)));
    },
    'dashboard.refresh': async (p) => {
      await new Promise((r) => setTimeout(r, 400));
      return set(cards.map((c) => (c.id === p.id ? { ...c, refreshedAt: Date.now() } : c)));
    },
    'dashboard.allow': (p) => {
      const c = find(p.id);
      if (!c.source || c.source.target !== p.target) throw new GatewayError('conflict', 'This card\'s refresh changed. Look at it again.');
      return set(cards.map((x) => (x.id === p.id && x.source ? { ...x, source: { ...x.source, allowed: true }, refreshedAt: Date.now() } : x)));
    },
    'dashboard.allowNetwork': (p) => set(cards.map((x) => (x.id === p.id && x.network ? { ...x, network: { ...x.network, allowed: true } } : x))),
    'dashboard.denyNetwork': (p) => set(cards.map((x) => { if (x.id !== p.id) return x; const { network: _n, ...rest } = x; return rest as DashboardCard; })),
    // the dev window frames no card pages (no gateway to serve them)
    'dashboard.page': () => ({ html: '', origins: [], app: true }),
    'dashboard.hostPage': () => ({ path: '' }),
    'dashboard.deny': (p) => set(cards.map((x) => { if (x.id !== p.id) return x; const { source: _s, ...rest } = x; return rest as DashboardCard; })),
    'agent.dashboard.list': () => ({ text: cards.map((c) => `- ${c.id} · ${c.kind} · "${c.title}"`).join('\n') || 'The Dashboard has no cards.' }),
    'agent.dashboard.set': (p) => {
      const id = p.id ?? `card_${Date.now().toString(36)}`;
      const old = cards.find((c) => c.id === id);
      const size = { w: p.w ?? DASHBOARD_SIZES[p.kind].w, h: p.h ?? DASHBOARD_SIZES[p.kind].h };
      const box = old ? clampBox({ id, x: old.x, y: old.y, ...size }) : clampBox({ id, ...freeSpot(cards, size.w, size.h), ...size });
      const source = p.refresh ? { kind: p.refresh.url ? 'url' as const : 'command' as const, target: (p.refresh.url ?? p.refresh.command)!, everyS: Math.max(60, Math.round(p.refresh.everyMinutes * 60)) } : undefined;
      const allowed = !!source && !!old?.source && old.source.allowed && dashboardSourceKey(old.source) === dashboardSourceKey(source);
      const card = { ...box, title: p.title, kind: p.kind, data: p.data, updatedAt: Date.now(), ...(source ? { source: { ...source, allowed } } : {}) } as DashboardCard;
      set(old ? cards.map((c) => (c.id === id ? card : c)) : [...cards, card]);
      return { id, text: `Card "${p.title}" (id ${id}) is on the Dashboard.` };
    },
    'agent.dashboard.remove': (p) => { find(p.id); set(cards.filter((c) => c.id !== p.id)); return { text: 'Removed.' }; },
  };
}
