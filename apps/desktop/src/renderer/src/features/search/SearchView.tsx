// Search, as a page of its own (2026-12-06: "upgrade the search, still made for the old version"): one field that
// finds everything the app holds, in sections with a filter above them, the way the new pages look (Library, Usage):
//  - Messages: every bot's chats on the computer (`search.messages`), grouped by bot then chat; a click opens the
//    chat at the message.
//  - Bots (name, title, job), Routines (name, what they send), Files (the Library's, by name and caption) and
//    Settings (every page and setting): matched and ranked as the ⌘K palette ranks them (paletteSearch).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bot, LibraryItem, MessageSearchHit, Routine } from '@appubot/protocol';
import { cronToHuman, rosterTime, threadTitle } from '@appubot/chat-core';
import { Calendar, FileText, Search, X } from '../../components/ui/icons';
import { BotAvatar, EmptyState, Icon, cn } from '../../components/ui';
import { Marked, PaletteSkeleton } from '../../components/layout/PaletteRow';
import { foldQuery, matchFields, rankGroups, type SearchField, type SearchRange } from '../../components/layout/paletteSearch';
import { errorMessage, rpc } from '../../lib/gateway';
import { useNow } from '../../lib/hooks';
import { openFile } from '../../lib/openFile';
import { pushToast, setState, ui, upsertThreads, useStore } from '../../lib/store';
import { tn, useT } from '../../lib/i18n';
import { searchSettings, settingRows } from '../settings/settingsSearch';
import { canSearchMessages, groupHits, openMessage, searchMessages } from './messageSearch';

/** hits asked for at once */
const LIMIT = 200;
/** typing settles this long before the computer is asked */
const DEBOUNCE_MS = 150;
/** a search that takes longer than this shows grey rows (the palette's) */
const SKELETON_AFTER_MS = 120;
/** a chat's hits shown before its Show more */
const CHAT_HITS = 3;
/** rows of a section shown under All (the section's own filter shows them all) */
const SECTION_PEEK = 5;

type Filter = 'all' | 'messages' | 'bots' | 'files' | 'routines' | 'settings';

const ROW = 'squircle flex w-full items-center gap-3 rounded-[12px] px-3 py-2 text-start outline-none hover:bg-[color-mix(in_srgb,var(--ab-fg)_5%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)]';
const HEADING = 'settings-section-title flex items-center justify-between px-1 pb-1';

/** `items` that `query` finds, best first, each with the matched words of its name */
function rank<T>(items: readonly T[], query: string, fields: (x: T) => SearchField[]): { item: T; ranges: SearchRange[] }[] {
  const n = foldQuery(query);
  if (!n || !items.length) return [];
  return rankGroups([{ group: 'x', items }], (x, typos) => matchFields(n, fields(x), { typos }))
    .flatMap(({ ranked }) => ranked.map(({ item, match }) => ({ item, ranges: match.ranges })));
}

/** The Library's files, read once while the page is open. */
function useLibraryFiles(): LibraryItem[] {
  const [items, setItems] = useState<LibraryItem[]>([]);
  useEffect(() => {
    let live = true;
    rpc('files.library', { limit: 2000, all: true }).then((l) => { if (live) setItems(l); }, () => undefined);
    return () => { live = false; };
  }, []);
  return items;
}

export function SearchView() {
  const t = useT();
  const q = useStore((s) => s.searchQuery);
  const [filter, setFilter] = useState<Filter>('all');
  const [result, setResult] = useState<{ query: string; hits: MessageSearchHit[] } | null>(null);
  const [slow, setSlow] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const threads = useStore((s) => s.threads);
  const bots = useStore((s) => s.bots);
  const routines = useStore((s) => s.routines);
  const files = useLibraryFiles();
  const now = useNow();
  const text = q.trim();
  const messagesOn = canSearchMessages();
  const searching = messagesOn && !!text && result?.query !== text;

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (!searching) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), SKELETON_AFTER_MS);
    return () => clearTimeout(timer);
  }, [searching]);
  useEffect(() => {
    if (!text || !messagesOn) { setResult(null); return; }
    let live = true;
    const timer = setTimeout(() => {
      void searchMessages(text, LIMIT).then(async (r) => {
        const hits = r?.hits ?? [];
        // chats older than the ones the app was sent: their names fetched once, by bot
        const known = new Set(threads.map((x) => x.id));
        for (const botId of new Set(hits.filter((h) => !known.has(h.threadId)).map((h) => h.botId))) {
          await rpc('threads.list', { botId, limit: 1000 }).then(upsertThreads, () => undefined);
        }
        if (live) setResult({ query: text, hits });
      }, (e: unknown) => {
        if (!live) return;
        setResult({ query: text, hits: [] });
        pushToast({ title: t('app.error.generic'), body: errorMessage(e), level: 'error' });
      });
    }, DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [text, messagesOn]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => groupHits(result?.query === text ? result.hits : []), [result, text]);
  const foundBots = useMemo(() => rank(bots, text, (b) => [{ value: b.name, weight: 1 }, { value: b.title ?? '', weight: 0.6, keyword: true }, { value: b.job, weight: 0.5, keyword: true }]), [bots, text]);
  const foundRoutines = useMemo(() => rank(routines, text, (r) => [{ value: r.name, weight: 1 }, { value: r.prompt, weight: 0.4, keyword: true }]), [routines, text]);
  const foundFiles = useMemo(() => rank(files, text, (f) => [{ value: f.name, weight: 1 }, { value: f.caption ?? '', weight: 0.5, keyword: true }]), [files, text]);
  const foundSettings = useMemo(() => (text ? searchSettings(settingRows(), text) : []), [text]);
  const counts: Record<Filter, number> = {
    all: 0,
    messages: result?.query === text ? result.hits.length : 0,
    bots: foundBots.length, files: foundFiles.length, routines: foundRoutines.length, settings: foundSettings.length,
  };
  counts.all = counts.messages + counts.bots + counts.files + counts.routines + counts.settings;
  const show = (f: Filter) => (filter === 'all' || filter === f) && counts[f] > 0;
  const peek = <T,>(list: T[]) => (filter === 'all' ? list.slice(0, SECTION_PEEK) : list);
  const more = (f: Filter, n: number) => (filter === 'all' && n > SECTION_PEEK
    ? <button type="button" onClick={() => setFilter(f)} className="text-note font-medium normal-case text-muted hover:text-fg">{t('search.seeAll', { count: n })}</button>
    : null);
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const filters: [Filter, string][] = [
    ['all', t('search.filter.all')], ...(messagesOn ? [['messages', t('search.filter.messages')] as [Filter, string]] : []),
    ['bots', t('search.filter.bots')], ['files', t('search.filter.files')], ['routines', t('search.filter.routines')], ['settings', t('search.filter.settings')],
  ];

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]" aria-busy={searching || undefined}>
        <header className="px-8 pt-2 pb-2">
          <p className="ab-fade-up max-w-[560px] text-copy text-muted">{t('search.subtitle')}</p>
        </header>

        {/* the field and the filters, kept in view while the results scroll */}
        <div className="sticky top-0 z-10 flex flex-col gap-2.5 bg-[color-mix(in_srgb,var(--ab-content)_88%,transparent)] px-8 py-3 backdrop-blur-md">
          <label className="ab-pill squircle no-drag flex h-11 w-full max-w-[720px] items-center gap-2.5 rounded-control-lg bg-surface-2 px-3.5 text-muted focus-within:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_22%,transparent)]">
            <Icon icon={Search} size={17} className="shrink-0" />
            <input
              ref={input}
              type="search"
              value={q}
              onChange={(e) => setState({ searchQuery: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Escape' && q) { e.preventDefault(); setState({ searchQuery: '' }); } }}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              placeholder={t('search.placeholderAll')}
              aria-label={t('search.placeholderAll')}
              className="h-full min-w-0 flex-1 bg-transparent text-copy text-fg outline-none placeholder:text-muted/70 [&::-webkit-search-cancel-button]:hidden"
            />
            {q ? <button type="button" aria-label={t('library.clearSearch')} onClick={() => { setState({ searchQuery: '' }); input.current?.focus(); }} className="grid size-6 place-items-center rounded-full hover:bg-fg/10"><Icon icon={X} size={13} /></button> : null}
          </label>
          <div role="tablist" aria-label={t('search.filter.label')} className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]">
            {filters.map(([id, label]) => {
              const on = filter === id;
              const n = counts[id];
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => setFilter(id)}
                  className={cn(
                    'ab-press no-drag squircle flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-ui font-medium',
                    on ? 'bg-fg text-[var(--ab-content)]' : 'bg-surface-2 text-fg-2 hover:bg-[color-mix(in_srgb,var(--ab-fg)_9%,transparent)]',
                  )}
                >
                  {label}
                  {text && n ? <span className={cn('tabular-nums text-note', on ? 'opacity-70' : 'text-muted')}>{n}</span> : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex max-w-[860px] flex-col gap-7 px-8 pt-3 pb-24">
          {!text ? <EmptyState icon={Search} title={t('search.startTitle')} body={t('search.startBody')} className="py-16" /> : null}

          {show('bots') ? (
            <section aria-label={t('search.filter.bots')}>
              <h2 className={HEADING}><span>{t('search.filter.bots')}</span>{more('bots', foundBots.length)}</h2>
              {peek(foundBots).map(({ item: b, ranges }) => (
                <button key={b.id} type="button" onClick={() => ui.selectBot(b.id)} className={ROW}>
                  <BotAvatar bot={b} size={30} still />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-ui font-semibold text-fg"><Marked text={b.name} ranges={ranges} />{b.title ? <span className="ms-2 font-normal text-muted">{b.title}</span> : null}</span>
                    {b.job ? <span className="truncate text-note text-muted">{b.job}</span> : null}
                  </span>
                </button>
              ))}
            </section>
          ) : null}

          {show('messages') || (filter === 'messages' && slow) ? (
            <section aria-label={t('search.filter.messages')}>
              <h2 className={HEADING}><span>{t('search.filter.messages')}</span>{more('messages', counts.messages)}</h2>
              {slow ? <PaletteSkeleton /> : (filter === 'all' ? groups.slice(0, 3) : groups).map((g) => {
                const bot = botsById.get(g.botId);
                return (
                  <div key={g.botId} className="mb-1">
                    <div className="flex items-center gap-2 px-3 pt-1.5 pb-0.5 text-note font-semibold text-muted">
                      <BotAvatar bot={bot} size={16} still />
                      <span className="truncate">{bot?.name ?? ''}</span>
                    </div>
                    {g.chats.map((c) => (
                      <ChatResults key={c.threadId} title={threadTitle(threads.find((x) => x.id === c.threadId))} hits={c.hits} botName={bot?.name ?? ''} now={now} />
                    ))}
                  </div>
                );
              })}
            </section>
          ) : null}

          {show('files') ? (
            <section aria-label={t('search.filter.files')}>
              <h2 className={HEADING}><span>{t('search.filter.files')}</span>{more('files', foundFiles.length)}</h2>
              {peek(foundFiles).map(({ item: f, ranges }) => (
                <FileRow key={f.id} file={f} ranges={ranges} bot={f.botId ? botsById.get(f.botId) : undefined} now={now} />
              ))}
            </section>
          ) : null}

          {show('routines') ? (
            <section aria-label={t('search.filter.routines')}>
              <h2 className={HEADING}><span>{t('search.filter.routines')}</span>{more('routines', foundRoutines.length)}</h2>
              {peek(foundRoutines).map(({ item: r, ranges }) => <RoutineRow key={r.id} routine={r} ranges={ranges} bot={botsById.get(r.botId)} />)}
            </section>
          ) : null}

          {show('settings') ? (
            <section aria-label={t('search.filter.settings')}>
              <h2 className={HEADING}><span>{t('search.filter.settings')}</span>{more('settings', foundSettings.length)}</h2>
              {peek(foundSettings).map((r) => (
                <button key={r.key} type="button" onClick={() => ui.openSettings(r.section, r.anchor)} className={ROW}>
                  <span className="grid size-[30px] shrink-0 place-items-center rounded-[10px] bg-surface-2 text-fg-2"><Icon icon={r.icon} size={16} /></span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-ui font-medium text-fg"><Marked text={r.label} ranges={r.ranges} /></span>
                    <span className="truncate text-note text-muted">{r.trail ? t('nav.palette.settingsTrail', { trail: r.trail }) : t('common.settings')}</span>
                  </span>
                </button>
              ))}
            </section>
          ) : null}

          {text && !searching && !slow && !counts[filter] && (filter !== 'all' || !counts.all) ? <EmptyState icon={Search} title={t('search.nothing', { query: text })} className="py-16" /> : null}
        </div>
      </div>
    </div>
  );
}

function FileRow({ file, ranges, bot, now }: { file: LibraryItem; ranges: SearchRange[]; bot: Bot | undefined; now: number }) {
  const t = useT();
  return (
    <button type="button" onClick={() => openFile(file)} className={ROW}>
      <span className="grid size-[30px] shrink-0 place-items-center rounded-[10px] bg-surface-2 text-fg-2"><Icon icon={FileText} size={16} /></span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui font-medium text-fg"><Marked text={file.name} ranges={ranges} /></span>
        <span className="truncate text-note text-muted">{file.from === 'you' ? t('nav.palette.you') : bot?.name ?? ''}{file.caption ? ` · ${file.caption}` : ''}</span>
      </span>
      <time className="shrink-0 text-note tabular-nums text-muted">{rosterTime(file.createdAt, now)}</time>
    </button>
  );
}

function RoutineRow({ routine, ranges, bot }: { routine: Routine; ranges: SearchRange[]; bot: Bot | undefined }) {
  return (
    <button type="button" onClick={() => { if (bot) { ui.selectBot(bot.id); ui.openRight('routines'); } else ui.openPage('planning'); }} className={ROW}>
      <span className="grid size-[30px] shrink-0 place-items-center rounded-[10px] bg-surface-2 text-fg-2"><Icon icon={Calendar} size={16} /></span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui font-medium text-fg"><Marked text={routine.name} ranges={ranges} /></span>
        <span className="truncate text-note text-muted">{bot?.name ? `${bot.name} · ` : ''}{cronToHuman(routine.schedule)}</span>
      </span>
      {bot ? <BotAvatar bot={bot} size={20} still /> : null}
    </button>
  );
}

/** One chat's hits under its name: the best few, the rest a click away. */
function ChatResults({ title, hits, botName, now }: { title: string; hits: MessageSearchHit[]; botName: string; now: number }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all ? hits : hits.slice(0, CHAT_HITS);
  return (
    <div className="mb-1.5">
      <div dir="auto" className="truncate px-3 pt-1 pb-0.5 text-ui font-medium text-fg">{title}</div>
      <ul className="flex flex-col">
        {shown.map((h) => (
          <li key={h.messageId}>
            <button type="button" onClick={() => void openMessage(h.threadId, h.messageId)} className={cn(ROW, 'py-1.5')}>
              <span dir="auto" className="min-w-0 flex-1 truncate text-ui leading-[17px] text-muted">
                <span className="text-fg-2">{h.role === 'user' ? t('nav.palette.you') : botName}:</span>{' '}
                <Marked text={h.snippet} ranges={h.ranges} />
              </span>
              <time className="shrink-0 text-note tabular-nums text-muted">{rosterTime(h.createdAt, now)}</time>
            </button>
          </li>
        ))}
        {hits.length > shown.length ? (
          <li>
            <button type="button" onClick={() => setAll(true)} className={cn(ROW, 'py-1.5 text-ui text-muted/80 hover:text-fg-2')}>
              {tn('nav.botThreads.more', hits.length - shown.length)}
            </button>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
