import { useEffect, useMemo, useState } from 'react';
import type { Routine } from '@appubot/protocol';
import { Bell, CalendarClock, MessageSquare, MoreHorizontal, Pencil, Play, Plus, Trash2 } from '../../components/ui/icons';
import { Button, EmptyState, Icon, Menu, Skeleton, Switch, cn } from '../../components/ui';
import { PanelHeader, ROW_HOVER } from '../../components/layout/PanelChrome';
import { call, confirm, openThread } from '../../lib/actions';
import { optimisticCall } from '../../lib/optimistic';
import { cronToHuman, timeAgo, timeUntil } from '@appubot/chat-core';
import { useNow } from '../../lib/hooks';
import { byId, getState, pushToast, selectSelectedBot, setState, ui, upsertBy, useStore } from '../../lib/store';
import { activeComputer } from '../../lib/gateway';
import { remember } from '../../lib/remembered';
import { t, useT } from '../../lib/i18n';

const EXAMPLES = ['routines.example.email', 'routines.example.receipts', 'routines.example.build'] as const;

export async function runRoutineNow(r: Routine): Promise<void> {
  const thread = await call('routines.runNow', { id: r.id }, { errorTitle: t('routines.error.run') });
  if (!thread) return;
  setState((s) => ({ threads: upsertBy(s.threads, thread, byId) }));
  pushToast({ title: t('routines.running', { name: r.name }), level: 'info', threadId: thread.id });
  await openThread(thread.id);
}

function RoutineRow({ r, now }: { r: Routine; now: number }) {
  const t = useT();
  const toggle = (enabled: boolean) => {
    void optimisticCall('routines.update', { id: r.id, patch: { enabled } }, [{ kind: 'patch', coll: 'routines', id: r.id, fields: { enabled } }], {
      errorTitle: t('routines.error.update'), answered: (x) => ({ coll: 'routines', entity: x }),
    });
  };

  const remove = () =>
    confirm({
      title: t('routines.delete.title', { name: r.name }),
      body: t('routines.delete.body'),
      confirmLabel: t('routines.delete.confirm'),
      danger: true,
      onConfirm: () => {
        void optimisticCall('routines.delete', { id: r.id }, [{ kind: 'remove', coll: 'routines', id: r.id }], { errorTitle: t('routines.error.delete') });
      },
    });

  const last = timeAgo(r.lastRunAt, now);
  // a time under a week old reads « 3h ago »; older ones are a date (the units are translated, so ask by age, not by shape)
  const lastLabel = !last ? t('routines.row.never') : last === t('shared.time.now') ? t('routines.row.justNow') : now - r.lastRunAt! < 6.5 * 86_400_000 ? t('routines.row.ago', { time: last }) : last;

  return (
    <div className={cn('group/row flex items-start gap-2.5 rounded-row px-2 py-2', ROW_HOVER)}>
      <button
        type="button"
        onClick={() => ui.openModal({ kind: 'routine', routineId: r.id })}
        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-row text-start outline-none focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]"
      >
        <span className={cn('ab-pill mt-px flex size-7 shrink-0 items-center justify-center rounded-[8px]', r.enabled ? 'bg-surface-2 text-fg-2' : 'bg-surface-2 text-muted')}>
          <Icon icon={r.deliverTo === 'notify' ? Bell : CalendarClock} size={15} />
        </span>
        <span className={cn('min-w-0 flex-1', !r.enabled && 'opacity-60')}>
          <span className="block truncate text-copy font-medium text-fg">{r.name}</span>
          <span className="block truncate text-note text-fg-2">{cronToHuman(r.schedule)}</span>
          <span className="mt-0.5 block truncate text-note text-muted">
            {r.enabled ? t('routines.row.next', { time: timeUntil(r.nextRunAt, now) }) : t('routines.row.paused')} · {t('routines.row.last', { time: lastLabel })} · {r.deliverTo === 'notify' ? t('routines.row.notifies') : t('routines.row.staysInChat')}
          </span>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
        <Switch checked={r.enabled} onChange={(v) => toggle(v)} label={r.enabled ? t('routines.row.pause', { name: r.name }) : t('routines.row.resume', { name: r.name })} />
        <Menu
          trigger={(p) => (
            <Button
              variant="ghost" size="icon-xs" icon={MoreHorizontal} aria-label={t('routines.row.options', { name: r.name })} aria-haspopup="menu"
              aria-expanded={p['aria-expanded']} onClick={p.onClick} className="ms-1"
            />
          )}
          items={[
            { label: t('routines.row.runNow'), icon: Play, onSelect: () => void runRoutineNow(r) },
            { label: t('routines.row.edit'), icon: Pencil, onSelect: () => ui.openModal({ kind: 'routine', routineId: r.id }) },
            ...(r.lastThreadId ? [{ label: t('routines.row.openInChat'), icon: MessageSquare, onSelect: () => void openThread(r.lastThreadId!) }] : []),
            'separator',
            { label: t('common.delete'), icon: Trash2, danger: true, onSelect: remove },
          ]}
        />
      </div>
    </div>
  );
}

/** Scheduled prompts for the selected bot. */
export function RoutinesPanel() {
  const t = useT();
  const bot = useStore(selectSelectedBot);
  const all = useStore((s) => s.routines);
  /** the list was answered since the tab opened: until then an empty one is not news yet */
  const [answered, setAnswered] = useState(false);
  const now = useNow(30_000);
  // read on this computer before: the kept list shows at once, and an empty one says so while the computer can't be
  // asked (a cloud computer asleep)
  const readBefore = useStore((s) => !!s.remembered['loaded:routines']);
  // the computer on screen's connection: the list is read once it is up (again after it comes back)
  const connected = useStore((s) => s.conn === 'connected');

  useEffect(() => {
    if (!connected) return;
    let alive = true;
    const from = activeComputer();
    void call('routines.list', {}, { errorTitle: t('routines.error.load') }).then((list) => {
      if (!alive) return;
      if (list) { setState({ routines: list }); remember('loaded:routines', true, from); }
      // a read the connection cut off is asked again once it is back
      if (list || getState().conn === 'connected') setAnswered(true);
    });
    return () => { alive = false; };
  }, [connected]);

  const routines = useMemo(
    () => all.filter((r) => r.botId === bot?.id).sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity)),
    [all, bot?.id],
  );

  if (!bot) {
    return (
      <div className="flex h-full flex-col">
        <EmptyState icon={CalendarClock} title={t('routines.noBot')} body={t('routines.noBot.body')} className="flex-1" />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <PanelHeader
        actions={routines.length > 0 ? <Button variant="secondary" size="sm" icon={Plus} onClick={() => ui.openModal({ kind: 'routine' })}>{t('routines.newShort')}</Button> : null}
      />
      <div className="flex-1 overflow-y-auto px-2.5 pb-4">
        {routines.length === 0 ? (
          !answered && (connected || !readBefore) ? (
            <Skeleton />
          ) : (
            <EmptyState
              icon={CalendarClock}
              title={t('routines.empty')}
              body={
                <div className="flex flex-col gap-3">
                  <span>{t('routines.empty.body')}</span>
                  <ul className="flex flex-col gap-1 text-start">
                    {EXAMPLES.map((ex) => (
                      <li key={ex} className="rounded-card px-3 py-2 text-note text-fg-2 shadow-[inset_0_0_0_.5px_var(--ab-hairline)]">{t(ex)}</li>
                    ))}
                  </ul>
                </div>
              }
              action={<Button size="sm" variant="primary" icon={Plus} onClick={() => ui.openModal({ kind: 'routine' })}>{t('routines.new')}</Button>}
            />
          )
        ) : (
          <ul className="flex flex-col gap-px">
            {routines.map((r) => (
              <li key={r.id}><RoutineRow r={r} now={now} /></li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
