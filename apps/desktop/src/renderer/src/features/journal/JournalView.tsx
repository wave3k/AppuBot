// The Journal (2026-12-11, proactive phase 2; redrawn 2026-12-12 with phase 3): what the proactive bots do by
// themselves. On top, each bot's day as a 24-hour ribbon (its waking hours, its wakes as marks, its summary's hour, now);
// then every wake as a timeline by day (what woke it, what it came to, what it said), filtered by bot and outcome; on
// the side, what they watch for the person (their watches) and what they keep open. Hidden in the activity bar at
// first (under ⋯); the bots know it (open_in_app "journal", app_overview's guide).
import { useEffect, useMemo, useState } from 'react';
import { PROACTIVE_LEVELS, type Bot, type OpenLoop, type ProactiveWake, type Watch, type WakeKind } from '@appubot/protocol';
import { X } from '../../components/ui/icons';
import { AlarmSet, DayDigest, FollowUp, Initiative, Journal, LookAround, Radar, StayedQuiet, ToolsDown, WakeFailed } from '../../components/ui/icons';
import { BotAvatar, EmptyState, Icon, cn } from '../../components/ui';
import type { LucideIcon } from '../../components/ui/icons';
import { rpc } from '../../lib/gateway';
import { openThread } from '../../lib/actions';
import { useNow } from '../../lib/hooks';
import { ui, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { PAGE_LABEL } from '../../components/layout/PageHeader';

type Outcome = ProactiveWake['outcome'];
const OUTCOME_ICON: Record<Outcome, LucideIcon> = { quiet: StayedQuiet, posted: Initiative, tools: ToolsDown, failed: WakeFailed };
/** each outcome's colour: what it wrote takes the bot's own colour, a quiet wake recedes, trouble warns */
const TONE: Record<Exclude<Outcome, 'posted'>, string> = { quiet: 'var(--ab-muted)', tools: 'var(--ab-warning)', failed: 'var(--ab-danger)' };
const botColor = (b: Bot) => b.color || 'var(--ab-accent)';
const toneOf = (o: Outcome, b: Bot) => (o === 'posted' ? botColor(b) : TONE[o]);
const KIND_ICON: Record<WakeKind, LucideIcon> = { followup: FollowUp, scheduled: AlarmSet, explore: LookAround, watch: Radar, digest: DayDigest };
type Filter = 'all' | 'posted' | 'quiet' | 'trouble';
const FILTERS: Filter[] = ['all', 'posted', 'quiet', 'trouble'];
const passes = (f: Filter, o: Outcome) => f === 'all' || (f === 'trouble' ? o === 'tools' || o === 'failed' : o === f);

interface Wake extends ProactiveWake { bot: Bot }
interface Data { wakes: Wake[]; loops: OpenLoop[]; watches: Watch[] }

const hhmm = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dayKey = (at: number) => new Date(at).toDateString();
const tint = (color: string, pct: number) => `color-mix(in srgb, ${color} ${pct}%, transparent)`;

export function JournalView() {
  const t = useT();
  const now = useNow(60_000);
  const bots = useStore((s) => s.bots);
  const proactive = useMemo(() => bots.filter((b) => b.proactive?.on), [bots]);
  const key = proactive.map((b) => b.id).join(',');
  const [data, setData] = useState<Data | null>(null);
  const [botFilter, setBotFilter] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');

  // read again every minute while open (a wake may end, a watch may see something)
  useEffect(() => {
    let live = true;
    const load = () => void Promise.all(proactive.map(async (b) => {
      const [a, l, w] = await Promise.all([
        rpc('proactive.activity', { botId: b.id }).catch(() => ({ wakes: [] as ProactiveWake[] })),
        rpc('proactive.loops', { botId: b.id }).catch(() => ({ loops: [] as OpenLoop[] })),
        rpc('proactive.watches', { botId: b.id }).catch(() => ({ watches: [] as Watch[] })),
      ]);
      return { b, wakes: a.wakes, loops: l.loops.filter((x) => x.status === 'open'), watches: w.watches.filter((x) => x.status === 'on') };
    })).then((all) => {
      if (!live) return;
      setData({
        wakes: all.flatMap((x) => x.wakes.map((w) => ({ ...w, bot: x.b }))).sort((a, b) => b.at - a.at),
        loops: all.flatMap((x) => x.loops).sort((a, b) => a.nextCheckAt - b.nextCheckAt),
        watches: all.flatMap((x) => x.watches).sort((a, b) => a.nextCheckAt - b.nextCheckAt),
      });
    });
    load();
    const timer = setInterval(load, 60_000);
    return () => { live = false; clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const dropLoop = (id: string) => { setData((d) => d && { ...d, loops: d.loops.filter((x) => x.id !== id) }); void rpc('proactive.dropLoop', { id }).catch(() => undefined); };
  const dropWatch = (id: string) => { setData((d) => d && { ...d, watches: d.watches.filter((x) => x.id !== id) }); void rpc('proactive.dropWatch', { id }).catch(() => undefined); };
  const botOf = (id: string) => bots.find((b) => b.id === id);
  const relative = (at: number) => (dayKey(at) === dayKey(now) ? hhmm(at) : new Date(at).toLocaleString([], { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));

  if (!proactive.length) {
    return (
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <EmptyState icon={Journal} title={t('journal.none')} body={t('journal.noneHint')} className="py-24" />
      </div>
    );
  }

  const shown = (data?.wakes ?? []).filter((w) => (!botFilter || w.bot.id === botFilter) && passes(filter, w.outcome)).slice(0, 80);
  const days: { key: string; at: number; wakes: Wake[] }[] = [];
  for (const w of shown) {
    const k = dayKey(w.at);
    const last = days.at(-1);
    if (last?.key === k) last.wakes.push(w);
    else days.push({ key: k, at: w.at, wakes: [w] });
  }
  const dayLabel = (at: number) => {
    if (dayKey(at) === dayKey(now)) return t('journal.today');
    if (dayKey(at) === dayKey(now - 86400_000)) return t('journal.yesterday');
    return new Date(at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  };
  const selected = botFilter ? botOf(botFilter) : undefined;

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-y-auto [scrollbar-gutter:stable]">
      <header className="mx-auto w-full max-w-5xl shrink-0 px-8 pt-2 pb-5">
        <p className="ab-fade-up max-w-[min(620px,calc(50%-120px))] text-copy text-muted max-[1100px]:max-w-[620px]">{t('journal.subtitle')}</p>
      </header>

      {/* each bot's day, at a glance */}
      <section className="mx-auto w-full max-w-5xl px-8">
        <div className="squircle flex flex-col divide-y divide-[var(--ab-hairline)] rounded-[18px] border border-[var(--ab-hairline)] bg-[color-mix(in_srgb,var(--ab-fg)_2.5%,transparent)]">
          {proactive.map((b) => (
            <DayRibbon
              key={b.id}
              bot={b}
              now={now}
              wakes={(data?.wakes ?? []).filter((w) => w.bot.id === b.id)}
              selected={botFilter === b.id}
              onSelect={() => setBotFilter((x) => (x === b.id ? null : b.id))}
            />
          ))}
        </div>
      </section>

      <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-10 px-8 pt-6 pb-14 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="flex min-w-0 flex-col">
          <div className="flex flex-wrap items-center gap-1.5 pb-1">
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={cn('ab-press rounded-full px-3 py-1 text-ui', filter === f ? 'bg-fg text-[var(--ab-bg)]' : 'text-muted hover:bg-fg/[.07] hover:text-fg')}
              >
                {t(`journal.filter.${f}`)}
              </button>
            ))}
            {selected ? (
              <button type="button" onClick={() => setBotFilter(null)} className="ab-press ms-auto flex items-center gap-1.5 rounded-full bg-fg/[.07] py-0.5 ps-1 pe-2 text-ui text-fg-2 hover:bg-fg/[.1]">
                <BotAvatar bot={selected} size={18} still />
                {selected.name}
                <Icon icon={X} size={12} className="text-muted" />
              </button>
            ) : null}
          </div>
          {data && !shown.length ? <p className="px-1 py-6 text-copy text-muted">{t('journal.noWakes')}</p> : null}
          {days.map((d) => (
            <div key={d.key} className="flex flex-col">
              <h2 className="sticky top-14 z-[2] -mx-1 bg-[color-mix(in_srgb,var(--ab-bg)_88%,transparent)] px-1 pt-4 pb-2 text-note font-medium text-muted/80 backdrop-blur-sm first-letter:uppercase">{dayLabel(d.at)}</h2>
              <ol className="relative flex flex-col">
                {/* the rail the wakes hang on */}
                <span aria-hidden className="absolute start-[15px] top-3 bottom-3 w-px bg-[var(--ab-hairline)]" />
                {d.wakes.map((w) => <WakeRow key={`${w.bot.id}:${w.at}`} wake={w} />)}
              </ol>
            </div>
          ))}
        </section>

        <aside className="flex min-w-0 flex-col gap-2">
          <h2 className={cn(PAGE_LABEL, 'flex items-center gap-1.5')}><Icon icon={Radar} size={13} />{t('journal.watches')}</h2>
          {data && !data.watches.length ? <p className="px-2.5 pb-2 text-note leading-relaxed text-muted">{t('journal.noWatches')}</p> : null}
          {(data?.watches ?? []).map((w) => {
            const b = botOf(w.botId);
            return (
              <div key={w.id} className="group/w squircle relative flex min-w-0 flex-col gap-1.5 rounded-[14px] border border-[var(--ab-hairline)] px-3 py-2.5">
                <span className="flex min-w-0 items-start gap-2">
                  {b ? <BotAvatar bot={b} size={20} still className="mt-px" /> : null}
                  <span className="min-w-0 flex-1 text-ui text-fg">{w.what}</span>
                  <button type="button" aria-label={t('journal.watch.stop')} title={t('journal.watch.stop')} onClick={() => dropWatch(w.id)} className="grid size-6 shrink-0 place-items-center rounded-full text-muted opacity-0 group-hover/w:opacity-100 hover:bg-fg/10 focus-visible:opacity-100">
                    <Icon icon={X} size={13} />
                  </button>
                </span>
                <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 ps-7 text-note text-muted">
                  <span className="font-mono text-[10.5px] tracking-tight text-muted/80">{w.tool}</span>
                  <span>{t('journal.watch.every', { min: w.everyMin })}</span>
                  {w.lastCheckAt ? <span>{t('journal.watch.checked', { time: relative(w.lastCheckAt) })}</span> : null}
                  {w.fired && b ? <span style={{ color: botColor(b) }}>{t('journal.watch.fired', { count: w.fired })}</span> : null}
                </span>
                {w.error ? <span className="ps-7 text-note text-[var(--ab-danger)]">{t('journal.watch.failed', { error: w.error })}</span> : null}
              </div>
            );
          })}

          <h2 className={cn(PAGE_LABEL, 'flex items-center gap-1.5')}><Icon icon={FollowUp} size={13} />{t('journal.open')}</h2>
          {data && !data.loops.length ? <p className="px-2.5 text-note text-muted">{t('bots.panel.proactive.noLoops')}</p> : null}
          {(data?.loops ?? []).map((l) => {
            const b = botOf(l.botId);
            return (
              <div key={l.id} className="group/loop flex min-w-0 items-start gap-2.5 rounded-row px-2.5 py-1.5">
                {b ? <BotAvatar bot={b} size={20} still className="mt-0.5" /> : null}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-ui text-fg">{l.what}</span>
                  <span className="flex min-w-0 items-center gap-1 text-note text-muted">
                    {l.scheduled ? <Icon icon={AlarmSet} size={12} className="shrink-0" /> : null}
                    <span className="truncate">{l.why ? `${l.why} · ` : ''}{l.nextCheckAt <= now ? t('journal.nextSoon') : t('journal.next', { time: relative(l.nextCheckAt) })}</span>
                  </span>
                </span>
                <button type="button" aria-label={t('bots.panel.proactive.drop')} title={t('bots.panel.proactive.drop')} onClick={() => dropLoop(l.id)} className="grid size-6 shrink-0 place-items-center rounded-full text-muted opacity-0 group-hover/loop:opacity-100 hover:bg-fg/10 focus-visible:opacity-100">
                  <Icon icon={X} size={13} />
                </button>
              </div>
            );
          })}
        </aside>
      </div>
    </div>
  );
}

/** one wake on the timeline: a node with what woke it, tinted by what it came to */
function WakeRow({ wake: w }: { wake: Wake }) {
  const t = useT();
  const kind = w.kind ?? 'followup';
  const tone = toneOf(w.outcome, w.bot);
  const quiet = w.outcome === 'quiet';
  return (
    <li className="relative">
      <button type="button" onClick={() => void openThread(w.threadId)} className="squircle flex w-full min-w-0 items-start gap-3 rounded-row py-2 pe-2.5 text-start hover:bg-[color-mix(in_srgb,var(--ab-fg)_4%,transparent)]">
        <span className="relative z-[1] grid size-[31px] shrink-0 place-items-center rounded-full border" style={{ color: tone, background: `color-mix(in srgb, ${tone} 12%, var(--ab-bg))`, borderColor: tint(tone, 28) }}>
          <Icon icon={KIND_ICON[kind]} size={15} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
          <span className="flex min-w-0 items-center gap-1.5 text-ui">
            <BotAvatar bot={w.bot} size={16} still />
            <span className="truncate font-medium text-fg">{w.bot.name}</span>
            <span className="shrink-0 text-muted">· {t(`journal.kind.${kind}`)}</span>
            <span className={cn('ms-auto flex shrink-0 items-center gap-1 text-note', quiet && 'text-muted')} style={quiet ? undefined : { color: tone }}>
              <Icon icon={OUTCOME_ICON[w.outcome]} size={12} />
              {t(`bots.panel.proactive.outcome.${w.outcome}`)}
            </span>
          </span>
          {w.note ? <span className={cn('line-clamp-3 text-note leading-relaxed', w.outcome === 'posted' ? 'text-fg-2' : 'text-muted')}>{w.note}</span> : null}
          <span className="flex min-w-0 items-center gap-2 text-note tabular-nums text-muted/80">
            <span className="shrink-0">{hhmm(w.at)}</span>
            {w.ms ? <span className="shrink-0">· {t('journal.took', { s: Math.max(1, Math.round(w.ms / 1000)) })}</span> : null}
            {w.due.length ? <span className="min-w-0 truncate">· {w.due.join(' · ')}</span> : null}
          </span>
        </span>
      </button>
    </li>
  );
}

/**
 * A bot's day as a ribbon of 24 hours: its waking hours lit, each of today's wakes a mark in its outcome's colour, the
 * hour of its summary a sun, and a needle at now. Clicking it shows only its wakes below.
 */
function DayRibbon({ bot, now, wakes, selected, onSelect }: { bot: Bot; now: number; wakes: Wake[]; selected: boolean; onSelect: () => void }) {
  const t = useT();
  const p = bot.proactive!;
  const level = PROACTIVE_LEVELS[p.level] ?? PROACTIVE_LEVELS.normal;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const t0 = start.getTime();
  const today = wakes.filter((w) => w.at >= t0);
  // its level's wakes (news and its summary have their own)
  const counted = today.filter((w) => !w.kind || w.kind === 'followup' || w.kind === 'scheduled' || w.kind === 'explore').length;
  const awake = (h: number) => (p.from < p.to ? h >= p.from && h < p.to : h >= p.from || h < p.to);
  const x = (at: number) => `${Math.min(100, Math.max(0, ((at - t0) / 86400_000) * 100))}%`;
  const posted = today.filter((w) => w.outcome === 'posted').length;
  return (
    <button type="button" onClick={onSelect} aria-pressed={selected} className={cn('flex w-full min-w-0 items-center gap-4 px-4 py-3 text-start first:rounded-t-[18px] last:rounded-b-[18px]', selected ? 'bg-fg/[.06]' : 'hover:bg-fg/[.03]')}>
      <span className="flex w-52 shrink-0 items-center gap-2.5">
        <BotAvatar bot={bot} size={30} still />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-ui font-medium text-fg">{bot.name}</span>
          <span className="truncate text-note text-muted">{t('journal.todayCount', { count: counted, max: level.perDay })}</span>
          {posted ? <span className="truncate text-note" style={{ color: botColor(bot) }}>{t('journal.posted', { count: posted })}</span> : null}
        </span>
      </span>
      <span className="relative h-9 min-w-0 flex-1" aria-hidden>
        {/* the hours, lit while it is awake */}
        <span className="absolute inset-x-0 top-[13px] flex h-2.5 gap-px overflow-hidden rounded-full">
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} className="h-full flex-1" style={{ background: awake(h) ? tint(botColor(bot), 38) : tint('var(--ab-fg)', 7) }} />
          ))}
        </span>
        {[0, 6, 12, 18].map((h) => (
          <span key={h} className="absolute top-[26px] -translate-x-1/2 text-[9.5px] tabular-nums text-muted/70 rtl:translate-x-1/2" style={{ insetInlineStart: `${(h / 24) * 100}%` }}>{String(h).padStart(2, '0')}</span>
        ))}
        {p.digest !== undefined ? (
          <span className="absolute -top-0.5 -translate-x-1/2 text-[var(--ab-warning)] rtl:translate-x-1/2" style={{ insetInlineStart: `${((p.digest + 0.5) / 24) * 100}%` }} title={t('journal.digestAt', { time: `${String(p.digest).padStart(2, '0')}:00` })}>
            <Icon icon={DayDigest} size={12} />
          </span>
        ) : null}
        {today.map((w) => (
          <span key={w.at} className="absolute top-[11px] size-[14px] -translate-x-1/2 rounded-full border-2 rtl:translate-x-1/2" style={{ insetInlineStart: x(w.at), background: w.outcome === 'quiet' ? 'color-mix(in srgb, var(--ab-fg) 55%, var(--ab-bg))' : toneOf(w.outcome, bot), borderColor: 'var(--ab-bg)' }} />
        ))}
        {/* now */}
        <span className="absolute top-1.5 h-6 w-[2px] -translate-x-1/2 rounded-full bg-fg/70 rtl:translate-x-1/2" style={{ insetInlineStart: x(now) }} />
      </span>
      <span className="hidden w-24 shrink-0 text-end text-note text-muted sm:block">
        {awake(new Date(now).getHours()) ? t('journal.awake') : t('journal.asleep')}
        <span className="block text-[10.5px] text-muted/70">{`${String(p.from).padStart(2, '0')}–${String(p.to % 24).padStart(2, '0')} h`}</span>
      </span>
    </button>
  );
}

/** opens the Journal (the bot panel's Proactive card links here) */
export const openJournal = (): void => ui.openPage('journal');
