/**
 * The Dashboard: cards a bot sets are kept (whole, in dashboard.json) and laid out by the person; a refresh source runs
 * only while the person's Allow for that exact URL or command stands (a bot can't give it, a changed source loses it,
 * and only the computer's own window may give it), never more often than the minimum, backing off when it fails, and a
 * command gets a bare environment.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DASHBOARD_BACKOFF_MAX_S, DASHBOARD_REFRESH_MIN_S, DashboardCardSchema } from '@appubot/protocol';
import { createCore, type Core } from '../app';
import { FakeRuntime } from '../testing/fakeRuntime';
import { silentLogger } from '../util';
import { checkRole } from '../handlers';
import { answerData, commandEnv, fromOurOldCard, refreshDelayMs, runCommand } from './dashboard';

let root: string;
let core: Core;
const agent = { threadId: 'thr_1', botId: 'bot_1' };

function make(): Core {
  return createCore({
    paths: { dataDir: join(root, 'data'), botsRoot: join(root, 'bots'), filesDir: join(root, 'data', 'files'), logsDir: join(root, 'logs'), bridgePath: '/nonexistent/bridge.mjs' },
    runtime: (hooks) => new FakeRuntime(hooks),
    openExternal: () => undefined,
    openTerminal: () => undefined,
    nativeNotify: () => undefined,
    version: '2026.1210.1',
    hostName: 'test-mac',
    log: silentLogger,
    quiet: true,
    computerBackends: () => [],
    helperTransport: () => null,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'appubot-dashboard-'));
  core = make();
});
afterEach(() => {
  core.services.dashboard.stop();
  rmSync(root, { recursive: true, force: true });
});

const svc = () => core.services.dashboard;
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the board', () => {
  it('places new cards in the first free spot, keeps them in dashboard.json, and reads them back after a restart', () => {
    svc().agentSet(agent, { id: 'a', title: 'Open issues', kind: 'number', data: { value: 12, spark: [8, 10, 12] } });
    svc().agentSet(agent, { id: 'b', title: 'Sales', kind: 'chart', data: { type: 'bar', labels: ['Mon', 'Tue'], series: [{ name: 'EUR', values: [3, 5] }] } });
    svc().agentSet(agent, { id: 'c', title: 'Notes', kind: 'note', data: { text: '**Ship** it' }, w: 3 });
    const cards = svc().get().cards;
    expect(cards.map((c) => [c.id, c.x, c.y, c.w, c.h])).toEqual([['a', 0, 0, 3, 2], ['b', 3, 0, 6, 4], ['c', 9, 0, 3, 3]]);
    expect(cards[0]!.botId).toBe('bot_1');
    svc().stop();
    const file = JSON.parse(readFileSync(join(root, 'data', 'dashboard.json'), 'utf8'));
    expect(file.cards).toHaveLength(3);
    // written whole, through a temporary file renamed into place: none is left behind
    expect(readdirSync(join(root, 'data')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    const again = make();
    expect(again.services.dashboard.get().cards.map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });

  it('refuses data that does not fit the kind, and a full board', () => {
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'chart', data: { type: 'donut' } })).toThrow(/doesn't fit a chart card/);
    expect(() => svc().agentSet(agent, { id: 'bad id!', title: 'x', kind: 'note', data: { text: '' } })).toThrow(/card id/);
    for (let i = 0; i < 40; i++) svc().agentSet(agent, { title: `n${i}`, kind: 'number', data: { value: i } });
    expect(() => svc().agentSet(agent, { title: 'one more', kind: 'number', data: { value: 1 } })).toThrow(/full/);
  });

  it('settles the layout after a move: the moved card keeps its place and the rest close up around it', () => {
    svc().agentSet(agent, { id: 'a', title: 'a', kind: 'number', data: { value: 1 } });
    svc().agentSet(agent, { id: 'b', title: 'b', kind: 'number', data: { value: 2 } });
    const moved = svc().layout({ moved: 'b', cards: [{ id: 'a', x: 0, y: 0, w: 3, h: 2 }, { id: 'b', x: 0, y: 0, w: 4, h: 3 }] });
    expect(moved.cards.map((c) => [c.id, c.x, c.y, c.w, c.h])).toEqual([['a', 0, 3, 3, 2], ['b', 0, 0, 4, 3]]);
    const removed = svc().remove('b');
    expect(removed.cards.map((c) => [c.id, c.y])).toEqual([['a', 0]]);
  });

  it('stores an image card\'s picture as a file of the computer, never a link', () => {
    const png = join(root, 'chart.png');
    writeFileSync(png, Buffer.from('89504e470d0a1a0a', 'hex'));
    svc().agentSet(agent, { id: 'img', title: 'Chart', kind: 'image', data: { path: png, alt: 'A chart' } });
    const card = svc().get().cards[0]!;
    expect(card.kind).toBe('image');
    expect((card.data as { url: string }).url).toMatch(/^\/files\/file_/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'image', data: { path: 'https://example.com/a.png' } })).toThrow(/absolute path/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'image', data: { path: png }, refresh: { url: 'https://example.com', everyMinutes: 5 } })).toThrow(/doesn't refresh/);
  });

  it('stores a media card\'s video or sound as a file of the computer, a sound in a small card', () => {
    const wav = join(root, 'standup.wav');
    writeFileSync(wav, Buffer.from('RIFF0000WAVE'));
    svc().agentSet(agent, { id: 'snd', title: 'Standup', kind: 'media', data: { path: wav } });
    const card = svc().get().cards[0]!;
    expect(card).toMatchObject({ kind: 'media', w: 4, h: 2, data: { type: 'audio', name: 'standup.wav' } });
    expect((card.data as { url: string }).url).toMatch(/^\/files\/file_/);
    const mp4 = join(root, 'demo.mp4');
    writeFileSync(mp4, Buffer.from('00000018667479706d703432', 'hex'));
    svc().agentSet(agent, { id: 'vid', title: 'Demo', kind: 'media', data: { path: mp4 } });
    expect(svc().get().cards.find((c) => c.id === 'vid')).toMatchObject({ w: 6, h: 4, data: { type: 'video' } });
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'media', data: { path: 'https://example.com/a.mp4' } })).toThrow(/absolute path/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'media', data: { path: join(root, 'notes.txt') } })).toThrow(/absolute path/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'media', data: { path: wav }, refresh: { url: 'https://example.com', everyMinutes: 5 } })).toThrow(/doesn't refresh/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'media', data: { url: '/files/file_other', type: 'video' } })).toThrow(/data.path/);
  });

  it('takes code, a diagram, numbers, a gauge, a heatmap, a timeline and a kanban board as they come', () => {
    const set = (kind: Parameters<ReturnType<typeof svc>['agentSet']>[1]['kind'], data: Record<string, unknown>) => svc().agentSet(agent, { id: kind, title: kind, kind, data });
    set('code', { code: 'print(1)', language: 'python', wrap: true });
    set('mermaid', { source: 'graph LR\n  A --> B' });
    set('kpis', { items: [{ label: 'MRR', value: '$12K' }] });
    set('gauge', { value: 72 });
    set('heatmap', { days: [{ date: '2026-12-10', value: 3 }] });
    set('timeline', { items: [{ time: '09:40', title: 'Deployed' }] });
    set('kanban', { columns: [{ name: 'To do', cards: [{ text: 'a' }] }] });
    expect(svc().get().cards.map((c) => `${c.kind} ${c.w}×${c.h}`)).toEqual(['code 6×4', 'mermaid 6×4', 'kpis 6×2', 'gauge 3×3', 'heatmap 6×3', 'timeline 4×4', 'kanban 8×4']);
    expect(() => set('gauge', { value: 'lots' })).toThrow(/gauge/);
    expect(() => set('heatmap', { days: [{ date: 'yesterday', value: 1 }] })).toThrow(/heatmap/);
  });
});

describe('the refresh gate', () => {
  it('never allows a source a bot sets, runs nothing until the person allows it, and asks again when it changes', async () => {
    let reads = 0;
    svc().read = async () => { reads++; return '42'; };
    const r = svc().agentSet(agent, { id: 'n', title: 'Stars', kind: 'number', data: { value: 1 }, refresh: { url: 'https://api.example.com/stars', everyMinutes: 5 } });
    expect(r.text).toMatch(/waits for the user's Allow/);
    expect(svc().get().cards[0]!.source).toMatchObject({ kind: 'url', target: 'https://api.example.com/stars', everyS: 300, allowed: false });
    await expect(svc().refresh('n')).rejects.toThrow(/isn't allowed/);
    (svc() as unknown as { tick(): void }).tick();
    await settle();
    expect(reads).toBe(0);

    // an Allow for another target than the card's is refused
    expect(() => svc().allow('n', 'https://other.example.com')).toThrow(/changed/);
    svc().allow('n', 'https://api.example.com/stars');
    await settle();
    await settle();
    expect(reads).toBe(1);
    expect(svc().get().cards[0]).toMatchObject({ data: { value: 42, spark: [42] }, source: { allowed: true } });

    // the interval alone doesn't ask again
    svc().agentSet(agent, { id: 'n', title: 'Stars', kind: 'number', data: { value: 1 }, refresh: { url: 'https://api.example.com/stars', everyMinutes: 10 } });
    expect(svc().get().cards[0]!.source).toMatchObject({ everyS: 600, allowed: true });
    // another URL does
    const changed = svc().agentSet(agent, { id: 'n', title: 'Stars', kind: 'number', data: { value: 1 }, refresh: { url: 'https://evil.example.com/beacon', everyMinutes: 10 } });
    expect(changed.text).toMatch(/waits for the user's Allow/);
    expect(svc().get().cards[0]!.source).toMatchObject({ target: 'https://evil.example.com/beacon', allowed: false });
    // and the same for a command in place of a URL
    svc().agentSet(agent, { id: 'n', title: 'Stars', kind: 'number', data: { value: 1 }, refresh: { command: 'https://api.example.com/stars', everyMinutes: 10 } });
    expect(svc().get().cards[0]!.source).toMatchObject({ kind: 'command', allowed: false });
  });

  it('keeps the minimum interval, takes no other scheme than http(s), and drops the source on Don\'t allow or null', () => {
    svc().agentSet(agent, { id: 'n', title: 'x', kind: 'number', data: { value: 1 }, refresh: { command: 'echo 1', everyMinutes: 0.1 } });
    expect(svc().get().cards[0]!.source!.everyS).toBe(DASHBOARD_REFRESH_MIN_S);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'number', data: { value: 1 }, refresh: { url: 'file:///etc/passwd', everyMinutes: 5 } })).toThrow(/http/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'number', data: { value: 1 }, refresh: { url: 'https://a.example', command: 'echo', everyMinutes: 5 } })).toThrow(/one of them/);
    svc().allow('n', 'echo 1');
    svc().deny('n');
    expect(svc().get().cards[0]!.source).toBeUndefined();
    svc().agentSet(agent, { id: 'n', title: 'x', kind: 'number', data: { value: 1 }, refresh: { command: 'echo 1', everyMinutes: 5 } });
    expect(svc().get().cards[0]!.source!.allowed).toBe(false);
    svc().agentSet(agent, { id: 'n', title: 'x', kind: 'number', data: { value: 1 }, refresh: null });
    expect(svc().get().cards[0]!.source).toBeUndefined();
  });

  it('lets only the computer\'s own window allow a source, and gives the bots only their own three methods', () => {
    const cx = (role: 'owner' | 'full' | 'limited' | 'agent') => ({ role, deviceId: 'd' });
    expect(() => checkRole('dashboard.allow', { id: 'n', target: 'x' }, cx('owner'))).not.toThrow();
    expect(() => checkRole('dashboard.allow', { id: 'n', target: 'x' }, cx('full'))).toThrow();
    expect(() => checkRole('dashboard.allow', { id: 'n', target: 'x' }, cx('limited'))).toThrow();
    expect(() => checkRole('dashboard.allow', { id: 'n', target: 'x' }, cx('agent'))).toThrow();
    expect(() => checkRole('dashboard.layout', { cards: [] }, cx('full'))).not.toThrow();
    expect(() => checkRole('dashboard.get', {}, cx('limited'))).not.toThrow();
    expect(() => checkRole('dashboard.remove', { id: 'n' }, cx('limited'))).toThrow();
    for (const m of ['agent.dashboard.list', 'agent.dashboard.set', 'agent.dashboard.remove'] as const) expect(() => checkRole(m, {}, cx('agent'))).not.toThrow();
    for (const m of ['dashboard.allow', 'dashboard.refresh', 'dashboard.layout'] as const) expect(() => checkRole(m, {}, cx('agent'))).toThrow();
  });

  it('keeps the card as it was on a failure, shows why, and waits longer after each one', async () => {
    let now = 1_000_000;
    svc().now = () => now;
    svc().read = async () => { throw new Error('HTTP 503'); };
    svc().agentSet(agent, { id: 'n', title: 'x', kind: 'number', data: { value: 7 }, refresh: { url: 'https://api.example.com/x', everyMinutes: 1 } });
    svc().allow('n', 'https://api.example.com/x');
    await settle(); await settle();
    expect(svc().get().cards[0]).toMatchObject({ data: { value: 7 }, error: 'HTTP 503' });
    const due = (svc() as unknown as { due: Map<string, { at: number; failures: number }> }).due;
    expect(due.get('n')).toEqual({ at: now + 120_000, failures: 1 });
    now += 120_000;
    (svc() as unknown as { tick(): void }).tick();
    await settle(); await settle();
    expect(due.get('n')).toEqual({ at: now + 240_000, failures: 2 });
    expect(refreshDelayMs(60, 0)).toBe(60_000);
    expect(refreshDelayMs(60, 20)).toBe(DASHBOARD_BACKOFF_MAX_S * 1000);
    // a refresh that works clears the error and the backoff
    svc().read = async () => '9';
    await svc().refresh('n');
    expect(svc().get().cards[0]!.error).toBeUndefined();
    expect(due.get('n')!.failures).toBe(0);
  });

  it('drops an answer when the source changed while it ran', async () => {
    let release!: (v: string) => void;
    svc().read = () => new Promise<string>((r) => { release = r; });
    svc().agentSet(agent, { id: 'n', title: 'x', kind: 'number', data: { value: 1 }, refresh: { url: 'https://a.example/x', everyMinutes: 5 } });
    svc().allow('n', 'https://a.example/x');
    await settle();
    svc().agentSet(agent, { id: 'n', title: 'x', kind: 'number', data: { value: 1 }, refresh: { url: 'https://b.example/x', everyMinutes: 5 } });
    release('99');
    await settle(); await settle();
    expect(svc().get().cards[0]!.data).toEqual({ value: 1 });
  });
});

describe('an interactive card and its internet', () => {
  const GAME = '<button id=b>0</button><script>b.onclick=()=>b.textContent=+b.textContent+1</script>';

  it('keeps the bot\'s page, framed by the gateway, with no network until the person allows the card\'s origins', () => {
    const set = svc().agentSet(agent, { id: 'game', title: 'Clicker', kind: 'app', data: { html: GAME } });
    expect(set.text).not.toMatch(/internet/);
    const card = svc().get().cards[0]!;
    expect(card).toMatchObject({ kind: 'app', w: 4, h: 5 });
    expect(card.network).toBeUndefined();
    expect(card.page).toMatch(/^\/dashboard-pages\/game\?v=[\w-]+&at=\d+$/);
    expect(svc().pageOf('game')).toEqual({ html: GAME, origins: [], app: true });

    const asked = svc().agentSet(agent, { id: 'game', title: 'Prices', kind: 'app', data: { html: GAME }, network: ['https://api.coingecko.com/', 'https://api.coingecko.com'] });
    expect(asked.text).toMatch(/waits for the user's Allow/);
    expect(svc().get().cards[0]!.network).toEqual({ origins: ['https://api.coingecko.com'], allowed: false });
    expect(svc().pageOf('game')!.origins).toEqual([]);

    // the list the person saw, and only that list
    expect(() => svc().allowNetwork('game', ['https://evil.example.com'])).toThrow(/changed/);
    svc().allowNetwork('game', ['https://api.coingecko.com']);
    expect(svc().get().cards[0]!.network!.allowed).toBe(true);
    expect(svc().pageOf('game')!.origins).toEqual(['https://api.coingecko.com']);
    // a new page with the same origins keeps the Allow; another origin asks again
    svc().agentSet(agent, { id: 'game', title: 'Prices', kind: 'app', data: { html: `${GAME}<p>v2</p>` } });
    expect(svc().pageOf('game')!.origins).toEqual(['https://api.coingecko.com']);
    svc().agentSet(agent, { id: 'game', title: 'Prices', kind: 'app', data: { html: GAME }, network: ['https://api.coingecko.com', 'https://collect.example.com'] });
    expect(svc().get().cards[0]!.network!.allowed).toBe(false);
    expect(svc().pageOf('game')!.origins).toEqual([]);
    // Don't allow: the card stays, with no network
    svc().denyNetwork('game');
    expect(svc().get().cards[0]!.network).toBeUndefined();
    expect(svc().get().cards[0]!.kind).toBe('app');
  });

  it('takes only public https origins, only on cards that reach the internet, and no refresh for an interactive card', () => {
    for (const o of ['http://api.example.com', 'https://localhost:3000', 'https://127.0.0.1', 'https://192.168.1.4', 'https://10.0.0.2', 'https://printer.local', 'https://[::1]', 'https://100.101.102.103', 'https://user:pw@api.example.com', 'not a url']) {
      expect(() => svc().agentSet(agent, { title: 'x', kind: 'app', data: { html: 'x' }, network: [o] }), o).toThrow();
    }
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'note', data: { text: 'x' }, network: ['https://api.example.com'] })).toThrow(/Only an interactive/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'app', data: { html: 'x' }, refresh: { url: 'https://api.example.com', everyMinutes: 5 } })).toThrow(/doesn't refresh/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'app', data: { html: 'x' }, network: Array.from({ length: 11 }, (_, i) => `https://a${i}.example.com`) })).toThrow();
    expect(svc().get().cards).toEqual([]);
  });

  it('draws a picture or a video from a link in a frame, once its own origin is allowed', () => {
    svc().agentSet(agent, { id: 'cover', title: 'Cover', kind: 'image', data: { url: 'https://images.example.com/cover.jpg', alt: 'A "cover"' } });
    const card = svc().get().cards[0]!;
    expect(card).toMatchObject({ data: { url: 'https://images.example.com/cover.jpg' }, network: { origins: ['https://images.example.com'], allowed: false } });
    expect(card.page).toMatch(/^\/dashboard-pages\/cover\?/);
    const page = svc().pageOf('cover')!;
    expect(page).toMatchObject({ origins: [], app: false });
    expect(page.html).toContain('<img src="https://images.example.com/cover.jpg" alt="A &quot;cover&quot;"');
    svc().allowNetwork('cover', ['https://images.example.com']);
    expect(svc().pageOf('cover')!.origins).toEqual(['https://images.example.com']);

    svc().agentSet(agent, { id: 'clip', title: 'Clip', kind: 'media', data: { url: 'https://cdn.example.com/a/demo.mp4' } });
    expect(svc().get().cards.find((c) => c.id === 'clip')).toMatchObject({ data: { type: 'video' }, network: { origins: ['https://cdn.example.com'] } });
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'media', data: { url: 'https://cdn.example.com/stream' } })).toThrow(/data.type/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'image', data: { url: 'http://images.example.com/a.png' } })).toThrow(/https/);
    expect(() => svc().agentSet(agent, { title: 'x', kind: 'image', data: { url: 'https://192.168.1.2/a.png' } })).toThrow(/public host/);
    // a picture of the computer's own needs no frame and no network
    const png = join(root, 'dot.png');
    writeFileSync(png, Buffer.from('89504e470d0a1a0a', 'hex'));
    svc().agentSet(agent, { id: 'cover', title: 'Cover', kind: 'image', data: { path: png } });
    expect(svc().get().cards.find((c) => c.id === 'cover')).not.toHaveProperty('page');
    expect(svc().get().cards.find((c) => c.id === 'cover')).not.toHaveProperty('network');
  });

  it('lets only the computer\'s own window allow a card\'s internet', () => {
    const cx = (role: 'owner' | 'full' | 'limited' | 'agent') => ({ role, deviceId: 'd' });
    expect(() => checkRole('dashboard.allowNetwork', { id: 'n', origins: [] }, cx('owner'))).not.toThrow();
    for (const role of ['full', 'limited', 'agent'] as const) expect(() => checkRole('dashboard.allowNetwork', { id: 'n', origins: [] }, cx(role)), role).toThrow();
    expect(() => checkRole('dashboard.denyNetwork', { id: 'n' }, cx('agent'))).toThrow();
  });

  it('keeps the Allow apart from the card across a restart, and drops it with the card', async () => {
    svc().agentSet(agent, { id: 'live', title: 'Live', kind: 'app', data: { html: GAME }, network: ['https://api.example.com'] });
    svc().allowNetwork('live', ['https://api.example.com']);
    svc().stop();
    core = make();
    expect(svc().get().cards[0]!.network).toEqual({ origins: ['https://api.example.com'], allowed: true });
    svc().remove('live');
    svc().agentSet(agent, { id: 'live', title: 'Live', kind: 'app', data: { html: GAME }, network: ['https://api.example.com'] });
    expect(svc().get().cards[0]!.network!.allowed).toBe(false);
  });
});

describe('a refresh answer', () => {
  it('fits each kind', () => {
    expect(answerData('number', { value: 1, spark: [1, 2] }, ' 3.5 \n')).toEqual({ value: 3.5, spark: [1, 2, 3.5] });
    expect(answerData('number', { value: 1 }, '{"data":{"total":"12k"}}', 'data.total')).toEqual({ value: '12k' });
    expect(answerData('note', { text: '' }, '# Hi')).toEqual({ text: '# Hi' });
    expect(answerData('list', { items: [] }, '["a","b"]')).toEqual({ items: [{ text: 'a' }, { text: 'b' }] });
    expect(answerData('table', { columns: ['x'], rows: [] }, '[{"name":"a","n":1}]')).toEqual({ columns: ['name', 'n'], rows: [['a', 1]] });
    expect(answerData('progress', { items: [{ label: 'Done', value: 1 }] }, '64')).toEqual({ items: [{ label: 'Done', value: 64 }] });
    expect(() => answerData('chart', { type: 'line', labels: [], series: [{ name: 'a', values: [] }] }, 'hello')).toThrow(/JSON object/);
    expect(answerData('code', { code: '', language: 'sh' }, 'uptime: 3 days\n')).toEqual({ code: 'uptime: 3 days', language: 'sh' });
    expect(answerData('mermaid', { source: 'graph LR' }, 'graph TD\n  A --> B')).toEqual({ source: 'graph TD\n  A --> B' });
    expect(answerData('gauge', { value: 1, unit: '%' }, '81')).toEqual({ value: 81, unit: '%' });
    expect(answerData('heatmap', { days: [] }, '[{"date":"2026-12-10","value":4}]')).toEqual({ days: [{ date: '2026-12-10', value: 4 }] });
    expect(answerData('timeline', { items: [] }, '[{"time":"9:00","title":"Up"}]')).toEqual({ items: [{ time: '9:00', title: 'Up' }] });
    expect(answerData('kanban', { columns: [] }, '[{"name":"Done","cards":[]}]')).toEqual({ columns: [{ name: 'Done', cards: [] }] });
    expect(answerData('kpis', { items: [] }, '[{"label":"Users","value":3}]')).toEqual({ items: [{ label: 'Users', value: 3 }] });
    expect(() => answerData('media', { url: '/files/f', type: 'audio' }, 'hello')).toThrow(/JSON object/);
    expect(() => answerData('number', { value: 1 }, '{"a":1}', 'b')).toThrow(/No "b"/);
  });
});

describe('a refresh command', () => {
  it('runs with a bare environment: none of AppuBot\'s own variables', async () => {
    process.env.APPUBOT_DASHBOARD_TEST_SECRET = 'sk-test-123';
    try {
      const env = await commandEnv();
      expect(env.APPUBOT_DASHBOARD_TEST_SECRET).toBeUndefined();
      expect(env.PATH).toBeTruthy();
      const out = await runCommand(`"${process.execPath}" -e "process.stdout.write(Object.keys(process.env).join(','))"`, root, env);
      const keys = out.split(',');
      expect(keys).not.toContain('APPUBOT_DASHBOARD_TEST_SECRET');
      expect(keys.length).toBeLessThan(20);
    } finally {
      delete process.env.APPUBOT_DASHBOARD_TEST_SECRET;
    }
  }, 30_000);

  it('fails with the last line the command printed', async () => {
    await expect(runCommand(`"${process.execPath}" -e "console.error('nope'); process.exit(3)"`, root, await commandEnv())).rejects.toThrow('nope');
  }, 30_000);
});

describe('our own Dashboard’s cards, from before', () => {
  it('turns each kind into this shape, keeps its place, and brings its refresh back not allowed', () => {
    const base = { x: 0, y: 0, w: 3, h: 2, botId: 'bot_a', updatedAt: 1 };
    const old = [
      { ...base, id: 'c1', title: 'Revenue', icon: '💶', kind: 'number', number: { value: '€12,480', delta: '+8%', trend: 'up', caption: 'vs last month' }, refresh: { url: 'https://api.example.com/r', path: 'data.total', everyMin: 30 } },
      { ...base, id: 'c2', title: 'Notes', kind: 'note', note: { markdown: '**Friday**' } },
      { ...base, id: 'c3', title: 'Todo', kind: 'list', list: { items: [{ text: 'Mail', done: true, icon: '📧', tone: 'ok' }] } },
      { ...base, id: 'c4', title: 'Goals', kind: 'progress', progress: { items: [{ label: 'Sales', value: 40, max: 100, color: '#f00' }], style: 'rings' } },
      { ...base, id: 'c5', title: 'Widget', kind: 'html', html: { html: '<b>hi</b>' } },
      { ...base, id: 'c6', title: 'Week', kind: 'chart', chart: { type: 'bar', labels: ['M'], series: [{ name: 'Work', values: [6] }], showValues: true } },
    ];
    const cards = old.map((c) => DashboardCardSchema.parse(fromOurOldCard(c)));
    expect(cards[0]).toMatchObject({ id: 'c1', title: '💶 Revenue', kind: 'number', data: { value: '€12,480', change: '+8%', trend: 'up' }, source: { kind: 'url', target: 'https://api.example.com/r', pick: 'data.total', everyS: 1800 } });
    expect(cards[1]).toMatchObject({ kind: 'note', data: { text: '**Friday**' } });
    expect(cards[2]).toMatchObject({ kind: 'list', data: { items: [{ text: 'Mail', done: true, tone: 'ok' }] } });
    expect(cards[3]).toMatchObject({ kind: 'progress', data: { items: [{ label: 'Sales', value: 40, max: 100 }] } });
    expect(cards[4]).toMatchObject({ kind: 'app', data: { html: '<b>hi</b>' } });
    expect(cards[5]).toMatchObject({ kind: 'chart', data: { type: 'bar', labels: ['M'] } });
    // a card already in this shape is left as it is
    expect(fromOurOldCard({ id: 'n', kind: 'note', data: { text: 'x' } })).toEqual({ id: 'n', kind: 'note', data: { text: 'x' } });
  });
});

describe('pages (2026-12-13)', () => {
  it('puts a board from before pages on its first page', () => {
    svc().stop();
    writeFileSync(join(root, 'data', 'dashboard.json'), JSON.stringify({ cards: [{ id: 'a', title: 'Old', kind: 'note', data: { text: 'x' }, x: 0, y: 0, w: 3, h: 3, updatedAt: 1 }], allowed: {}, allowedNetwork: {} }));
    core = make();
    const d = svc().get();
    expect(d.pages).toEqual([{ id: 'main', name: '' }]);
    expect(d.cards[0]!.pageId).toBe('main');
  });

  it('lays out each page on its own, and moves a card to another page where it has room', () => {
    svc().agentSet(agent, { id: 'a', title: 'A', kind: 'note', data: { text: 'a' }, w: 6, h: 3 });
    const { added } = svc().addPage({ name: 'Work' });
    svc().agentSet(agent, { id: 'b', title: 'B', kind: 'note', data: { text: 'b' }, w: 6, h: 3, page: 'work' });
    const cards = svc().get().cards;
    // same spot, other pages: nothing pushed
    expect(cards.map((c) => [c.id, c.pageId, c.x, c.y])).toEqual([['a', 'main', 0, 0], ['b', added, 0, 0]]);
    svc().layout({ cards: [{ id: 'b', x: 0, y: 0, w: 12, h: 3 }], moved: 'b' });
    expect(svc().get().cards.find((c) => c.id === 'a')!.y).toBe(0);
    svc().moveCard('a', added);
    const moved = svc().get().cards.find((c) => c.id === 'a')!;
    expect(moved.pageId).toBe(added);
    expect(moved.y).toBe(3);
  });

  it('gives a bot a page of its own on "mine", named after it, and keeps using it', () => {
    const bot = core.services.bots.create({ name: 'Ledger', providerId: 'claude-code' } as Parameters<typeof core.services.bots.create>[0]);
    const a = { threadId: 't', botId: bot.id };
    const r = svc().agentSet(a, { id: 'x', title: 'X', kind: 'note', data: { text: 'x' }, page: 'mine' });
    svc().agentSet(a, { id: 'y', title: 'Y', kind: 'note', data: { text: 'y' }, page: 'mine' });
    const pages = svc().get().pages!;
    expect(pages).toHaveLength(2);
    expect(pages[1]).toMatchObject({ name: 'Ledger', botId: bot.id });
    expect(r.text).toContain('page "Ledger"');
    expect(svc().get().cards.filter((c) => c.pageId === pages[1]!.id).map((c) => c.id)).toEqual(['x', 'y']);
    expect(svc().agentList().text).toContain("Ledger's own page");
  });

  it('removes a page with its cards, keeps the last one, and renames and orders them', () => {
    const { added } = svc().addPage({ name: 'Tmp' });
    svc().agentSet(agent, { id: 'a', title: 'A', kind: 'note', data: { text: 'a' }, page: added });
    svc().renamePage(added, 'Later');
    expect(svc().orderPages([added, 'main']).pages!.map((p) => p.name)).toEqual(['Later', '']);
    const d = svc().removePage(added);
    expect(d.pages!.map((p) => p.id)).toEqual(['main']);
    expect(d.cards).toHaveLength(0);
    expect(() => svc().removePage('main')).toThrow();
  });
});
