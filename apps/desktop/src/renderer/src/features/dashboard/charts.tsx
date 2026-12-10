// The Dashboard's charts, drawn as SVG at the card's own size: a number's small line, and lines, areas, bars (side by
// side or stacked) and a ring for shares. Colours are the board's series colours (dashboard.css), so they follow light
// and dark; each mark carries its value as a tooltip.
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { DashboardChartSchema } from '@appubot/protocol';
import type { z } from 'zod';
import { cn } from '../../components/ui';
import { axisTicks, formatNumber } from './dashboardLayout';

type ChartData = z.infer<typeof DashboardChartSchema>;

export const seriesColor = (i: number): string => `var(--dash-${(i % 6) + 1})`;

/** an element's size, kept as it changes */
export function useSize<T extends HTMLElement>(): [RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const r = e!.contentRect;
      setSize((s) => (s.width === Math.round(r.width) && s.height === Math.round(r.height) ? s : { width: Math.round(r.width), height: Math.round(r.height) }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

/** A number card's recent values: a line over a soft fill, stretched to its box. */
export function Spark({ values, className }: { values: readonly number[]; className?: string }) {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const pts = values.map((v, i) => [values.length === 1 ? 50 : (i / (values.length - 1)) * 100, 28 - ((v - lo) / span) * 26] as const);
  const line = pts.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden className={cn('block overflow-visible', className)}>
      <polygon points={`0,30 ${line} 100,30`} fill="var(--dash-1)" opacity={0.12} />
      <polyline points={line} fill="none" stroke="var(--dash-1)" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const LABEL_W = 6.4;

/** A chart card's chart, filling its box. */
export function Chart({ data }: { data: ChartData }) {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const many = data.series.length > 1 || data.type === 'pie';
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div ref={ref} className="relative min-h-0 flex-1">
        {width > 0 && height > 0 ? (data.type === 'pie' ? <Ring data={data} width={width} height={height} /> : <Plot data={data} width={width} height={height} />) : null}
      </div>
      {many ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-note text-muted">
          {(data.type === 'pie' ? data.labels : data.series.map((s) => s.name)).map((name, i) => (
            <span key={i} className="flex min-w-0 items-center gap-1.5">
              <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: seriesColor(i) }} />
              <span dir="auto" className="truncate">{name}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Plot({ data, width, height }: { data: ChartData; width: number; height: number }) {
  const n = Math.max(data.labels.length, ...data.series.map((s) => s.values.length));
  if (!n) return null;
  const stacked = !!data.stacked && data.type !== 'line';
  const totals = Array.from({ length: n }, (_, i) => data.series.reduce((sum, s) => sum + Math.max(0, s.values[i] ?? 0), 0));
  const all = data.series.flatMap((s) => s.values);
  const ticks = axisTicks(Math.min(0, ...all), stacked ? Math.max(0, ...totals) : Math.max(0, ...all), height < 120 ? 2 : 4);
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const left = Math.max(...ticks.map((t) => formatNumber(t, true).length)) * LABEL_W + 8;
  const bottom = 18;
  const w = Math.max(1, width - left);
  const h = Math.max(1, height - bottom);
  const y = (v: number) => h - ((v - lo) / (hi - lo || 1)) * h;
  const step = w / n;
  const xAt = (i: number) => left + (data.type === 'bar' ? step * (i + 0.5) : n === 1 ? w / 2 : (i / (n - 1)) * w);
  const shown = new Set([0, Math.floor((n - 1) / 2), n - 1]);
  const marks: React.ReactNode[] = [];
  if (data.type === 'bar') {
    const groupW = Math.min(step * 0.72, 48);
    const barW = stacked ? groupW : groupW / data.series.length;
    for (let i = 0; i < n; i++) {
      let base = 0;
      data.series.forEach((s, k) => {
        const v = s.values[i] ?? 0;
        const top = stacked ? base + Math.max(0, v) : v;
        const from = stacked ? base : 0;
        const x = left + step * i + (step - groupW) / 2 + (stacked ? 0 : barW * k);
        const y0 = y(Math.max(from, top));
        const y1 = y(Math.min(from, top));
        marks.push(
          <rect key={`${i}-${k}`} x={x + 0.5} y={y0} width={Math.max(1, barW - 1)} height={Math.max(0, y1 - y0)} rx={Math.min(4, barW / 3)} fill={seriesColor(k)}>
            <title>{`${data.labels[i] ?? ''} · ${s.name}: ${formatNumber(v)}`}</title>
          </rect>,
        );
        if (stacked) base = top;
      });
    }
  } else {
    let below: number[] = Array.from({ length: n }, () => 0);
    data.series.forEach((s, k) => {
      const tops = Array.from({ length: n }, (_, i) => (stacked ? below[i]! + Math.max(0, s.values[i] ?? 0) : (s.values[i] ?? 0)));
      const pts = tops.map((v, i) => `${xAt(i).toFixed(1)},${y(v).toFixed(1)}`);
      if (data.type === 'area') {
        const floor = stacked ? below.map((v, i) => `${xAt(i).toFixed(1)},${y(v).toFixed(1)}`).reverse() : [`${xAt(n - 1).toFixed(1)},${y(Math.max(lo, 0)).toFixed(1)}`, `${xAt(0).toFixed(1)},${y(Math.max(lo, 0)).toFixed(1)}`];
        marks.push(<polygon key={`a${k}`} points={[...pts, ...floor].join(' ')} fill={seriesColor(k)} opacity={stacked ? 0.42 : 0.16} />);
      }
      marks.push(<polyline key={`l${k}`} points={pts.join(' ')} fill="none" stroke={seriesColor(k)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />);
      tops.forEach((v, i) => marks.push(
        <circle key={`p${k}-${i}`} cx={xAt(i)} cy={y(v)} r={n <= 24 ? 2.5 : 0} fill={seriesColor(k)} className="dash-point">
          <title>{`${data.labels[i] ?? ''} · ${s.name}: ${formatNumber(s.values[i] ?? 0)}`}</title>
        </circle>,
      ));
      if (stacked) below = tops;
    });
  }
  return (
    <svg width={width} height={height} className="absolute inset-0 overflow-visible" role="img">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={left} x2={width} y1={y(t)} y2={y(t)} stroke="var(--dash-grid)" strokeWidth={1} />
          <text x={left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-[var(--ab-muted)] text-[10.5px] tabular-nums">{formatNumber(t, true)}</text>
        </g>
      ))}
      {marks}
      {data.labels.map((l, i) => (shown.has(i) ? (
        <text key={i} x={xAt(i)} y={height - 3} textAnchor={data.type === 'bar' || n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} className="fill-[var(--ab-muted)] text-[10.5px]">
          {l.length > 12 ? `${l.slice(0, 11)}…` : l}
        </text>
      ) : null))}
    </svg>
  );
}

/** Shares as a ring: each label's first value, in the series colours, the total in the middle. */
function Ring({ data, width, height }: { data: ChartData; width: number; height: number }) {
  const values = data.labels.map((_, i) => Math.max(0, data.series[0]?.values[i] ?? 0));
  const total = values.reduce((a, b) => a + b, 0);
  const size = Math.min(width, height);
  const r = size / 2 - 2;
  const band = Math.max(8, Math.min(22, r * 0.32));
  const c = 2 * Math.PI * (r - band / 2);
  let at = 0;
  return (
    <div className="absolute inset-0 grid place-items-center">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r - band / 2} fill="none" stroke="var(--dash-grid)" strokeWidth={band} />
        {total > 0 ? values.map((v, i) => {
          const len = (v / total) * c;
          const gap = values.filter((x) => x > 0).length > 1 ? Math.min(3, len / 2) : 0;
          const el = (
            <circle key={i} cx={size / 2} cy={size / 2} r={r - band / 2} fill="none" stroke={seriesColor(i)} strokeWidth={band} strokeDasharray={`${Math.max(0, len - gap)} ${c}`} strokeDashoffset={-at}>
              <title>{`${data.labels[i]}: ${formatNumber(v)} (${Math.round((v / total) * 100)}%)`}</title>
            </circle>
          );
          at += len;
          return el;
        }) : null}
      </svg>
      <span className="pointer-events-none absolute font-display text-[17px] font-semibold tracking-[-0.02em] tabular-nums text-fg">{formatNumber(total, true)}</span>
    </div>
  );
}
