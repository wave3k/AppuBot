// The Journal (2026-12-11, proactive phase 2): what each proactive bot did when it woke by itself (stayed quiet, wrote,
// its tools were down) and what it keeps open to follow up, on one page. Hidden in the activity bar at first (under ⋯);
// the bots know it (open_in_app "journal", app_overview's guide).
import { useEffect, useState } from 'react';
import type { Bot, OpenLoop, ProactiveWake } from '@appubot/protocol';
import { ScrollText, X } from '../../components/ui/icons';
import { BotAvatar, EmptyState, Icon, cn } from '../../components/ui';
import { rpc } from '../../lib/gateway';
import { openThread } from '../../lib/actions';
import { ui, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { PAGE_LABEL } from '../../components/layout/PageHeader';

const MARK: Record<ProactiveWake['outcome'], string> = { quiet: '🤫', posted: '💬', tools: '🔌', failed: '⚠️' };

interface Wake extends ProactiveWake { bot: Bot }

export function JournalView() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const proactive = bots.filter((b) => b.proactive?.on);
  const key = proactive.map((b) => b.id).join(',');
  const [wakes, setWakes] = useState<Wake[] | null>(null);
  const [loops, setLoops] = useState<OpenLoop[]>([]);
  useEffect(() => {
    let live = true;
    void Promise.all(proactive.map(async (b) => {
      const [a, l] = await Promise.all([rpc('proactive.activity', { botId: b.id }).catch(() => ({ wakes: [] })), rpc('proactive.loops', { botId: b.id }).catch(() => ({ loops: [] }))]);
      return { b, wakes: a.wakes, loops: l.loops.filter((x) => x.status === 'open') };
    })).then((all) => {
      if (!live) return;
      setWakes(all.flatMap((x) => x.wakes.map((w) => ({ ...w, bot: x.b }))).sort((a, b) => b.at - a.at));
      setLoops(all.flatMap((x) => x.loops).sort((a, b) => a.nextCheckAt - b.nextCheckAt));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const drop = (id: string) => { setLoops((l) => l.filter((x) => x.id !== id)); void rpc('proactive.dropLoop', { id }).catch(() => undefined); };
  const when = (at: number) => new Date(at).toLocaleString([], new Date(at).toDateString() === new Date().toDateString() ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const botOf = (id: string) => bots.find((b) => b.id === id);

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-y-auto [scrollbar-gutter:stable]">
      <header className="shrink-0 px-8 pt-2 pb-4">
        <p className="ab-fade-up max-w-[620px] text-copy text-muted">{t('journal.subtitle')}</p>
      </header>
      {!proactive.length ? (
        <EmptyState icon={ScrollText} title={t('journal.none')} body={t('journal.noneHint')} className="py-24" />
      ) : (
        <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-8 px-8 pb-12 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <section className="flex min-w-0 flex-col">
            <h2 className={PAGE_LABEL}>{t('journal.wakes')}</h2>
            {wakes && !wakes.length ? <p className="px-2.5 py-2 text-copy text-muted">{t('journal.noWakes')}</p> : null}
            {(wakes ?? []).slice(0, 60).map((w) => (
              <button
                key={`${w.bot.id}:${w.at}`}
                type="button"
                onClick={() => void openThread(w.threadId)}
                className="squircle flex w-full min-w-0 items-start gap-3 rounded-row px-2.5 py-2 text-start hover:bg-[color-mix(in_srgb,var(--ab-fg)_4.5%,transparent)]"
              >
                <BotAvatar bot={w.bot} size={28} still />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5 text-ui">
                    <span className="truncate font-medium text-fg">{w.bot.name}</span>
                    <span className="shrink-0">{MARK[w.outcome]}</span>
                    <span className={cn('shrink-0', w.outcome === 'posted' ? 'text-fg-2' : 'text-muted')}>{t(`bots.panel.proactive.outcome.${w.outcome}`)}</span>
                    <span className="ms-auto shrink-0 text-note tabular-nums text-muted">{when(w.at)}</span>
                  </span>
                  {w.note ? <span className="line-clamp-2 text-note text-muted">{w.note}</span> : null}
                  {w.due.length ? <span className="truncate text-note text-muted/80">↳ {w.due.join(' · ')}</span> : null}
                </span>
              </button>
            ))}
          </section>
          <section className="flex min-w-0 flex-col">
            <h2 className={PAGE_LABEL}>{t('journal.open')}</h2>
            {!loops.length ? <p className="px-2.5 py-2 text-copy text-muted">{t('bots.panel.proactive.noLoops')}</p> : null}
            {loops.map((l) => {
              const b = botOf(l.botId);
              return (
                <div key={l.id} className="group/loop flex min-w-0 items-start gap-2.5 rounded-row px-2.5 py-2">
                  {b ? <BotAvatar bot={b} size={20} still className="mt-0.5" /> : null}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-ui text-fg">{l.what}</span>
                    <span className="text-note text-muted">{l.why ? `${l.why} · ` : ''}{t('journal.next', { time: when(l.nextCheckAt) })}{l.scheduled ? ' ⏰' : ''}</span>
                  </span>
                  <button type="button" aria-label={t('bots.panel.proactive.drop')} title={t('bots.panel.proactive.drop')} onClick={() => drop(l.id)} className="grid size-6 shrink-0 place-items-center rounded-full text-muted opacity-0 group-hover/loop:opacity-100 hover:bg-fg/10 focus-visible:opacity-100">
                    <Icon icon={X} size={13} />
                  </button>
                </div>
              );
            })}
          </section>
        </div>
      )}
    </div>
  );
}

/** opens the Journal (the bot panel's Proactive card links here) */
export const openJournal = (): void => ui.openPage('journal');
