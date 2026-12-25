/**
 * Planning (the activity bar's third page, 2026-12-05): every bot's routines on a calendar, a month or a week at a
 * time. Each run is a chip in its day with its bot's colour, its time and the routine's name; a day picked shows its
 * runs on the right, each with its bot (and the bot's title), what it does, and Edit / Run now. A routine that runs
 * many times a day (every hour) is one chip for the day, "24 runs", not twenty-four.
 *
 * The runs come from each routine's cron (croner, as the computer runs them), worked out for the days on screen only.
 */
import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Cron } from 'croner';
import type { Bot, Routine } from '@appubot/protocol';
import { cronToHuman, cronToSpec, getLocale } from '@appubot/chat-core';
import { Calendar, CalendarClock, ChevronLeft, ChevronRight, Pencil, Play, Plus } from '../../components/ui/icons';
import { BotAvatar, Button, EmptyState, Icon, TitleTag, cn } from '../../components/ui';
import { SEGMENT, SEGMENT_SIZE, SEGMENT_TRACK, SegmentChip } from '../../components/ui/Tabs';
import { call, openThread } from '../../lib/actions';
import { setState, ui, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { PAGE_SUBTITLE, PageBar } from '../../components/layout/PageHeader';

type Mode = 'month' | 'week';
/** more runs than this in a day are one chip for the day */
const MANY = 4;
/** the most runs of a custom cron worked out for the days on screen */
const CUSTOM_RUNS = 400;

interface Run { routine: Routine; at: number }
interface DayRuns { runs: Run[]; collapsed: { routine: Routine; count: number; first: number }[] }

const dayStart = (ts: number) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
const dayKey = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
/** Monday of the week `ts` is in */
const weekStart = (ts: number) => { const d = new Date(dayStart(ts)); const back = (d.getDay() + 6) % 7; d.setDate(d.getDate() - back); return d.getTime(); };
const addDays = (ts: number, n: number) => { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); };

/** the days on screen: six weeks round the month, or the week */
function rangeOf(mode: Mode, anchor: number): number[] {
  if (mode === 'week') { const s = weekStart(anchor); return Array.from({ length: 7 }, (_, i) => addDays(s, i)); }
  const first = new Date(anchor); first.setDate(1);
  const s = weekStart(first.getTime());
  return Array.from({ length: 42 }, (_, i) => addDays(s, i));
}

/** a day's time `hour:minute` as a timestamp */
const at = (day: number, hour: number, minute: number) => { const d = new Date(day); d.setHours(hour, minute, 0, 0); return d.getTime(); };

/**
 * Every run of the routines on the given days, by day. The usual schedules (every hour, every day, weekdays, some
 * days, a day of the month) are worked out directly; only a custom cron asks croner, at most `CUSTOM_RUNS` times
 * (asking croner for each run of a few hourly routines over six weeks took 17 s in one frame, 2026-12-05).
 */
function runsByDay(routines: readonly Routine[], days: readonly number[]): Map<string, DayRuns> {
  const out = new Map<string, DayRuns>();
  const add = (day: number, r: Routine, times: number[]) => {
    if (!times.length) return;
    const k = dayKey(day);
    const d = out.get(k) ?? { runs: [], collapsed: [] };
    if (times.length > MANY) d.collapsed.push({ routine: r, count: times.length, first: times[0]! });
    else for (const t of times) d.runs.push({ routine: r, at: t });
    out.set(k, d);
  };
  for (const r of routines) {
    const spec = cronToSpec(r.schedule);
    if (spec.kind !== 'custom') {
      for (const day of days) {
        const d = new Date(day);
        if (spec.kind === 'hourly') add(day, r, Array.from({ length: 24 }, (_, h) => at(day, h, spec.minute)));
        else if (spec.kind === 'daily'
          || (spec.kind === 'weekdays' && d.getDay() >= 1 && d.getDay() <= 5)
          || (spec.kind === 'days' && spec.days.includes(d.getDay()))
          || (spec.kind === 'monthly' && d.getDate() === spec.day)) add(day, r, [at(day, spec.hour, spec.minute)]);
      }
      continue;
    }
    let job: Cron;
    try { job = new Cron(r.schedule, { paused: true }); } catch { continue; }
    const to = addDays(days[days.length - 1]!, 1);
    const per = new Map<number, number[]>();
    let prev = new Date(days[0]! - 1000);
    for (let i = 0; i < CUSTOM_RUNS; i++) {
      const next = job.nextRun(prev);
      if (!next || next.getTime() >= to) break;
      const day = dayStart(next.getTime());
      (per.get(day) ?? per.set(day, []).get(day)!).push(next.getTime());
      prev = next;
    }
    job.stop();
    for (const [day, times] of per) add(day, r, times);
  }
  for (const d of out.values()) d.runs.sort((a, b) => a.at - b.at);
  return out;
}

const timeOf = (ts: number) => new Date(ts).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });

export function PlanningView() {
  const t = useT();
  const routines = useStore((s) => s.routines);
  const bots = useStore((s) => s.bots);
  const conn = useStore((s) => s.conn);
  const [mode, setMode] = useState<Mode>('month');
  const [anchor, setAnchor] = useState(() => dayStart(Date.now()));
  const [picked, setPicked] = useState(() => dayStart(Date.now()));
  const [paused, setPaused] = useState(false);
  const [only, setOnly] = useState<string | null>(null);
  // going forward or back: which way the calendar slides
  const [dir, setDir] = useState(0);

  // every bot's routines (the side panel loads one bot's at a time)
  useEffect(() => {
    if (conn !== 'connected') return;
    void call('routines.list', {}).then((list) => { if (list) setState({ routines: list }); });
  }, [conn]);

  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const shownRoutines = useMemo(
    () => routines.filter((r) => (paused || r.enabled) && (!only || r.botId === only) && botsById.has(r.botId)),
    [routines, paused, only, botsById],
  );
  const days = useMemo(() => rangeOf(mode, anchor), [mode, anchor]);
  const byDay = useMemo(() => runsByDay(shownRoutines, days), [shownRoutines, days]);
  const today = dayStart(Date.now());
  const month = new Date(anchor).getMonth();

  const step = (n: number) => {
    setDir(n);
    setAnchor((a) => {
      const d = new Date(a);
      if (mode === 'week') d.setDate(d.getDate() + 7 * n); else { d.setDate(1); d.setMonth(d.getMonth() + n); }
      return d.getTime();
    });
  };
  const goToday = () => { setDir(0); setAnchor(today); setPicked(today); };
  const title = mode === 'month'
    ? new Date(anchor).toLocaleDateString(getLocale(), { month: 'long', year: 'numeric' })
    : `${new Date(days[0]!).toLocaleDateString(getLocale(), { day: 'numeric', month: 'short' })} – ${new Date(days[6]!).toLocaleDateString(getLocale(), { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const weekdays = days.slice(0, 7).map((d) => new Date(d).toLocaleDateString(getLocale(), { weekday: 'short' }));
  const withRoutines = useMemo(() => {
    const ids = new Set(routines.map((r) => r.botId));
    return bots.filter((b) => ids.has(b.id));
  }, [routines, bots]);

  return (
    <div className="flex min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* the subtitle and the new routine's button in the page's bar */}
        <PageBar>
          <p className={cn(PAGE_SUBTITLE, 'flex-1')}>{t('planning.subtitle')}</p>
          <Button size="sm" variant="primary" icon={Plus} onClick={() => ui.openModal({ kind: 'routine' })}>{t('planning.new')}</Button>
        </PageBar>

        <div className="flex shrink-0 flex-wrap items-center gap-2 px-8 pb-3">
          <div className="flex items-center gap-1">
            <button type="button" aria-label={t('planning.previous')} onClick={() => step(-1)} className="ab-press no-drag grid size-8 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"><Icon icon={ChevronLeft} size={16} /></button>
            <button type="button" aria-label={t('planning.next')} onClick={() => step(1)} className="ab-press no-drag grid size-8 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"><Icon icon={ChevronRight} size={16} /></button>
          </div>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.h2
              key={title}
              initial={{ opacity: 0, y: dir >= 0 ? 10 : -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: dir >= 0 ? -10 : 10 }}
              transition={{ duration: 0.2 }}
              className="min-w-[180px] text-title font-semibold text-fg first-letter:uppercase"
            >
              {title}
            </motion.h2>
          </AnimatePresence>
          <Button variant="outline" size="sm" onClick={goToday}>{t('library.today')}</Button>
          <span className="flex-1" />
          <label className="no-drag flex cursor-pointer items-center gap-2 text-ui text-muted">
            <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} className="accent-[var(--ab-primary)]" />
            {t('planning.showPaused')}
          </label>
          <div role="radiogroup" aria-label={t('planning.view')} className={SEGMENT_TRACK}>
            {(['month', 'week'] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cn(SEGMENT, SEGMENT_SIZE.md, mode === m ? 'text-fg' : 'text-muted hover:text-fg-2')}>
                {mode === m ? <SegmentChip /> : null}
                <span className="relative">{t(m === 'month' ? 'planning.month' : 'planning.week')}</span>
              </button>
            ))}
          </div>
        </div>

        {withRoutines.length > 1 ? (
          <div role="group" aria-label={t('library.bots')} className="flex shrink-0 gap-1.5 overflow-x-auto px-8 pb-3 [scrollbar-width:none]">
            {withRoutines.map((b, i) => (
              <button
                key={b.id}
                type="button"
                aria-pressed={only === b.id}
                onClick={() => setOnly((x) => (x === b.id ? null : b.id))}
                style={{ animationDelay: `${i * 30}ms` }}
                className={cn('ab-chip-in ab-press no-drag flex h-8 shrink-0 items-center gap-1.5 rounded-full ps-1 pe-3 text-ui font-medium', only === b.id ? 'bg-fg text-[var(--ab-content)]' : 'bg-surface-2 text-fg-2 hover:bg-[color-mix(in_srgb,var(--ab-fg)_9%,transparent)]')}
              >
                <BotAvatar bot={b} size={24} still />
                <span className="max-w-[10rem] truncate">{b.name}</span>
              </button>
            ))}
          </div>
        ) : null}

        {/* only the calendar scrolls; the month and the filters stay over it */}
        <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-16 [scrollbar-gutter:stable]">
          {!routines.length ? (
            <EmptyState icon={CalendarClock} title={t('planning.empty')} body={t('planning.emptyHint')} className="py-20" action={<Button variant="primary" icon={Plus} onClick={() => ui.openModal({ kind: 'routine' })}>{t('planning.new')}</Button>} />
          ) : (
            <div className="overflow-clip rounded-[18px] ab-edge bg-[color-mix(in_srgb,var(--ab-fg)_2%,transparent)]">
              {/* the days' names stay at the top while the weeks scroll */}
              <div className="sticky top-0 z-[2] grid grid-cols-7 border-b border-[var(--ab-hairline)] bg-[color-mix(in_srgb,var(--ab-fg)_2%,var(--ab-content))]">
                {weekdays.map((w, i) => <div key={i} className="px-3 py-2 text-note font-semibold tracking-wide text-muted uppercase">{w}</div>)}
              </div>
              <AnimatePresence mode="popLayout" initial={false} custom={dir}>
                <motion.div
                  key={`${mode}:${days[0]}`}
                  custom={dir}
                  initial={{ opacity: 0, x: dir * 40 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: dir * -40 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 38 }}
                  className={cn('grid grid-cols-7', mode === 'month' ? 'auto-rows-[minmax(112px,1fr)]' : 'auto-rows-[minmax(420px,1fr)]')}
                >
                  {days.map((d, i) => (
                    <DayCell
                      key={d}
                      day={d}
                      runs={byDay.get(dayKey(d))}
                      bots={botsById}
                      today={d === today}
                      past={d < today}
                      outside={mode === 'month' && new Date(d).getMonth() !== month}
                      picked={d === picked}
                      tall={mode === 'week'}
                      i={i}
                      onPick={() => setPicked(d)}
                    />
                  ))}
                </motion.div>
              </AnimatePresence>
            </div>
          )}
        </div>
      </div>
      {routines.length ? <DayAgenda day={picked} runs={byDay.get(dayKey(picked)) ?? runsByDay(shownRoutines, [picked]).get(dayKey(picked))} bots={botsById} /> : null}
    </div>
  );
}

function Chip({ bot, label, time, faded }: { bot: Bot | undefined; label: string; time: string; faded?: boolean }) {
  return (
    <span title={`${time} ${label}`} className={cn('flex min-w-0 items-center gap-1.5 rounded-[7px] px-1.5 py-[3px] text-[11.5px] leading-tight', faded && 'opacity-55')} style={{ background: `color-mix(in srgb, ${bot?.color ?? 'var(--ab-fg)'} 16%, transparent)` }}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: bot?.color ?? 'var(--ab-fg)' }} />
      <span className="shrink-0 font-semibold text-fg-2 tabular-nums">{time}</span>
      <span className="min-w-0 truncate text-fg">{label}</span>
    </span>
  );
}

function DayCell({ day, runs, bots, today, past, outside, picked, tall, i, onPick }: {
  day: number; runs: DayRuns | undefined; bots: Map<string, Bot>; today: boolean; past: boolean; outside: boolean; picked: boolean; tall: boolean; i: number; onPick: () => void;
}) {
  const t = useT();
  const max = tall ? 14 : 3;
  const all = [
    ...(runs?.collapsed ?? []).map((c) => ({ key: `c:${c.routine.id}`, bot: bots.get(c.routine.botId), label: c.routine.name, time: t('planning.times', { count: c.count }), at: c.first })),
    ...(runs?.runs ?? []).map((r) => ({ key: `${r.routine.id}:${r.at}`, bot: bots.get(r.routine.botId), label: r.routine.name, time: timeOf(r.at), at: r.at })),
  ].sort((a, b) => a.at - b.at);
  const extra = all.length - max;
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={picked}
      aria-label={new Date(day).toLocaleDateString(getLocale(), { weekday: 'long', day: 'numeric', month: 'long' })}
      style={{ animationDelay: `${Math.min(i, 41) * 6}ms` }}
      className={cn(
        'ab-fade-in group/day relative flex min-w-0 flex-col gap-1 border-e border-b border-[var(--ab-hairline)] p-1.5 text-start outline-none [&:nth-child(7n)]:border-e-0',
        picked ? 'bg-[color-mix(in_srgb,var(--ab-primary)_9%,transparent)]' : 'hover:bg-[color-mix(in_srgb,var(--ab-fg)_3.5%,transparent)]',
        outside && 'opacity-45',
        'focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]',
      )}
    >
      <span className={cn('grid size-7 place-items-center rounded-full text-ui font-semibold tabular-nums transition-transform group-hover/day:scale-110', today ? 'ab-pop-up bg-[var(--ab-primary)] text-[var(--ab-primary-fg)]' : past ? 'text-muted' : 'text-fg-2')}>
        {new Date(day).getDate()}
      </span>
      {all.slice(0, max).map((c) => <Chip key={c.key} bot={c.bot} label={c.label} time={c.time} faded={past && !today} />)}
      {extra > 0 ? <span className="px-1.5 text-[11px] font-semibold text-muted">{t('planning.more', { count: extra })}</span> : null}
    </button>
  );
}

/** The day picked: its runs in order, each with its bot, what it does, and Edit / Run now. */
function DayAgenda({ day, runs, bots }: { day: number; runs: DayRuns | undefined; bots: Map<string, Bot> }) {
  const t = useT();
  const items = [
    ...(runs?.collapsed ?? []).map((c) => ({ key: `c:${c.routine.id}`, routine: c.routine, time: t('planning.times', { count: c.count }), at: c.first })),
    ...(runs?.runs ?? []).map((r) => ({ key: `${r.routine.id}:${r.at}`, routine: r.routine, time: timeOf(r.at), at: r.at })),
  ].sort((a, b) => a.at - b.at);
  const runNow = async (r: Routine) => {
    const thread = await call('routines.runNow', { id: r.id }, { errorTitle: t('routines.error.run') });
    if (thread) void openThread(thread.id);
  };
  return (
    <aside className="flex w-[320px] shrink-0 flex-col border-s border-[var(--ab-hairline)]">
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={day} initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -8 }} transition={{ duration: 0.18 }} className="flex min-h-0 flex-1 flex-col">
          <div className="drag px-5 pt-10 pb-3">
            <p className="text-note font-semibold tracking-wide text-muted uppercase">{new Date(day).toLocaleDateString(getLocale(), { weekday: 'long' })}</p>
            <p className="font-display text-[26px] leading-tight font-semibold text-fg">{new Date(day).toLocaleDateString(getLocale(), { day: 'numeric', month: 'long' })}</p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
            {!items.length ? (
              <EmptyState icon={Calendar} title={t('planning.dayEmpty')} className="py-16" />
            ) : (
              <ol className="relative flex flex-col gap-2 ps-4 before:absolute before:start-[7px] before:top-2 before:bottom-2 before:w-px before:bg-[var(--ab-hairline)]">
                {items.map(({ key, routine: r, time }, i) => {
                  const bot = bots.get(r.botId);
                  return (
                    <li key={key} style={{ animationDelay: `${i * 40}ms` }} className="ab-tile-in relative">
                      <span aria-hidden className="absolute -start-[13px] top-4 size-2.5 rounded-full ring-4 ring-[var(--ab-content)]" style={{ background: bot?.color ?? 'var(--ab-fg)' }} />
                      <div className="group/run squircle rounded-[14px] bg-surface-2 p-3 transition-transform duration-200 hover:-translate-y-0.5 ab-edge">
                        <div className="flex items-center gap-2">
                          <span className="text-note font-semibold text-fg-2 tabular-nums">{time}</span>
                          {!r.enabled ? <span className="rounded-full bg-fg/10 px-1.5 text-[10.5px] font-semibold text-muted">{t('routines.row.paused')}</span> : null}
                        </div>
                        <p className="mt-1 text-copy font-semibold text-fg">{r.name}</p>
                        <p className="text-note text-muted">{cronToHuman(r.schedule)}</p>
                        {bot ? (
                          <div className="mt-2 flex min-w-0 items-center gap-1.5">
                            <BotAvatar bot={bot} size={20} still />
                            <span className="truncate text-ui font-medium text-fg-2">{bot.name}</span>
                            {bot.title ? <TitleTag title={bot.title} /> : null}
                          </div>
                        ) : null}
                        <div className="mt-2.5 flex gap-1.5">
                          <Button size="sm" variant="outline" icon={Pencil} onClick={() => { setState({ selectedBotId: r.botId }); ui.openModal({ kind: 'routine', routineId: r.id }); }}>{t('routines.row.edit')}</Button>
                          <Button size="sm" variant="ghost" icon={Play} onClick={() => void runNow(r)}>{t('planning.runNow')}</Button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </motion.div>
      </AnimatePresence>
    </aside>
  );
}
