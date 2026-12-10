/**
 * A routine the bot touched in its turn (2026-12-05: "a nice card when an agent mentions or changes a routine"): its
 * `list_routines`, `create_routine`, `update_routine` and `delete_routine` calls each bring a card under the reply with
 * the routine as it is now: its bot, name, when it runs and its next run, what it will send, on or paused, and Edit /
 * Run now / Planning. Read from the tool calls the turn kept (any agent's shape: the id or name is looked for in the
 * call's input) and from the routines this computer has, so nothing new crosses the wire.
 */
import { memo, useEffect, useMemo, useState } from 'react';
import { Cron } from 'croner';
import type { Message, Routine } from '@appubot/protocol';
import { bridgeTool, cronToHuman, getLocale } from '@appubot/chat-core';
import { Calendar, CalendarClock, Pencil, Play, Trash2 } from '../../components/ui/icons';
import { BotAvatar, Button, Icon, cn } from '../../components/ui';
import { call } from '../../lib/actions';
import { setState, ui, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';

const TOOLS = new Set(['list_routines', 'create_routine', 'update_routine', 'delete_routine']);
const SHOWN = 6;

/** the first string under any of `keys`, however deep the agent nested its input */
function find(raw: unknown, keys: string[], depth = 0): string | undefined {
  if (!raw || typeof raw !== 'object' || depth > 4) return undefined;
  const o = raw as Record<string, unknown>;
  for (const k of keys) if (typeof o[k] === 'string' && (o[k] as string).trim()) return (o[k] as string).trim();
  for (const v of Object.values(o)) { const got = find(v, keys, depth + 1); if (got) return got; }
  return undefined;
}

interface Touch { tool: string; id?: string; name?: string; botId?: string }

function touches(msg: Message): Touch[] {
  const out: Touch[] = [];
  for (const p of msg.parts) {
    if (p.type !== 'tool_call' || p.status !== 'completed') continue;
    const tool = bridgeTool(p.title);
    if (!tool || !TOOLS.has(tool)) continue;
    const input = p.rawInput;
    out.push({ tool, id: find(input, ['id', 'routineId', 'routine_id']), name: find(input, ['name']), botId: find(input, ['botId', 'bot_id']) });
  }
  return out;
}

const nextRun = (r: Routine): number | undefined => {
  if (!r.enabled) return undefined;
  if (r.nextRunAt && r.nextRunAt > Date.now()) return r.nextRunAt;
  try { const job = new Cron(r.schedule, { paused: true }); const n = job.nextRun(); job.stop(); return n?.getTime(); } catch { return undefined; }
};

function when(ts: number): string {
  const d = new Date(ts), now = new Date();
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86_400_000);
  const time = d.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
  const rtf = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' });
  return diff >= 0 && diff <= 1 ? `${rtf.format(diff, 'day')} · ${time}` : `${d.toLocaleDateString(getLocale(), { weekday: 'short', day: 'numeric', month: 'short' })} · ${time}`;
}

/** a routine's next run as a ticket's stub: the time large, the day under it */
function Stub({ ts }: { ts?: number }) {
  if (!ts) return null;
  const d = new Date(ts);
  const time = d.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
  const day = when(ts).split(' · ')[0] ?? '';
  return (
    <span className="flex shrink-0 flex-col items-center justify-center rounded-[12px] bg-[color-mix(in_srgb,var(--rc)_16%,transparent)] px-2.5 py-1.5 text-[var(--rc)]">
      <span className="text-[17px] leading-5 font-semibold tabular-nums">{time}</span>
      <span className="max-w-20 truncate text-[10.5px] leading-3 font-medium uppercase tracking-wide opacity-80">{day}</span>
    </span>
  );
}

/**
 * One routine as a ticket (2026-12-10, the owner: "no more coloured bar on the left, each card its own look"): its
 * name and schedule over a tinted band in its bot's colour, the next run as the stub on the right, a perforated line,
 * then what it will do and its buttons.
 */
function Card({ r, gone, i }: { r: Routine | { name: string; botId?: string }; gone?: boolean; i: number }) {
  const t = useT();
  const bot = useStore((s) => s.bots.find((b) => b.id === r.botId));
  const full = 'id' in r ? r : null;
  const next = full ? nextRun(full) : undefined;
  const [ran, setRan] = useState(false);
  const runNow = async () => { if (!full) return; const done = await call('routines.runNow', { id: full.id }, { errorTitle: t('routines.error.run') }); if (done) setRan(true); };
  return (
    <div
      style={{ animationDelay: `${i * 50}ms`, ['--rc' as string]: bot?.color ?? 'var(--ab-accent)' }}
      className={cn('ab-tile-in squircle relative flex w-full max-w-[min(460px,100%)] min-w-0 flex-col overflow-hidden rounded-[20px] bg-surface-2 ab-edge', gone && 'opacity-70')}
    >
      {/* the band: a wash of the bot's colour fading down */}
      <div className="flex min-w-0 items-center gap-3 bg-[linear-gradient(180deg,color-mix(in_srgb,var(--rc)_14%,transparent),transparent)] px-3.5 pt-3.5 pb-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--rc)] text-white shadow-[0_2px_8px_color-mix(in_srgb,var(--rc)_45%,transparent)]">
          <Icon icon={gone ? Trash2 : CalendarClock} size={17} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn('truncate text-copy font-semibold text-fg', gone && 'line-through')}>{r.name}</span>
          <span className="flex min-w-0 items-center gap-1.5 text-note text-muted">
            {full ? <span className={cn('size-1.5 shrink-0 rounded-full', full.enabled ? 'bg-[var(--ab-success,#22c55e)]' : 'bg-fg/30')} title={full.enabled ? t('routineCard.on') : t('routineCard.paused')} /> : null}
            <span className="truncate">{gone ? t('routineCard.deleted') : full ? `${cronToHuman(full.schedule)}${full.enabled ? '' : ` · ${t('routineCard.paused')}`}` : ''}</span>
          </span>
        </span>
        {full ? <Stub ts={next} /> : null}
      </div>
      {full ? (
        <>
          {/* the perforation: a dashed line between two notches cut in the card's sides */}
          <div aria-hidden className="relative h-0">
            <span className="absolute -start-2 -top-2 size-4 rounded-full bg-[var(--ab-content)]" />
            <span className="absolute -end-2 -top-2 size-4 rounded-full bg-[var(--ab-content)]" />
            <span className="absolute inset-x-4 top-0 border-t border-dashed border-[color-mix(in_srgb,var(--ab-fg)_16%,transparent)]" />
          </div>
          <div className="flex min-w-0 flex-col gap-2.5 px-3.5 pt-3 pb-3">
            <p className="line-clamp-2 text-ui break-words text-fg-2 [overflow-wrap:anywhere]">{full.prompt}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {bot ? <span className="me-auto flex min-w-0 items-center gap-1.5 text-note text-muted"><BotAvatar bot={bot} size={16} still />{bot.name}</span> : null}
              <Button size="xs" variant="ghost" icon={Calendar} onClick={() => ui.openPage('planning')}>{t('nav.page.planning')}</Button>
              <Button size="xs" variant="ghost" icon={Play} disabled={ran} onClick={() => void runNow()}>{ran ? t('routineCard.started') : t('planning.runNow')}</Button>
              <Button size="xs" variant="outline" icon={Pencil} onClick={() => { setState({ selectedBotId: full.botId }); ui.openModal({ kind: 'routine', routineId: full.id }); }}>{t('routines.row.edit')}</Button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

export const RoutineCards = memo(function RoutineCards({ msg, botId, className }: { msg: Message; botId?: string; className?: string }) {
  const t = useT();
  const list = useMemo(() => touches(msg), [msg.parts]); // eslint-disable-line react-hooks/exhaustive-deps
  const routines = useStore((s) => s.routines);
  const conn = useStore((s) => s.conn);
  // the store may hold one bot's routines only (the side panel's): every one is read once when a card needs it
  const [asked, setAsked] = useState(false);
  const cards = useMemo(() => {
    const out: { key: string; r: Routine | { name: string; botId?: string }; gone?: boolean }[] = [];
    const seen = new Set<string>();
    const add = (r: Routine) => { if (!seen.has(r.id)) { seen.add(r.id); out.push({ key: r.id, r }); } };
    for (const x of list) {
      const owner = x.botId ?? botId;
      if (x.tool === 'list_routines') { routines.filter((r) => r.botId === owner).forEach(add); continue; }
      const byId = x.id ? routines.find((r) => r.id === x.id) : undefined;
      const byName = !byId && x.name ? [...routines].filter((r) => r.name === x.name && (!owner || r.botId === owner)).sort((a, b) => b.createdAt - a.createdAt)[0] : undefined;
      const found = byId ?? byName;
      if (found) add(found);
      else if (x.tool === 'delete_routine' && (x.name || x.id)) out.push({ key: `gone:${x.id ?? x.name}`, r: { name: x.name ?? x.id!, botId: owner }, gone: true });
    }
    return out;
  }, [list, routines, botId]);
  const missing = list.some((x) => x.tool !== 'delete_routine') && cards.filter((c) => !c.gone).length === 0;
  useEffect(() => {
    if (!missing || asked || conn !== 'connected') return;
    setAsked(true);
    void call('routines.list', {}).then((all) => { if (all) setState({ routines: all }); });
  }, [missing, asked, conn]);
  if (!cards.length) return null;
  return (
    <div className={cn('flex w-full min-w-0 flex-col gap-2', className)}>
      {cards.slice(0, SHOWN).map((c, i) => <Card key={c.key} r={c.r} gone={c.gone} i={i} />)}
      {cards.length > SHOWN ? <button type="button" onClick={() => ui.openPage('planning')} className="self-start text-note text-muted hover:text-fg">+{cards.length - SHOWN} · {t('nav.page.planning')}</button> : null}
    </div>
  );
});
