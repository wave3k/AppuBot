/**
 * Usage (the activity bar's page, 2026-12-05): how the computer on screen is doing right now (processor, memory, disk,
 * AppuBot itself, bots at work), each with a line of its last two minutes, then what the bots used: tokens, what it
 * would have cost at API prices, by day, model and agent, and the agents' plan limits (Settings › Usage's own parts).
 * The numbers are read every 2 s while the page is open, and never while it isn't.
 */
import { useEffect, useRef, useState } from 'react';
import type { SystemStats } from '@appubot/protocol';
import { Cpu, HardDrive, Gauge, Bot as BotIcon } from '../../components/ui/icons';
import { Icon, cn } from '../../components/ui';
import { rpc } from '../../lib/gateway';
import { useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { getLocale } from '@appubot/chat-core';
import { UsageSection } from '../settings/sections/Usage';
import '../settings/settings.css';
import { PAGE_SUBTITLE, PageBar } from '../../components/layout/PageHeader';

const EVERY_MS = 2000;
const KEEP = 60;

const bytes = (n: number): string => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
};
const pct = (used: number, total: number) => (total > 0 ? Math.round((used / total) * 100) : 0);
/** "3 d 4 h", "2 h 5 min" in the interface's language (Intl's narrow units) */
const unit = (n: number, u: 'day' | 'hour' | 'minute') => new Intl.NumberFormat(getLocale(), { style: 'unit', unit: u, unitDisplay: 'narrow' }).format(n);
const duration = (sec: number): string => {
  const d = Math.floor(sec / 86_400), h = Math.floor((sec % 86_400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${unit(d, 'day')} ${unit(h, 'hour')}` : h ? `${unit(h, 'hour')} ${unit(m, 'minute')}` : unit(m, 'minute');
};

/** a percentage's last minutes as a line, filled under it */
function Spark({ values, tone }: { values: number[]; tone: string }) {
  if (values.length < 2) return <div className="h-10" />;
  const w = 200, h = 40;
  const pts = values.map((v, i) => [(i / (KEEP - 1)) * w + (KEEP - values.length) * (w / (KEEP - 1)), h - (Math.max(0, Math.min(100, v)) / 100) * (h - 2) - 1] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="h-10 w-full" aria-hidden>
      <path d={`${line}L${pts[pts.length - 1]![0]} ${h}L${pts[0]![0]} ${h}Z`} fill={tone} opacity={0.14} />
      <path d={line} fill="none" stroke={tone} strokeWidth={1.6} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

function Meter({ icon, label, value, sub, percent, history, tone }: {
  icon: typeof Cpu; label: string; value: string; sub: string; percent?: number; history?: number[]; tone: string;
}) {
  return (
    <div className="settings-card flex min-w-0 flex-col gap-2 px-4 py-3.5">
      <div className="flex items-center gap-2 text-note text-muted"><Icon icon={icon} size={15} />{label}</div>
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0 text-[26px] leading-none font-semibold tracking-[-0.02em] whitespace-nowrap tabular-nums text-fg">{value}</span>
        <span className="truncate text-note text-muted">{sub}</span>
      </div>
      {percent !== undefined ? (
        <div className="h-1.5 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--ab-fg)_9%,transparent)]">
          <div className="h-full rounded-full transition-[width] duration-700" style={{ width: `${percent}%`, background: tone }} />
        </div>
      ) : null}
      {history ? <Spark values={history} tone={tone} /> : null}
    </div>
  );
}

/** green under 70%, amber under 90%, red above */
const toneOf = (p: number) => (p < 70 ? 'var(--ab-accent)' : p < 90 ? 'var(--ab-attention, #f5a524)' : 'var(--ab-danger, #e5484d)');

function ComputerNow() {
  const t = useT();
  const conn = useStore((s) => s.conn);
  const [now, setNow] = useState<SystemStats | null>(null);
  const [old, setOld] = useState(false);
  const cpu = useRef<number[]>([]);
  const mem = useRef<number[]>([]);
  useEffect(() => {
    if (conn !== 'connected') return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    cpu.current = [];
    mem.current = [];
    const read = () => {
      // hidden window: nothing is read
      if (document.visibilityState !== 'visible') { timer = setTimeout(read, EVERY_MS); return; }
      rpc('system.stats', {}).then((s) => {
        if (stop) return;
        cpu.current = [...cpu.current, s.cpuPct].slice(-KEEP);
        mem.current = [...mem.current, pct(s.memUsed, s.memTotal)].slice(-KEEP);
        setNow(s);
        timer = setTimeout(read, EVERY_MS);
      }, () => { if (!stop) setOld(true); });
    };
    read();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [conn]);

  if (old) return <p className="settings-card px-4 py-3.5 text-copy text-muted">{t('usagePage.old')}</p>;
  if (!now) return <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">{[0, 1, 2, 3].map((i) => <div key={i} className="settings-card h-[132px] animate-pulse" />)}</div>;
  const memP = pct(now.memUsed, now.memTotal);
  const diskP = pct(now.diskUsed, now.diskTotal);
  return (
    <div className="flex flex-col gap-3">
      <p className="px-1 text-note text-muted">{now.hostName} · {now.cpuModel} · {t('usagePage.cores', { count: now.cores })} · {now.platform} {now.osRelease} · {t('usagePage.uptime', { time: duration(now.uptimeSec) })}</p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
        <Meter icon={Cpu} label={t('usagePage.cpu')} value={`${Math.round(now.cpuPct)} %`} sub={now.load.length ? t('usagePage.load', { load: now.load.map((n) => n.toFixed(2)).join(' · ') }) : ''} percent={now.cpuPct} history={cpu.current} tone={toneOf(now.cpuPct)} />
        <Meter icon={Gauge} label={t('usagePage.memory')} value={`${memP} %`} sub={`${bytes(now.memUsed)} / ${bytes(now.memTotal)}`} percent={memP} history={mem.current} tone={toneOf(memP)} />
        <Meter icon={HardDrive} label={t('usagePage.disk')} value={`${diskP} %`} sub={`${bytes(now.diskUsed)} / ${bytes(now.diskTotal)}`} percent={diskP} tone={toneOf(diskP)} />
        <Meter icon={BotIcon} label="AppuBot" value={bytes(now.appMem)} sub={t('usagePage.app', { count: now.busy, time: duration(now.appUptimeSec) })} tone="var(--ab-accent)" />
      </div>
    </div>
  );
}

export function UsageView() {
  const t = useT();
  return (
    <div className={cn('settings-sheet flex min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--ab-content)] [scrollbar-gutter:stable]')}>
      <PageBar><p className={PAGE_SUBTITLE}>{t('usagePage.subtitle')}</p></PageBar>
      <div className="settings-page mx-auto flex w-full max-w-5xl flex-col gap-8 px-8 pt-2 pb-12">
        <section className="flex flex-col gap-3">
          <h2 className="settings-section-title px-1">{t('usagePage.computer')}</h2>
          <ComputerNow />
        </section>
        <UsageSection />
      </div>
    </div>
  );
}
