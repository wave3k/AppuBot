// Settings › Trash: the bots and chats deleted on this computer, each to be put back or deleted for good (core
// `TrashService` keeps them 30 days).
import { intlLocale, threadTitle } from '@appubot/chat-core';
import type { TrashItem } from '@appubot/protocol';
import { Button, Icon, cn } from '../../../components/ui';
import { Bot, Chats, Trash2 } from '../../../components/ui/icons';
import { call } from '../../../lib/actions';
import { useT } from '../../../lib/i18n';
import { useRemembered } from '../../../lib/remembered';
import { rpc } from '../../../lib/gateway';
import { ui } from '../../../lib/store';
import { SETTINGS_ROW, SETTINGS_ROW_DESCRIPTION, SETTINGS_ROW_TITLE, SectionLoading, SettingsEmptyState, SettingsGroup } from './shared';

const day = (at: number): string => new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'long' }).format(at);

export function TrashSection() {
  const t = useT();
  const { data, failed, reload } = useRemembered<{ items: TrashItem[] }>('trash', () => rpc('trash.list').catch(() => undefined));

  if (!data) return failed ? null : <SectionLoading />;
  if (!data.items.length) return <SettingsEmptyState>{t('trash.empty')}</SettingsEmptyState>;

  const nameOf = (x: TrashItem) => (x.kind === 'bot' ? x.name : threadTitle({ title: x.name }));
  const restore = async (x: TrashItem) => {
    await call('trash.restore', { id: x.id }, { errorTitle: t('trash.error.restore', { name: nameOf(x) }) });
    reload();
  };
  const purge = async (id?: string) => {
    await call('trash.purge', id ? { id } : {}, { errorTitle: t('trash.error.purge') });
    reload();
  };
  const askPurge = (x?: TrashItem) => ui.openModal({
    kind: 'confirm', danger: true, confirmLabel: t('trash.deleteForever'),
    title: x ? t('trash.confirm.title', { name: nameOf(x) }) : t('trash.confirmEmpty.title'),
    body: t('trash.confirm.body'),
    onConfirm: () => purge(x?.id),
  });

  return (
    <>
    <SettingsGroup>
      {data.items.map((x) => (
        <div key={x.id} className={cn(SETTINGS_ROW, 'flex items-center gap-3')}>
          <Icon icon={x.kind === 'bot' ? Bot : Chats} size={16} className="shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <div className={`${SETTINGS_ROW_TITLE} truncate`}>{nameOf(x)}</div>
            <div className={SETTINGS_ROW_DESCRIPTION}>
              {x.kind === 'bot' ? t('trash.bot', { count: x.chats }) : t('trash.chat', { name: x.botName })}
              <br />
              {t('trash.dates', { when: day(x.deletedAt), date: day(x.expiresAt) })}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
            <Button size="xs" variant="secondary" onClick={() => void restore(x)}>{t('trash.restore')}</Button>
            <Button size="xs" variant="ghost" onClick={() => askPurge(x)}>{t('trash.deleteForever')}</Button>
          </div>
        </div>
      ))}
    </SettingsGroup>
    <div className="mt-3 flex justify-end"><Button size="xs" variant="ghost" icon={Trash2} onClick={() => askPurge()}>{t('trash.emptyAll')}</Button></div>
    </>
  );
}
