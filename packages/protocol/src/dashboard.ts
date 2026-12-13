/**
 * The Dashboard: one board of cards per computer, on a grid of `DASHBOARD_COLUMNS` columns. Bots add, change and
 * remove cards through the bridge (`dashboard_set_card`, `dashboard_remove_card`); the person moves, resizes and removes
 * them. A card may refresh itself on a schedule, with no model asked: from a URL read or a command run. Such a source
 * runs only once the person allowed that exact URL or command on the card, from the computer's own window
 * (`dashboard.allow`); a bot setting or changing it never allows it, and a changed one waits for a new Allow.
 * An interactive card (`app`) runs the bot's own HTML in a sandboxed frame of the computer's gateway, with no network;
 * it, and a picture, video or sound from a link, reach the internet only at the origins the card names (`network`),
 * once the person allowed that exact list from the computer's own window (`dashboard.allowNetwork`), the same way.
 * Methods and events only: `wire.ts` wires them in.
 */
import { z } from 'zod';
import { Id, Timestamp } from './entities';

export const DASHBOARD_COLUMNS = 12;
/** a card's height in grid rows, at most */
export const DASHBOARD_ROWS_MAX = 10;
export const DASHBOARD_CARDS_MAX = 40;
/** a source's interval: never more often than a minute, at least once a day */
export const DASHBOARD_REFRESH_MIN_S = 60;
export const DASHBOARD_REFRESH_MAX_S = 24 * 60 * 60;
/** a failing source waits longer after each failure, up to this */
export const DASHBOARD_BACKOFF_MAX_S = 6 * 60 * 60;

export const DashboardCardKind = z.enum([
  'number', 'chart', 'note', 'table', 'list', 'progress', 'image',
  'code', 'mermaid', 'kpis', 'gauge', 'heatmap', 'timeline', 'kanban', 'media', 'app',
]);

/** the most origins a card may reach */
export const DASHBOARD_ORIGINS_MAX = 10;
/** an interactive card's page, at most */
export const DASHBOARD_APP_MAX = 200_000;
/** an https origin (`https://api.example.com`, a port allowed), nothing after it */
export const DashboardOrigin = z.string().max(200).regex(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/);
/** a picture, video or sound: one of the computer's files (`/files/…`) or an https link (shown once its origin is allowed) */
const MediaUrl = z.string().max(2000).regex(/^(\/files\/[\w-]+|https:\/\/[^\s"'<>\\]+)$/);
export type DashboardCardKind = z.infer<typeof DashboardCardKind>;

/** a state shown as a coloured dot or bar */
export const DashboardTone = z.enum(['ok', 'warn', 'bad', 'info']);
export type DashboardTone = z.infer<typeof DashboardTone>;

const Cell = z.union([z.string().max(200), z.number()]);

export const DashboardNumberSchema = z.object({
  value: z.union([z.number(), z.string().max(40)]),
  unit: z.string().max(16).optional(),
  /** a change beside it: "+12%", "-3" */
  change: z.string().max(24).optional(),
  trend: z.enum(['up', 'down', 'flat']).optional(),
  /** recent values, drawn as a small line under it */
  spark: z.array(z.number()).max(60).optional(),
});
export const DashboardChartSchema = z.object({
  type: z.enum(['line', 'bar', 'area', 'pie']),
  labels: z.array(z.string().max(40)).max(100),
  series: z.array(z.object({ name: z.string().max(40), values: z.array(z.number()).max(100) })).min(1).max(6),
  stacked: z.boolean().optional(),
});
export const DashboardNoteSchema = z.object({ text: z.string().max(8000) });
export const DashboardTableSchema = z.object({
  columns: z.array(z.string().max(60)).min(1).max(10),
  rows: z.array(z.array(Cell).max(10)).max(100),
});
export const DashboardListSchema = z.object({
  items: z.array(z.object({
    text: z.string().max(200),
    meta: z.string().max(40).optional(),
    done: z.boolean().optional(),
    tone: DashboardTone.optional(),
  })).max(40),
});
export const DashboardProgressSchema = z.object({
  items: z.array(z.object({
    label: z.string().max(60),
    value: z.number(),
    /** 100 if left out */
    max: z.number().positive().optional(),
    tone: DashboardTone.optional(),
  })).min(1).max(10),
});
/** `url`: a file the computer keeps (`/files/…`), or an https link drawn once the person allowed its origin (`network`) */
export const DashboardImageSchema = z.object({
  url: MediaUrl,
  alt: z.string().max(200).optional(),
  fit: z.enum(['cover', 'contain']).optional(),
});
/** code, highlighted in its language (any Shiki knows; plain text otherwise), with line numbers */
export const DashboardCodeSchema = z.object({
  code: z.string().max(20_000),
  language: z.string().max(30).optional(),
  /** shown in the header instead of the language */
  filename: z.string().max(80).optional(),
  /** long lines break instead of scrolling sideways */
  wrap: z.boolean().optional(),
});
/** a Mermaid diagram, drawn on the computer */
export const DashboardMermaidSchema = z.object({ source: z.string().min(1).max(8000) });
/** several numbers side by side */
export const DashboardKpisSchema = z.object({
  items: z.array(z.object({
    label: z.string().max(40),
    value: z.union([z.number(), z.string().max(40)]),
    unit: z.string().max(16).optional(),
    change: z.string().max(24).optional(),
    trend: z.enum(['up', 'down', 'flat']).optional(),
  })).min(1).max(12),
});
/** a value on a dial between min (0) and max (100) */
export const DashboardGaugeSchema = z.object({
  value: z.number(),
  min: z.number().optional(),
  max: z.number().optional(),
  unit: z.string().max(16).optional(),
  label: z.string().max(60).optional(),
  tone: DashboardTone.optional(),
});
/** a value a day on a calendar of weeks, darker for more */
export const DashboardHeatmapSchema = z.object({
  days: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), value: z.number() })).max(371),
  unit: z.string().max(16).optional(),
});
/** what happened (or will) in order, newest where the bot puts it */
export const DashboardTimelineSchema = z.object({
  items: z.array(z.object({
    time: z.string().max(40),
    title: z.string().max(120),
    detail: z.string().max(300).optional(),
    tone: DashboardTone.optional(),
  })).min(1).max(40),
});
/** a small board of columns of cards */
export const DashboardKanbanSchema = z.object({
  columns: z.array(z.object({
    name: z.string().max(40),
    tone: DashboardTone.optional(),
    cards: z.array(z.object({ text: z.string().max(200), meta: z.string().max(40).optional(), tone: DashboardTone.optional() })).max(30),
  })).min(1).max(6),
});
/** a video or a sound: like a picture, a file the computer keeps (`/files/…`) or an https link */
export const DashboardMediaSchema = z.object({
  url: MediaUrl,
  type: z.enum(['video', 'audio']),
  name: z.string().max(120).optional(),
});
/**
 * An interactive card: the bot's own page (HTML with its styles and scripts: a calculator, a timer, a small game), run
 * in a sandboxed frame with no access to the app and no network but the card's allowed origins.
 */
export const DashboardAppSchema = z.object({ html: z.string().min(1).max(DASHBOARD_APP_MAX) });

export const DASHBOARD_DATA = {
  number: DashboardNumberSchema,
  chart: DashboardChartSchema,
  note: DashboardNoteSchema,
  table: DashboardTableSchema,
  list: DashboardListSchema,
  progress: DashboardProgressSchema,
  image: DashboardImageSchema,
  code: DashboardCodeSchema,
  mermaid: DashboardMermaidSchema,
  kpis: DashboardKpisSchema,
  gauge: DashboardGaugeSchema,
  heatmap: DashboardHeatmapSchema,
  timeline: DashboardTimelineSchema,
  kanban: DashboardKanbanSchema,
  media: DashboardMediaSchema,
  app: DashboardAppSchema,
} as const satisfies Record<DashboardCardKind, z.ZodType>;

/** a new card's size by kind, in columns and rows */
export const DASHBOARD_SIZES: Record<DashboardCardKind, { w: number; h: number }> = {
  number: { w: 3, h: 2 },
  chart: { w: 6, h: 4 },
  note: { w: 4, h: 3 },
  table: { w: 6, h: 4 },
  list: { w: 4, h: 4 },
  progress: { w: 4, h: 3 },
  image: { w: 4, h: 4 },
  code: { w: 6, h: 4 },
  mermaid: { w: 6, h: 4 },
  kpis: { w: 6, h: 2 },
  gauge: { w: 3, h: 3 },
  heatmap: { w: 6, h: 3 },
  timeline: { w: 4, h: 4 },
  kanban: { w: 8, h: 4 },
  media: { w: 6, h: 4 },
  app: { w: 4, h: 5 },
};
/** a sound needs no more than its player */
export const DASHBOARD_AUDIO_SIZE = { w: 4, h: 2 } as const;
/** the smallest a card may be made */
export const DASHBOARD_MIN_SIZE = { w: 2, h: 2 } as const;

/** what refreshes a card: a URL read (GET) or a command run, every `everyS` seconds */
export const DashboardSourceSchema = z.object({
  kind: z.enum(['url', 'command']),
  /** the URL, or the command line as the person allows it */
  target: z.string().min(1).max(2000),
  everyS: z.number().int().min(DASHBOARD_REFRESH_MIN_S).max(DASHBOARD_REFRESH_MAX_S),
  /** a dot path into a JSON answer ("data.total", "items.0"), the part that becomes the card's data */
  pick: z.string().max(200).optional(),
});
export type DashboardSource = z.infer<typeof DashboardSourceSchema>;

/** A card's origins as the person allowed them: any other list asks again (the order doesn't count). */
export const dashboardNetworkKey = (origins: readonly string[]): string => [...new Set(origins)].sort().join('\n');

/** A source's identity as the person allowed it: another kind or target asks again; the interval and pick don't. */
export const dashboardSourceKey = (s: Pick<DashboardSource, 'kind' | 'target'>): string => `${s.kind}\n${s.target}`;

const CardBase = {
  id: Id,
  title: z.string().max(80),
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  w: z.number().int().min(1).max(DASHBOARD_COLUMNS),
  h: z.number().int().min(1).max(DASHBOARD_ROWS_MAX),
  /** the bot that made it */
  botId: Id.optional(),
  source: DashboardSourceSchema.extend({ allowed: z.boolean() }).optional(),
  updatedAt: Timestamp,
  refreshedAt: Timestamp.optional(),
  /** the last refresh's failure, until one works */
  error: z.string().max(300).optional(),
  /** the origins the card reaches on the internet, and whether the person allowed them */
  network: z.object({ origins: z.array(DashboardOrigin).min(1).max(DASHBOARD_ORIGINS_MAX), allowed: z.boolean() }).optional(),
  /** where the window frames an interactive card, or a picture or a video from a link (the gateway's path, with its viewing key) */
  page: z.string().max(300).optional(),
  /** the Dashboard page it is on (`DashboardPage`); absent: the first page (every card from before pages, 2026-12-13) */
  pageId: Id.optional(),
};
export const DashboardCardSchema = z.discriminatedUnion('kind', [
  z.object({ ...CardBase, kind: z.literal('number'), data: DashboardNumberSchema }),
  z.object({ ...CardBase, kind: z.literal('chart'), data: DashboardChartSchema }),
  z.object({ ...CardBase, kind: z.literal('note'), data: DashboardNoteSchema }),
  z.object({ ...CardBase, kind: z.literal('table'), data: DashboardTableSchema }),
  z.object({ ...CardBase, kind: z.literal('list'), data: DashboardListSchema }),
  z.object({ ...CardBase, kind: z.literal('progress'), data: DashboardProgressSchema }),
  z.object({ ...CardBase, kind: z.literal('image'), data: DashboardImageSchema }),
  z.object({ ...CardBase, kind: z.literal('code'), data: DashboardCodeSchema }),
  z.object({ ...CardBase, kind: z.literal('mermaid'), data: DashboardMermaidSchema }),
  z.object({ ...CardBase, kind: z.literal('kpis'), data: DashboardKpisSchema }),
  z.object({ ...CardBase, kind: z.literal('gauge'), data: DashboardGaugeSchema }),
  z.object({ ...CardBase, kind: z.literal('heatmap'), data: DashboardHeatmapSchema }),
  z.object({ ...CardBase, kind: z.literal('timeline'), data: DashboardTimelineSchema }),
  z.object({ ...CardBase, kind: z.literal('kanban'), data: DashboardKanbanSchema }),
  z.object({ ...CardBase, kind: z.literal('media'), data: DashboardMediaSchema }),
  z.object({ ...CardBase, kind: z.literal('app'), data: DashboardAppSchema }),
]);
export type DashboardCard = z.infer<typeof DashboardCardSchema>;

/**
 * A page of the Dashboard (2026-12-13): the person's own, or a bot's space (`botId`). Cards belong to one page; the
 * first page has every card from before pages. An empty name is the first page's default ("Dashboard").
 */
export const DashboardPageSchema = z.object({ id: Id, name: z.string().max(40), botId: Id.optional() });
export type DashboardPage = z.infer<typeof DashboardPageSchema>;
export const DASHBOARD_PAGES_MAX = 24;

/** `pages` in order, the first one first; absent from a computer from before pages (one page then) */
export const DashboardSchema = z.object({ cards: z.array(DashboardCardSchema), pages: z.array(DashboardPageSchema).optional() });
export type Dashboard = z.infer<typeof DashboardSchema>;

/* ---------- the grid ---------- */

export interface GridBox { id: string; x: number; y: number; w: number; h: number }

export const boxesOverlap = (a: Omit<GridBox, 'id'>, b: Omit<GridBox, 'id'>): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A box inside the grid: at least the smallest size, no wider than the grid, not past its right edge. */
export function clampBox<B extends GridBox>(b: B): B {
  const w = Math.min(DASHBOARD_COLUMNS, Math.max(DASHBOARD_MIN_SIZE.w, Math.round(b.w)));
  const h = Math.min(DASHBOARD_ROWS_MAX, Math.max(DASHBOARD_MIN_SIZE.h, Math.round(b.h)));
  return { ...b, w, h, x: Math.min(DASHBOARD_COLUMNS - w, Math.max(0, Math.round(b.x))), y: Math.max(0, Math.round(b.y)) };
}

/** The first place from the top, left to right, where a w × h box fits among `boxes`. */
export function freeSpot(boxes: readonly Omit<GridBox, 'id'>[], w: number, h: number): { x: number; y: number } {
  const width = Math.min(w, DASHBOARD_COLUMNS);
  for (let y = 0; ; y++) {
    for (let x = 0; x + width <= DASHBOARD_COLUMNS; x++) {
      if (!boxes.some((b) => boxesOverlap(b, { x, y, w: width, h }))) return { x, y };
    }
  }
}

/** Every box as high up as it goes without overlapping the ones above it, in reading order. */
export function compactBoxes<B extends GridBox>(boxes: readonly B[]): B[] {
  const out: B[] = [];
  for (const b of [...boxes].sort((p, q) => p.y - q.y || p.x - q.x)) {
    const c = { ...b };
    while (c.y > 0 && !out.some((o) => boxesOverlap(o, { ...c, y: c.y - 1 }))) c.y--;
    out.push(c);
  }
  return out;
}

/**
 * The board after a box was moved or resized: `first` keeps the place it was given (within the grid), and every other
 * box, in reading order, goes down past what it overlaps and then up as far as it can go. The result keeps the order given.
 */
export function settleBoxes<B extends GridBox>(boxes: readonly B[], first?: string): B[] {
  const clamped = boxes.map(clampBox);
  const fixed = clamped.find((b) => b.id === first);
  const out: B[] = fixed ? [fixed] : [];
  for (const b of clamped.filter((x) => x !== fixed).sort((p, q) => p.y - q.y || p.x - q.x)) {
    const c = { ...b };
    while (out.some((o) => boxesOverlap(o, c))) c.y++;
    while (c.y > 0 && !out.some((o) => boxesOverlap(o, { ...c, y: c.y - 1 }))) c.y--;
    out.push(c);
  }
  const at = new Map(out.map((b) => [b.id, b]));
  return boxes.map((b) => at.get(b.id)!);
}

/* ---------- the wire ---------- */

const Layout = z.object({ id: Id, x: z.number().int(), y: z.number().int(), w: z.number().int(), h: z.number().int() });

/** what a bot sends to add or change a card (`dashboard_set_card`); main checks `data` against the kind's shape */
export const DashboardSetParamsSchema = z.object({
  id: z.string().max(60).optional(),
  title: z.string().max(80),
  kind: DashboardCardKind,
  data: z.record(z.string(), z.unknown()),
  w: z.number().int().min(DASHBOARD_MIN_SIZE.w).max(DASHBOARD_COLUMNS).optional(),
  h: z.number().int().min(DASHBOARD_MIN_SIZE.h).max(DASHBOARD_ROWS_MAX).optional(),
  /**
   * the page it goes on: a page's id or name, or "mine" for the bot's own page (made with the bot's name when it has
   * none); a name no page has makes that page. Left out: a new card on the first page, a card being changed where it is
   */
  page: z.string().max(60).optional(),
  /** null takes the source away; left out keeps the one the card has */
  refresh: z.object({
    url: z.string().max(2000).optional(),
    command: z.string().max(2000).optional(),
    everyMinutes: z.number().positive(),
    pick: z.string().max(200).optional(),
  }).nullable().optional(),
  /** the https origins the card reaches (an interactive card's requests, a picture's or a video's link): null takes them away, left out keeps the card's */
  network: z.array(z.string().max(200)).max(DASHBOARD_ORIGINS_MAX).nullable().optional(),
});
export type DashboardSetParams = z.infer<typeof DashboardSetParamsSchema>;

export const DashboardMethods = {
  'dashboard.get': { params: z.object({}).default({}), result: DashboardSchema },
  /** the person moved or resized `moved`: every card's place as the window has it */
  'dashboard.layout': { params: z.object({ cards: z.array(Layout).max(DASHBOARD_CARDS_MAX), moved: Id.optional() }), result: DashboardSchema },
  'dashboard.remove': { params: z.object({ id: Id }), result: DashboardSchema },
  /** a new page at the end: the person's, or a bot's space (`botId`, named after it when `name` is empty) */
  'dashboard.addPage': { params: z.object({ name: z.string().max(40), botId: Id.optional() }), result: DashboardSchema.extend({ added: Id }) },
  'dashboard.renamePage': { params: z.object({ id: Id, name: z.string().max(40) }), result: DashboardSchema },
  /** a page goes with its cards; the last page stays */
  'dashboard.removePage': { params: z.object({ id: Id }), result: DashboardSchema },
  /** the pages in this order (every page's id) */
  'dashboard.orderPages': { params: z.object({ ids: z.array(Id).max(DASHBOARD_PAGES_MAX) }), result: DashboardSchema },
  /** a card to another page (placed where that page has room) */
  'dashboard.moveCard': { params: z.object({ id: Id, pageId: Id }), result: DashboardSchema },
  /** refresh a card from its allowed source now */
  'dashboard.refresh': { params: z.object({ id: Id }), result: DashboardSchema },
  /** the person's Allow for the source the card shows: `target` is the URL or command they saw, which must still be the card's */
  'dashboard.allow': { params: z.object({ id: Id, target: z.string() }), result: DashboardSchema },
  /** the person's Don't allow: the card keeps its data and loses its source */
  'dashboard.deny': { params: z.object({ id: Id }), result: DashboardSchema },
  /** the person's Allow for the origins the card shows: `origins` is the list they saw, which must still be the card's */
  'dashboard.allowNetwork': { params: z.object({ id: Id, origins: z.array(z.string()).max(DASHBOARD_ORIGINS_MAX) }), result: DashboardSchema },
  /** the person's Don't allow: the card stays, with no network */
  'dashboard.denyNetwork': { params: z.object({ id: Id }), result: DashboardSchema },
  /** a framed card's page as its computer serves it (its document, the origins it may reach): another computer's window frames it through its own gateway */
  'dashboard.page': { params: z.object({ id: Id }), result: z.object({ html: z.string(), origins: z.array(z.string()), app: z.boolean() }) },
  /** this window keeps another computer's card page for a moment and frames it from this computer's gateway (owner only) */
  'dashboard.hostPage': {
    params: z.object({ computer: z.string().regex(/^[A-Za-z0-9_:-]{1,120}$/), id: Id, html: z.string().max(DASHBOARD_APP_MAX + 20_000), origins: z.array(z.string()).max(DASHBOARD_ORIGINS_MAX), app: z.boolean() }),
    result: z.object({ path: z.string() }),
  },
  'agent.dashboard.list': { params: z.object({}).default({}), result: z.object({ text: z.string() }) },
  'agent.dashboard.set': { params: DashboardSetParamsSchema, result: z.object({ id: Id, text: z.string() }) },
  'agent.dashboard.remove': { params: z.object({ id: Id }), result: z.object({ text: z.string() }) },
} as const;

export const DashboardEvents = {
  /** the board changed: every card */
  'dashboard.updated': DashboardSchema,
} as const;
