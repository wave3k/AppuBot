// The Dashboard's richer cards (protocol dashboard.ts): code in the chat's frame, a Mermaid diagram, a row of numbers, a
// gauge, a calendar heatmap, a timeline, a small kanban board, and a video or a sound the computer keeps. Each fills its
// card's body; colours are the board's (dashboard.css), so they follow light and dark.
import type { DashboardCard, DashboardTone } from '@appubot/protocol';
import { ArrowDown, ArrowUp } from '../../components/ui/icons';
import { Icon, Tooltip, cn } from '../../components/ui';
import { CodeView } from '../chat/Markdown';
import { MermaidSvg, useMermaid } from '../chat/MermaidDiagram';
import { fileUrl } from '../../lib/gateway';
import { useSize } from './charts';
import { formatNumber } from './dashboardLayout';

type Data<K extends DashboardCard['kind']> = Extract<DashboardCard, { kind: K }>['data'];

export const TONE: Record<DashboardTone, string> = { ok: 'var(--dash-3)', warn: 'var(--dash-4)', bad: 'var(--ab-danger)', info: 'var(--dash-2)' };
const QUIET = 'color-mix(in srgb, var(--ab-fg) 22%, transparent)';

/** code under the card's title: the frame runs to the card's edges, its corners the card's own */
export function CodeBody({ data }: { data: Data<'code'> }) {
  return (
    <div className="dash-bleed">
      <CodeView code={data.code} fence={data.language} label={data.filename} wrapped={data.wrap} className="h-full rounded-none rounded-b-[20px] border-x-0 border-b-0" />
    </div>
  );
}

/** the diagram, fitted to the card; one that can't be drawn shows its source and why */
export function MermaidBody({ data }: { data: Data<'mermaid'> }) {
  const drawn = useMermaid(data.source, true);
  if (drawn && !drawn.ok) {
    return (
      <div className="dash-bleed">
        <CodeView code={data.source} fence="mermaid" className="h-full rounded-none rounded-b-[20px] border-x-0 border-b-0" />
      </div>
    );
  }
  return <div className="dash-mermaid dash-scroll grid h-full place-items-center overflow-auto">{drawn?.ok ? <MermaidSvg svg={drawn.svg} /> : null}</div>;
}

export function KpisBody({ data }: { data: Data<'kpis'> }) {
  return (
    <div className="dash-scroll grid h-full content-start gap-x-4 gap-y-3 overflow-y-auto [grid-template-columns:repeat(auto-fill,minmax(112px,1fr))]">
      {data.items.map((it, i) => {
        const value = typeof it.value === 'number' ? formatNumber(it.value, true) : it.value;
        const tone = it.trend === 'up' ? 'text-success' : it.trend === 'down' ? 'text-danger' : 'text-muted';
        return (
          <div key={i} className="flex min-w-0 flex-col gap-0.5">
            <span dir="auto" className="truncate text-note text-muted">{it.label}</span>
            <div className="flex min-w-0 items-baseline gap-1">
              <span dir="auto" className="truncate font-display text-[22px] leading-[1.1] font-semibold tracking-[-0.03em] tabular-nums text-fg">{value}</span>
              {it.unit ? <span dir="auto" className="shrink-0 text-note text-muted">{it.unit}</span> : null}
            </div>
            {it.change ? (
              <span className={cn('inline-flex items-center gap-0.5 text-note font-medium tabular-nums', tone)}>
                {it.trend === 'up' ? <Icon icon={ArrowUp} size={11} /> : it.trend === 'down' ? <Icon icon={ArrowDown} size={11} /> : null}
                {it.change}
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** a 240° dial: the track, the share filled in the card's tone, the value in its middle */
export function GaugeBody({ data }: { data: Data<'gauge'> }) {
  const min = data.min ?? 0;
  const max = data.max ?? 100;
  const share = max > min ? Math.max(0, Math.min(1, (data.value - min) / (max - min))) : 0;
  const r = 40;
  const sweep = 240;
  const start = 90 + (360 - sweep) / 2;
  const point = (deg: number) => [50 + r * Math.cos((deg * Math.PI) / 180), 50 + r * Math.sin((deg * Math.PI) / 180)] as const;
  const arc = (to: number) => {
    const [x0, y0] = point(start);
    const [x1, y1] = point(start + to);
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${to > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const tip = `${formatNumber(data.value)}${data.unit ? ` ${data.unit}` : ''} (${formatNumber(min)}–${formatNumber(max)})`;
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center">
      <div className="relative aspect-[1/0.86] h-full max-h-full max-w-full min-h-0">
        <svg viewBox="0 0 100 86" className="block h-full w-full overflow-visible" role="img" aria-label={tip}>
          <path d={arc(sweep)} fill="none" stroke="var(--dash-grid)" strokeWidth={9} strokeLinecap="round" />
          {share > 0 ? <path d={arc(Math.max(0.5, sweep * share))} fill="none" stroke={data.tone ? TONE[data.tone] : 'var(--dash-1)'} strokeWidth={9} strokeLinecap="round" className="transition-[d] duration-500" /> : null}
        </svg>
        <div className="absolute inset-x-0 top-[34%] flex flex-col items-center">
          <div className="flex items-baseline gap-0.5">
            <span className="font-display text-[24px] leading-none font-semibold tracking-[-0.03em] tabular-nums text-fg">{formatNumber(data.value, true)}</span>
            {data.unit ? <span className="text-note text-muted">{data.unit}</span> : null}
          </div>
          {data.label ? <span dir="auto" className="mt-1 max-w-[80%] truncate text-note text-muted">{data.label}</span> : null}
        </div>
      </div>
    </div>
  );
}

const DAY_MS = 86_400_000;
const dayOf = (date: string): number => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));

/** The days as a calendar of weeks (a column a week, Monday on top), in four shades by how much each holds. */
export function heatmapGrid(days: Data<'heatmap'>['days']): { weeks: number; cells: { date: string; value: number; week: number; weekday: number; level: number }[] } {
  if (!days.length) return { weeks: 0, cells: [] };
  const values = new Map<number, number>();
  for (const d of days) values.set(dayOf(d.date), (values.get(dayOf(d.date)) ?? 0) + d.value);
  const keys = [...values.keys()].sort((a, b) => a - b);
  const weekdayOf = (t: number) => (new Date(t).getUTCDay() + 6) % 7;
  const first = keys[0]! - weekdayOf(keys[0]!) * DAY_MS;
  const last = keys.at(-1)!;
  const hi = Math.max(...values.values(), 0);
  const cells = [];
  for (let t = first; t <= last; t += DAY_MS) {
    const value = values.get(t) ?? 0;
    const i = Math.round((t - first) / DAY_MS);
    cells.push({ date: new Date(t).toISOString().slice(0, 10), value, week: Math.floor(i / 7), weekday: i % 7, level: value > 0 && hi > 0 ? Math.max(1, Math.ceil((value / hi) * 4)) : 0 });
  }
  return { weeks: cells.at(-1)!.week + 1, cells };
}

const LEVEL = ['var(--dash-grid)', 'color-mix(in srgb, var(--dash-3) 30%, transparent)', 'color-mix(in srgb, var(--dash-3) 55%, transparent)', 'color-mix(in srgb, var(--dash-3) 80%, transparent)', 'var(--dash-3)'];

export function HeatmapBody({ data }: { data: Data<'heatmap'> }) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const { weeks, cells } = heatmapGrid(data.days);
  const gap = 3;
  const cell = weeks ? Math.max(4, Math.min(18, Math.floor((width - gap * (weeks - 1)) / weeks), Math.floor((height - gap * 6) / 7))) : 0;
  return (
    <div ref={ref} className="dash-scroll flex h-full min-h-0 items-center justify-center overflow-auto">
      {cell ? (
        <svg width={weeks * (cell + gap) - gap} height={7 * (cell + gap) - gap} className="block shrink-0">
          {cells.map((c) => (
            <rect key={c.date} x={c.week * (cell + gap)} y={c.weekday * (cell + gap)} width={cell} height={cell} rx={Math.min(3, cell / 4)} fill={LEVEL[c.level]}>
              <title>{`${c.date} · ${formatNumber(c.value)}${data.unit ? ` ${data.unit}` : ''}`}</title>
            </rect>
          ))}
        </svg>
      ) : null}
    </div>
  );
}

export function TimelineBody({ data }: { data: Data<'timeline'> }) {
  return (
    <ol className="dash-scroll flex h-full flex-col overflow-y-auto">
      {data.items.map((it, i) => (
        <li key={i} className="relative flex gap-3 pb-3 last:pb-0">
          <span aria-hidden className="relative flex w-2.5 shrink-0 justify-center pt-[5px]">
            <span className="relative z-10 size-2.5 rounded-full ring-[3px] ring-[var(--dash-card)]" style={{ background: it.tone ? TONE[it.tone] : QUIET }} />
            {i < data.items.length - 1 ? <span className="absolute top-[14px] -bottom-[3px] w-px bg-[var(--dash-grid)]" /> : null}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 items-baseline justify-between gap-2">
              <span dir="auto" className="min-w-0 truncate text-ui text-fg-2">{it.title}</span>
              <span dir="auto" className="shrink-0 text-note tabular-nums text-muted">{it.time}</span>
            </div>
            {it.detail ? <span dir="auto" className="text-note text-muted">{it.detail}</span> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function KanbanBody({ data }: { data: Data<'kanban'> }) {
  return (
    <div className="dash-scroll flex h-full min-h-0 gap-2 overflow-x-auto">
      {data.columns.map((col, i) => (
        <section key={i} aria-label={col.name} className="dash-lane squircle flex min-w-[148px] flex-1 flex-col gap-1.5 p-1.5">
          <header className="flex min-w-0 items-center gap-1.5 px-1.5 pt-0.5 pb-0.5">
            {col.tone ? <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: TONE[col.tone] }} /> : null}
            <span dir="auto" className="min-w-0 flex-1 truncate text-note font-medium text-fg-2">{col.name}</span>
            <span className="shrink-0 text-note tabular-nums text-muted">{col.cards.length}</span>
          </header>
          <ul className="dash-scroll flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
            {col.cards.map((c, j) => (
              <li key={j} className="dash-lane-card squircle flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
                <div className="flex min-w-0 items-start gap-1.5">
                  {c.tone ? <span aria-hidden className="mt-[6px] size-1.5 shrink-0 rounded-full" style={{ background: TONE[c.tone] }} /> : null}
                  <span dir="auto" className="min-w-0 flex-1 text-ui leading-snug text-fg-2">{c.text}</span>
                </div>
                {c.meta ? <span dir="auto" className="text-note tabular-nums text-muted">{c.meta}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** a video plays in the card; a sound gets its name over the player */
export function MediaBody({ data }: { data: Data<'media'> }) {
  const src = fileUrl(data.url);
  if (data.type === 'video') {
    return <video src={src} controls playsInline preload="metadata" aria-label={data.name} className="squircle h-full w-full rounded-[12px] bg-black object-contain" />;
  }
  return (
    <div className="flex h-full min-h-0 flex-col justify-center gap-2">
      {data.name ? (
        <Tooltip label={data.name}>
          <span dir="auto" className="truncate text-ui text-fg-2">{data.name}</span>
        </Tooltip>
      ) : null}
      <audio src={src} controls preload="metadata" aria-label={data.name} className="dash-audio w-full" />
    </div>
  );
}
