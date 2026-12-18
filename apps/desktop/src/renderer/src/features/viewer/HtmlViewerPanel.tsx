// The side panel's HTML viewer tab (2026-12-18): the pages the bot built (its HTML files), the newest open, live, in the
// panel itself, so a page can be watched while the chat goes on beside it. Pick another from the row of names, reload it,
// or open it in the app's own viewer. A page runs as everywhere else (features/chat/PagePart.tsx: scripts only, no way
// into the window).
import { useEffect, useMemo, useState } from 'react';
import { fileKind, fileTitle } from '@appubot/chat-core';
import { ExternalLink, FileText, RotateCw } from '../../components/ui/icons';
import { Button, EmptyState, Skeleton, Tooltip, cn } from '../../components/ui';
import { openFile } from '../../lib/openFile';
import { selectSelectedBot, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { PageViewerBody } from '../chat/PagePart';
import { useLibrary } from '../library/useLibrary';

export function HtmlViewerPanel() {
  const t = useT();
  const bot = useStore(selectSelectedBot);
  const { items } = useLibrary();
  const pages = useMemo(
    () => (items ?? []).filter((f) => fileKind(f) === 'page' && (!bot || f.botId === bot.id)).sort((a, b) => b.createdAt - a.createdAt),
    [items, bot],
  );
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  // another bot's chat: its newest page
  useEffect(() => { setPickedId(null); }, [bot?.id]);
  const page = pages.find((p) => p.id === pickedId) ?? pages[0];

  if (items === null) return <div className="px-3.5"><Skeleton /></div>;
  if (!page) return <EmptyState icon={FileText} title={t('viewer.emptyTitle')} body={t('viewer.emptyBody')} />;
  const title = fileTitle(page);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 px-3.5 pb-2.5">
        <div role="tablist" aria-label={t('nav.panel.viewer')} className="no-drag flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none]">
          {pages.slice(0, 12).map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={p.id === page.id} onClick={() => setPickedId(p.id)} title={fileTitle(p)} className={cn('ab-pill squircle h-6 max-w-[150px] shrink-0 truncate rounded-control-sm px-2 text-note font-medium', p.id === page.id ? 'bg-surface-3 text-fg' : 'text-muted hover:text-fg')}>
              {fileTitle(p)}
            </button>
          ))}
        </div>
        <Tooltip label={t('viewer.reload')}>
          <Button size="icon-sm" variant="ghost" icon={RotateCw} aria-label={t('viewer.reload')} onClick={() => setReloads((n) => n + 1)} />
        </Tooltip>
        <Tooltip label={t('files.open', { name: title })}>
          <Button size="icon-sm" variant="ghost" icon={ExternalLink} aria-label={t('files.open', { name: title })} onClick={() => openFile(page)} />
        </Tooltip>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <PageViewerBody key={`${page.id}:${reloads}`} file={page} title={title} />
      </div>
    </div>
  );
}
