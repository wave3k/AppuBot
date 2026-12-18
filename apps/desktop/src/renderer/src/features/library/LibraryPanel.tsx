// The side panel's Library tab (2026-12-18): the Library page in a column, for the bot beside the chat. Search, this
// bot's files or every bot's, kinds; a picture opens in the viewer (← → between them), any other file in its own app,
// and every tile can be dragged into the chat to attach it (features/library/dragFile.ts). Files from a folder dropped
// on the tab are added to the Library, like on the page.
import { useMemo, useRef, useState } from 'react';
import type { LibraryItem } from '@appubot/protocol';
import { fileKind, fileKindLabel, fileTitle } from '@appubot/chat-core';
import { Download, File as FileIcon, FileText, Music, Play, Search, Upload, X } from '../../components/ui/icons';
import { Button, EmptyState, Icon, Skeleton, Spinner, cn } from '../../components/ui';
import { SegmentChip } from '../../components/ui/Tabs';
import { toastCallError } from '../../lib/actions';
import { upload } from '../../lib/gateway';
import { downloadFile } from '../../lib/downloadFile';
import { openFile } from '../../lib/openFile';
import { selectSelectedBot, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { galleryProps, openGalleryAt } from '../chat/imageGallery';
import { useFileSrc } from '../cloud/remoteFiles';
import { startFileDrag } from './dragFile';
import { useLibrary } from './useLibrary';

type Kind = 'all' | 'image' | 'video' | 'file';
/** the chips' kinds: songs and recordings are files here (the panel is narrow) */
const kindOf = (mime: string): Exclude<Kind, 'all'> => (mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file');
const PAGE = 90;

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={on} onClick={onClick} className={cn('ab-pill squircle relative inline-flex h-6 items-center rounded-control-sm px-2 text-note font-medium whitespace-nowrap focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_35%,transparent)]', on ? 'text-fg' : 'text-muted hover:text-fg')}>
      {on ? <SegmentChip raised={false} /> : null}
      <span className="relative">{children}</span>
    </button>
  );
}

/** One file: a picture is itself, a clip its first frame, anything else an icon and its name. Dragged, it attaches. */
function PanelTile({ item }: { item: LibraryItem }) {
  const t = useT();
  const src = useFileSrc(item);
  const [broken, setBroken] = useState(false);
  const kind = kindOf(item.mimeType);
  const title = item.caption?.trim() || fileTitle(item);
  const picture = kind === 'image' && !!src && !broken;
  const press = (e: React.MouseEvent<HTMLElement>) => { if (picture) openGalleryAt(e); else openFile(item); };
  return (
    <div className="group/tile relative aspect-square overflow-hidden rounded-[14px] bg-surface-2" draggable onDragStart={(e) => startFileDrag(e, item)}>
      <button type="button" {...(picture ? galleryProps(src, title) : {})} onClick={press} aria-label={t(picture ? 'files.preview' : 'files.open', { name: title })} title={title} className={cn('absolute inset-0 block outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]', picture && 'cursor-zoom-in')}>
        {picture ? (
          <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} className="size-full object-cover" />
        ) : kind === 'video' && src ? (
          <>
            <video src={`${src}#t=0.1`} preload="metadata" muted playsInline className="size-full object-cover" />
            <span className="absolute inset-0 grid place-items-center"><span className="grid size-8 place-items-center rounded-full bg-black/45 text-white"><Icon icon={Play} size={14} /></span></span>
          </>
        ) : (
          <span className="flex size-full flex-col items-center justify-center gap-1 px-1.5 text-center">
            <Icon icon={fileKind(item) === 'audio' ? Music : fileKind(item) === 'page' ? FileText : FileIcon} size={20} className="text-muted" />
            <span className="line-clamp-2 max-w-full text-[10.5px] leading-tight break-all text-fg-2">{title}</span>
            <span className="text-[9.5px] font-semibold tracking-wide text-muted">{fileKindLabel(item)}</span>
          </span>
        )}
      </button>
      <button type="button" aria-label={t('files.download', { name: title })} title={t('files.download', { name: title })} onClick={() => void downloadFile(item)} className="absolute end-1.5 top-1.5 grid size-6 scale-90 place-items-center rounded-full bg-black/45 text-white opacity-0 backdrop-blur-sm transition-[opacity,transform] duration-150 group-hover/tile:scale-100 group-hover/tile:opacity-100 group-focus-within/tile:scale-100 group-focus-within/tile:opacity-100 hover:bg-black/65">
        <Icon icon={Download} size={12} />
      </button>
    </div>
  );
}

export function LibraryPanel() {
  const t = useT();
  const bot = useStore(selectSelectedBot);
  const { items, failed, outdated, reload } = useLibrary();
  const [scope, setScope] = useState<'bot' | 'all'>('bot');
  const [kind, setKind] = useState<Kind>('all');
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [adding, setAdding] = useState(0);
  const [dropping, setDropping] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  // this bot's files, unless it has none yet: then everyone's, rather than an empty tab
  const mine = useMemo(() => (bot ? (items ?? []).filter((it) => it.botId === bot.id).length : 0), [items, bot]);
  const only = scope === 'bot' && !!bot && mine > 0;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((it) =>
      (!only || it.botId === bot?.id)
      && (kind === 'all' || kindOf(it.mimeType) === kind)
      && (!q || it.name.toLowerCase().includes(q) || (it.caption ?? '').toLowerCase().includes(q)));
  }, [items, only, bot, kind, query]);

  const add = async (list: FileList | File[]) => {
    const all = [...list];
    if (!all.length) return;
    setAdding(all.length);
    try {
      for (const f of all) {
        try { await upload(f, f.name); } catch (e) { toastCallError(e, t('library.addFailed', { name: f.name })); }
        setAdding((n) => n - 1);
      }
    } finally {
      setAdding(0);
      reload();
    }
  };
  const hasFiles = (e: { dataTransfer: DataTransfer | null }) => [...(e.dataTransfer?.types ?? [])].includes('Files');

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragOver={(e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropping(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false); }}
      onDrop={(e) => { if (!hasFiles(e)) return; e.preventDefault(); setDropping(false); void add(e.dataTransfer.files); }}
    >
      <div className="flex shrink-0 flex-col gap-2 px-3.5 pb-2.5">
        <div className="flex items-center gap-2">
          <label className="ab-pill squircle no-drag flex h-8 min-w-0 flex-1 items-center gap-2 rounded-control bg-surface-2 px-3 text-muted focus-within:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_22%,transparent)]">
            <Icon icon={Search} size={15} />
            <input value={query} onChange={(e) => { setQuery(e.target.value); setShown(PAGE); }} placeholder={t('library.search')} aria-label={t('library.search')} className="min-w-0 flex-1 bg-transparent text-ui text-fg outline-none placeholder:text-muted/70" />
            {query ? <button type="button" aria-label={t('library.clearSearch')} onClick={() => setQuery('')} className="grid size-5 place-items-center rounded-full hover:bg-fg/10"><Icon icon={X} size={12} /></button> : null}
          </label>
          <Button size="icon-sm" variant="secondary" icon={adding ? undefined : Upload} disabled={adding > 0} aria-label={t('library.add')} title={t('library.add')} onClick={() => picker.current?.click()}>
            {adding ? <Spinner size={12} /> : null}
          </Button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { const l = e.target.files; if (l) void add(l); e.target.value = ''; }} />
        </div>
        <div role="tablist" className="no-drag flex flex-wrap items-center gap-y-1">
          {bot ? <>
            <Chip on={only} onClick={() => setScope('bot')}>{t('nav.panel.library.mine')}</Chip>
            <Chip on={!only} onClick={() => setScope('all')}>{t('nav.panel.library.all')}</Chip>
            <span aria-hidden className="mx-1.5 h-3.5 w-px bg-border-subtle" />
          </> : null}
          {([['all', t('library.kind.all')], ['image', t('library.kind.photos')], ['video', t('library.kind.videos')], ['file', t('library.kind.files')]] as [Kind, string][]).map(([k, label]) => (
            <Chip key={k} on={kind === k} onClick={() => { setKind(k); setShown(PAGE); }}>{label}</Chip>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-4">
        {items === null ? <Skeleton />
          : outdated ? <EmptyState icon={FileIcon} title={t('library.outdated')} body={t('library.outdatedHint')} />
          : failed ? <EmptyState icon={FileIcon} title={t('library.loadFailed')} action={<Button size="sm" variant="secondary" onClick={reload}>{t('library.retry')}</Button>} />
          : filtered.length === 0 ? <EmptyState icon={FileIcon} title={query || kind !== 'all' ? t('library.noMatch') : t('library.empty')} body={query || kind !== 'all' ? undefined : t('library.emptyHint')} />
          : (
            // one gallery for every picture of the tab (← → go round them)
            <div data-image-gallery>
              <ul className="grid grid-cols-3 gap-2">
                {filtered.slice(0, shown).map((it) => <li key={it.id} className="min-w-0"><PanelTile item={it} /></li>)}
              </ul>
              {shown < filtered.length ? <div className="flex justify-center pt-3"><Button size="sm" variant="ghost" onClick={() => setShown((n) => n + PAGE)}>{filtered.length - shown} +</Button></div> : null}
            </div>
          )}
      </div>
      {dropping ? (
        <div aria-hidden className="pointer-events-none absolute inset-2 z-30 grid place-items-center rounded-[18px] border-2 border-dashed border-[color-mix(in_srgb,var(--ab-fg)_30%,transparent)] bg-[color-mix(in_srgb,var(--ab-content)_80%,transparent)]">
          <span className="flex items-center gap-2 text-ui font-semibold text-fg"><Icon icon={Upload} size={18} />{t('library.dropHere')}</span>
        </div>
      ) : null}
    </div>
  );
}
