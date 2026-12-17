/**
 * The Library (the activity bar's second page, 2026-12-05): every file shared in the chats (pictures and clips as
 * pictures, documents and audio as cards since the same day), the ones you
 * attached and the ones the bots sent (`files.library`), newest first, a day at a time. Filters on top: who shared it,
 * which bots, when, photos or clips, and a search through names and captions. Each day opens on a big tile, then a
 * grid of square ones; a picture opens the gallery (every picture on the page, ← → between them), a clip opens in its
 * app, and a tile's corner goes to the chat it came from.
 *
 * Light on purpose: tiles come a page at a time as you scroll (`PAGE`), each picture is the browser's own lazy
 * `<img>`, a day's section that is off screen isn't laid out (`content-visibility`), and the tiles' entrance is CSS.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bot, LibraryItem } from '@appubot/protocol';
import { getLocale } from '@appubot/chat-core';
import { Album, Download, FileText, MessageCircle, Music, Play, Search, Upload, User, X } from '../../components/ui/icons';
import { BotAvatar, Button, EmptyState, Icon, Spinner, cn } from '../../components/ui';
import { SEGMENT, SEGMENT_SIZE, SEGMENT_TRACK, SegmentChip } from '../../components/ui/Tabs';
import { PAGE_SUBTITLE, PageBar } from '../../components/layout/PageHeader';
import { openThread, toastCallError } from '../../lib/actions';
import { rpc, upload } from '../../lib/gateway';
import { downloadFile } from '../../lib/downloadFile';
import { openFile } from '../../lib/openFile';
import { useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { galleryProps, openGalleryAt } from '../chat/imageGallery';
import { useFileSrc } from '../cloud/remoteFiles';

type From = 'all' | 'you' | 'bot';
type Kind = 'all' | 'image' | 'video' | 'audio' | 'file';

/** what kind of file it is, for the filter and its tile */
const kindOf = (mime: string): Exclude<Kind, 'all'> => (mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'file');
const sizeText = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);
type When = 'all' | 'today' | 'week' | 'month' | 'year';

const PAGE = 120;
const DAY = 86_400_000;

function startOfDay(ts: number): number { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }

function since(when: When, now: number): number {
  switch (when) {
    case 'today': return startOfDay(now);
    case 'week': return now - 7 * DAY;
    case 'month': return now - 30 * DAY;
    case 'year': { const d = new Date(now); return new Date(d.getFullYear(), 0, 1).getTime(); }
    default: return 0;
  }
}

/** a day's heading: Today, Yesterday, else its date (the weekday too within the week) */
function dayLabel(day: number, t: ReturnType<typeof useT>, now: number): string {
  const today = startOfDay(now);
  if (day === today) return t('library.today');
  if (day === today - DAY) return t('library.yesterday');
  const d = new Date(day);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(getLocale(), today - day < 7 * DAY
    ? { weekday: 'long', day: 'numeric', month: 'long' }
    : { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
}

function useLibrary(): { items: LibraryItem[] | null; failed: boolean; outdated: boolean; reload: () => void } {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  // a computer on a version from before the Library (a VPS not updated yet) doesn't know `files.library`
  const [outdated, setOutdated] = useState(false);
  // a file sent or attached while the page is open (`file.created`) brings the list up to date
  const latest = useStore((s) => s.files[0]?.id);
  const conn = useStore((s) => s.conn);
  const load = () => {
    rpc('files.library', { limit: 2000, all: true }).then((list) => { setItems(list); setFailed(false); setOutdated(false); }, (e: unknown) => {
      const unknown = (e as { code?: string } | null)?.code === 'unknown_method' || /Unknown method/.test(String((e as Error)?.message ?? e));
      setOutdated(unknown);
      setFailed(!unknown);
      setItems((x) => x ?? []);
    });
  };
  useEffect(() => { if (conn === 'connected') load(); }, [latest, conn]); // eslint-disable-line react-hooks/exhaustive-deps
  return { items, failed, outdated, reload: load };
}

export function LibraryView() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const { items, failed, outdated, reload } = useLibrary();
  const [from, setFrom] = useState<From>('all');
  const [kind, setKind] = useState<Kind>('all');
  const [when, setWhen] = useState<When>('all');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const now = useMemo(() => Date.now(), [items]); // eslint-disable-line react-hooks/exhaustive-deps

  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  // the bots that shared something, most pictures first
  const botChips = useMemo(() => {
    const n = new Map<string, number>();
    for (const it of items ?? []) if (it.botId) n.set(it.botId, (n.get(it.botId) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => botsById.get(id)).filter((b): b is Bot => !!b);
  }, [items, botsById]);

  const filtered = useMemo(() => {
    const after = since(when, now);
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((it) =>
      (from === 'all' || it.from === from)
      && (kind === 'all' || kindOf(it.mimeType) === kind)
      && it.createdAt >= after
      && (!picked.size || (it.botId && picked.has(it.botId)))
      && (!q || it.name.toLowerCase().includes(q) || (it.caption ?? '').toLowerCase().includes(q)));
  }, [items, from, kind, when, picked, query, now]);
  // filters changed: back to the first page of tiles
  useEffect(() => setShown(PAGE), [from, kind, when, picked, query]);

  const days = useMemo(() => {
    const out: { day: number; items: LibraryItem[] }[] = [];
    for (const it of filtered.slice(0, shown)) {
      const day = startOfDay(it.createdAt);
      const last = out[out.length - 1];
      if (last?.day === day) last.items.push(it);
      else out.push({ day, items: [it] });
    }
    return out;
  }, [filtered, shown]);

  // the next page of tiles a little before the bottom comes into view
  const more = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = more.current;
    if (!el || shown >= filtered.length) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setShown((n) => n + PAGE); }, { rootMargin: '900px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [shown, filtered.length]);

  const filtering = from !== 'all' || kind !== 'all' || when !== 'all' || picked.size > 0 || !!query.trim();
  const clear = () => { setFrom('all'); setKind('all'); setWhen('all'); setPicked(new Set()); setQuery(''); };
  const flip = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // files added straight to the Library (2026-12-13): the button, or dropped anywhere on the page
  const picker = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(0);
  const [dropping, setDropping] = useState(false);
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
      className="relative flex min-w-0 flex-1 flex-col"
      onDragOver={(e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropping(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false); }}
      onDrop={(e) => { if (!hasFiles(e)) return; e.preventDefault(); setDropping(false); void add(e.dataTransfer.files); }}
    >
      {/* the subtitle and the count in the page's bar, and Add at its end */}
      <PageBar>
        {items?.length ? <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-note font-semibold text-muted tabular-nums">{items.length}</span> : null}
        <p className={cn(PAGE_SUBTITLE, 'flex-1')}>{t('library.subtitle')}</p>
        <Button size="sm" variant="primary" icon={adding ? undefined : Upload} disabled={adding > 0} onClick={() => picker.current?.click()}>
          {adding ? <><Spinner size={12} />{t('library.adding', { count: adding })}</> : t('library.add')}
        </Button>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { const l = e.target.files; if (l) void add(l); e.target.value = ''; }} />
      </PageBar>
      {dropping ? (
        <div aria-hidden className="pointer-events-none absolute inset-3 z-30 grid place-items-center rounded-[20px] border-2 border-dashed border-[color-mix(in_srgb,var(--ab-fg)_30%,transparent)] bg-[color-mix(in_srgb,var(--ab-content)_80%,transparent)]">
          <span className="flex items-center gap-2 text-lead font-semibold text-fg"><Icon icon={Upload} size={20} />{t('library.dropHere')}</span>
        </div>
      ) : null}

      {/* the filters, over the tiles: only the tiles scroll */}
      <div className="flex shrink-0 flex-col gap-2.5 px-8 pt-1 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="ab-pill squircle no-drag flex h-8 min-w-[220px] flex-1 items-center gap-2 rounded-control bg-surface-2 px-3 text-muted focus-within:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_22%,transparent)] sm:max-w-[320px]">
              <Icon icon={Search} size={15} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('library.search')} aria-label={t('library.search')} className="min-w-0 flex-1 bg-transparent text-ui text-fg outline-none placeholder:text-muted/70" />
              {query ? <button type="button" aria-label={t('library.clearSearch')} onClick={() => setQuery('')} className="grid size-5 place-items-center rounded-full hover:bg-fg/10"><Icon icon={X} size={12} /></button> : null}
            </label>
            <Segments value={from} onChange={setFrom} items={[['all', t('library.from.all')], ['you', t('library.from.you')], ['bot', t('library.from.bots')]]} label={t('library.from.label')} />
            <Segments value={kind} onChange={setKind} items={[['all', t('library.kind.all')], ['image', t('library.kind.photos')], ['video', t('library.kind.videos')], ['audio', t('library.kind.audio')], ['file', t('library.kind.files')]]} label={t('library.kind.label')} />
            <Segments value={when} onChange={setWhen} items={[['all', t('library.when.all')], ['today', t('library.today')], ['week', t('library.when.week')], ['month', t('library.when.month')], ['year', t('library.when.year')]]} label={t('library.when.label')} />
            {filtering ? <button type="button" onClick={clear} className="ab-pop-up no-drag h-8 rounded-full px-3 text-ui font-medium text-muted hover:bg-surface-2 hover:text-fg">{t('library.clear')}</button> : null}
          </div>
          {botChips.length > 1 ? (
            <div role="group" aria-label={t('library.bots')} className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]">
              {botChips.map((b, i) => {
                const on = picked.has(b.id);
                return (
                  <button
                    key={b.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => flip(b.id)}
                    style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }}
                    className={cn(
                      'ab-chip-in ab-press no-drag squircle flex h-8 shrink-0 items-center gap-1.5 rounded-full ps-1 pe-3 text-ui font-medium',
                      on ? 'bg-fg text-[var(--ab-content)]' : 'bg-surface-2 text-fg-2 hover:bg-[color-mix(in_srgb,var(--ab-fg)_9%,transparent)]',
                    )}
                  >
                    <BotAvatar bot={b} size={24} still />
                    <span className="max-w-[10rem] truncate">{b.name}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div data-image-gallery className="px-8 pt-1 pb-24">
          {items === null ? (
            <div className="flex justify-center py-24"><Spinner size={16} className="text-muted" /></div>
          ) : outdated ? (
            <EmptyState icon={Album} title={t('library.outdated')} body={t('library.outdatedHint')} className="py-24" />
          ) : failed && !items.length ? (
            <EmptyState icon={Album} title={t('library.loadFailed')} className="py-24" action={<Button variant="outline" onClick={reload}>{t('library.retry')}</Button>} />
          ) : !items.length ? (
            <EmptyState icon={Album} title={t('library.empty')} body={t('library.emptyHint')} className="py-24" />
          ) : !filtered.length ? (
            <EmptyState icon={Search} title={t('library.noMatch')} className="py-24" action={<Button variant="outline" onClick={clear}>{t('library.clear')}</Button>} />
          ) : (
            days.map(({ day, items: list }) => (
              <section key={day} aria-label={dayLabel(day, t, now)} className="ab-library-day mt-6 first:mt-2">
                {/* the day stays at the top while its tiles scroll under it, the next one takes its place */}
                <h2 className="sticky top-0 z-[2] mb-1 flex items-baseline gap-2 bg-[var(--ab-content)] pt-1 pb-2.5 text-lead font-semibold text-fg">
                  <span className="first-letter:uppercase">{dayLabel(day, t, now)}</span>
                  <span className="text-note font-medium text-muted tabular-nums">{list.length}</span>
                </h2>
                <div className="grid grid-flow-dense grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2.5">
                  {list.map((it, i) => (kindOf(it.mimeType) === 'image' || kindOf(it.mimeType) === 'video'
                    ? <Tile key={it.id} item={it} bot={it.botId ? botsById.get(it.botId) : undefined} big={i === 0 && list.length >= 5 && kindOf(list[0]!.mimeType) === 'image'} i={i} />
                    : <FileTile key={it.id} item={it} bot={it.botId ? botsById.get(it.botId) : undefined} i={i} />))}
                </div>
              </section>
            ))
          )}
          {shown < filtered.length ? <div ref={more} className="flex justify-center py-10"><Spinner size={14} className="text-muted" /></div> : null}
        </div>
      </div>
    </div>
  );
}

function Segments<T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: [T, string][]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={SEGMENT_TRACK}>
      {items.map(([id, text]) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} onClick={() => onChange(id)} className={cn(SEGMENT, SEGMENT_SIZE.md, value === id ? 'text-fg' : 'text-muted hover:text-fg-2')}>
          {value === id ? <SegmentChip /> : null}
          <span className="relative">{text}</span>
        </button>
      ))}
    </div>
  );
}

/** A document, a song, an archive…: its kind's icon, its name, size and who shared it; a click opens it in its app. */
function FileTile({ item, bot, i }: { item: LibraryItem; bot: Bot | undefined; i: number }) {
  const t = useT();
  const kind = kindOf(item.mimeType);
  const ext = (/\.([a-z0-9]{1,6})$/i.exec(item.name)?.[1] ?? '').toUpperCase();
  const time = new Date(item.createdAt).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
  return (
    <div style={{ animationDelay: `${Math.min(i, 18) * 22}ms` }} className="ab-tile-in group/tile relative aspect-square overflow-hidden rounded-[16px] bg-surface-2">
      <button
        type="button"
        onClick={() => openFile(item)}
        aria-label={t('files.preview', { name: item.name })}
        className="absolute inset-0 flex flex-col items-start justify-between p-3 text-start outline-none hover:bg-[color-mix(in_srgb,var(--ab-fg)_5%,transparent)] focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]"
      >
        <span className="flex w-full items-center justify-between">
          <span className="grid size-10 place-items-center rounded-[12px] bg-[color-mix(in_srgb,var(--ab-accent)_16%,transparent)] text-accent transition-transform duration-300 group-hover/tile:scale-110">
            <Icon icon={kind === 'audio' ? Music : FileText} size={20} />
          </span>
          {ext ? <span className="rounded-md bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-muted">{ext}</span> : null}
        </span>
        <span className="flex w-full min-w-0 flex-col gap-0.5">
          <span className="line-clamp-2 text-ui font-medium break-words text-fg">{item.caption?.trim() || item.name}</span>
          <span className="flex min-w-0 items-center gap-1.5 text-note text-muted">
            {item.from === 'bot' && bot ? <BotAvatar bot={bot} size={16} still /> : <Icon icon={User} size={12} />}
            <span className="truncate">{sizeText(item.size)} · {time}</span>
          </span>
        </span>
      </button>
      <div className="absolute end-2 bottom-2 flex gap-1.5 opacity-0 transition-opacity group-hover/tile:opacity-100 group-focus-within/tile:opacity-100">
        <button type="button" aria-label={t('files.download', { name: item.name })} title={t('files.download', { name: item.name })} onClick={() => void downloadFile(item)} className="grid size-7 place-items-center rounded-full bg-surface-3 text-fg-2 hover:text-fg">
          <Icon icon={Download} size={14} />
        </button>
        {item.threadId ? (
          <button type="button" aria-label={t('library.openChat')} title={t('library.openChat')} onClick={() => void openThread(item.threadId!)} className="grid size-7 place-items-center rounded-full bg-surface-3 text-fg-2 hover:text-fg">
            <Icon icon={MessageCircle} size={14} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** One picture or clip: itself, square (the day's first one twice the size), who shared it under the pointer. */
function Tile({ item, bot, big, i }: { item: LibraryItem; bot: Bot | undefined; big: boolean; i: number }) {
  const t = useT();
  const src = useFileSrc(item);
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  const video = item.mimeType.startsWith('video/');
  const title = item.caption?.trim() || item.name;
  const time = new Date(item.createdAt).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
  const open = (e: React.MouseEvent<HTMLElement>) => { if (video || broken) openFile(item); else if (src) openGalleryAt(e); };
  return (
    <div
      style={{ animationDelay: `${Math.min(i, 18) * 22}ms` }}
      className={cn('ab-tile-in group/tile relative overflow-hidden rounded-[16px] bg-surface-2', big ? 'col-span-2 row-span-2' : '', 'aspect-square')}
    >
      <button
        type="button"
        {...(!video && src && !broken ? galleryProps(src, title) : {})}
        onClick={open}
        aria-label={t('files.preview', { name: title })}
        className="absolute inset-0 block cursor-zoom-in outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]"
      >
        {video ? (
          src ? <video src={`${src}#t=0.1`} preload="metadata" muted playsInline onLoadedData={() => setLoaded(true)} className={cn('size-full object-cover transition-[opacity,transform] duration-500 ease-out group-hover/tile:scale-[1.04]', loaded ? 'opacity-100' : 'opacity-0')} /> : null
        ) : src && !broken ? (
          <img
            src={src}
            alt={title}
            loading="lazy"
            decoding="async"
            draggable={false}
            onLoad={() => setLoaded(true)}
            onError={() => setBroken(true)}
            className={cn('size-full object-cover transition-[opacity,transform,filter] duration-500 ease-out group-hover/tile:scale-[1.04]', loaded ? 'opacity-100 blur-0' : 'opacity-0 blur-sm')}
          />
        ) : (
          <span className="grid size-full place-items-center text-muted"><Icon icon={Album} size={22} /></span>
        )}
        {!loaded && src && !broken ? <span aria-hidden className="ab-shimmer absolute inset-0" /> : null}
        {video ? (
          <span className="absolute inset-0 grid place-items-center">
            <span className="grid size-11 place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm transition-transform duration-300 group-hover/tile:scale-110"><Icon icon={Play} size={18} /></span>
          </span>
        ) : null}
        {/* who shared it, and when: under the pointer */}
        <span className="pointer-events-none absolute inset-x-0 bottom-0 flex translate-y-2 items-center gap-2 bg-gradient-to-t from-black/70 via-black/30 to-transparent px-2.5 pt-8 pb-2 text-start opacity-0 transition-[opacity,transform] duration-200 group-hover/tile:translate-y-0 group-hover/tile:opacity-100 group-focus-within/tile:translate-y-0 group-focus-within/tile:opacity-100">
          {item.from === 'bot' && bot ? <BotAvatar bot={bot} size={20} still /> : <span className="grid size-5 place-items-center rounded-full bg-white/90 text-black"><Icon icon={User} size={12} /></span>}
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="truncate text-note font-semibold text-white">{item.from === 'bot' ? bot?.name ?? t('library.from.bots') : bot ? t('library.youTo', { name: bot.name }) : t('library.from.you')}</span>
            <span className="truncate text-[11px] text-white/75">{time}{big ? ` · ${title}` : ''}</span>
          </span>
        </span>
      </button>
      <div className="absolute end-2 top-2 flex scale-90 gap-1.5 opacity-0 transition-[opacity,transform] duration-200 group-hover/tile:scale-100 group-hover/tile:opacity-100 group-focus-within/tile:scale-100 group-focus-within/tile:opacity-100">
        <button type="button" aria-label={t('files.download', { name: title })} title={t('files.download', { name: title })} onClick={() => void downloadFile(item)} className="grid size-7 place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm hover:bg-black/65">
          <Icon icon={Download} size={14} />
        </button>
        {item.threadId ? (
          <button type="button" aria-label={t('library.openChat')} title={t('library.openChat')} onClick={() => void openThread(item.threadId!)} className="grid size-7 place-items-center rounded-full bg-black/45 text-white backdrop-blur-sm hover:bg-black/65">
            <Icon icon={MessageCircle} size={14} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
