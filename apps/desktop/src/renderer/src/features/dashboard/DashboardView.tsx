// The Dashboard: the cards the bots keep (protocol dashboard.ts) on a grid of 12 columns, in the chat's place. A card is
// moved by its title row and resized from its far corner, both snapping to the grid while the rest of the board makes
// room, and removed from its ⋯ menu. A card with a refresh nobody allowed yet shows that exact URL or command over its
// data with Allow and Don't allow; only this computer's own window can allow it.
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { DashboardCardSchema, isSelfHostedTarget, type Dashboard, type DashboardCard, type GridBox } from '@appubot/protocol';
import { ArrowRight, ExternalLink, Globe, LayoutDashboard, MoreHorizontal, RefreshCw, RotateCw, Terminal, Trash2 } from '../../components/ui/icons';
import { Badge, Button, EmptyState, Icon, Menu, Tooltip, cn } from '../../components/ui';
import { activeComputer, rpc } from '../../lib/gateway';
import { toastCallError } from '../../lib/actions';
import { remember, useRemembered } from '../../lib/remembered';
import { IS_WEB } from '../../lib/platform';
import { native } from '../../lib/native';
import { useCloudLink } from '../cloud/cloudClient';
import { useLocale, useT } from '../../lib/i18n';
import { CardBody } from './cardBodies';
import { reloadCard } from './cardFrame';
import { useSize } from './charts';
import { GAP_PX, ROW_PX, STACK_BELOW_PX, boardHeight, boxRect, columnWidth, movedBox, previewLayout, resizedBox, sameLayout } from './dashboardLayout';
import './dashboard.css';
import { PageBar } from '../../components/layout/PageHeader';
import { PageTabs, PagesContext, cardPage, pagesOf, useCurrentPage, usePages } from './DashboardPages';

const KEY = 'dashboard';
/** a press that moves less than this is not a drag */
const DRAG_SLOP_PX = 4;

const keep = (p: Promise<Dashboard>): void => { void p.then((d) => remember(KEY, d), (e: unknown) => toastCallError(e)); };

/**
 * `standalone`: the Dashboard in a window of its own (DashboardWindowApp.tsx), which has no "open in a window". Else
 * the page offers it (2026-12-06, kept from our own Dashboard), on the computer the window shows.
 */
export function DashboardView({ standalone = false }: { standalone?: boolean }) {
  const t = useT();
  const { data, failed } = useRemembered<Dashboard>(KEY, () => rpc('dashboard.get').catch(() => undefined));
  // only cards of the shape this app draws: an older computer's Dashboard (another card shape) shows what fits, not a crash
  const cards = useMemo(() => (Array.isArray(data?.cards) ? data.cards.filter((c) => DashboardCardSchema.safeParse(c).success) : []), [data]);
  const canWindow = !standalone && !!native().openDashboard;
  const openWindow = () => {
    const l = useCloudLink.getState();
    void native().openDashboard?.(l.computer === 'cloud' ? { computer: 'cloud', ...(l.team ? { team: l.team } : {}) } : { computer: 'local' });
  };
  const pages = pagesOf(data);
  const [page, pick] = useCurrentPage(pages);
  const shown = useMemo(() => cards.filter((c) => cardPage(c, pages) === page.id), [cards, pages, page.id]);
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {/* the pages as tabs in the page's bar, and the window button at its end */}
      <PageBar>
        <PageTabs pages={pages} current={page} onPick={pick} />
        <span className="flex-1" />
        {canWindow ? <Button size="sm" variant="ghost" icon={ExternalLink} onClick={openWindow}>{t('dashboard.openWindow')}</Button> : null}
      </PageBar>
      <div className="dash-board min-h-0 flex-1 overflow-y-auto pb-16">
        <div className="mx-auto w-full max-w-[1180px] px-6 pt-2">
          <PagesContext.Provider value={{ pages, current: page.id }}>
            {shown.length ? <Board key={page.id} cards={shown} /> : data || failed ? <EmptyState icon={LayoutDashboard} title={t(cards.length ? 'dashboard.pages.empty' : 'dashboard.empty')} className="py-28" /> : null}
          </PagesContext.Provider>
        </div>
      </div>
    </div>
  );
}

interface Drag { id: string; mode: 'move' | 'resize'; origin: GridBox; box: GridBox; dx: number; dy: number; moved: boolean }

function Board({ cards }: { cards: DashboardCard[] }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const colW = columnWidth(width);
  const stacked = width > 0 && width < STACK_BELOW_PX;
  const layout = drag?.moved ? previewLayout(cards, drag.box, drag.mode === 'move' ? drag.origin : undefined) : cards;

  const begin = (card: DashboardCard, mode: Drag['mode']) => (e: ReactPointerEvent<HTMLElement>) => {
    if (stacked || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const rtl = getComputedStyle(el).direction === 'rtl';
    const sx = e.clientX;
    const sy = e.clientY;
    const origin = { id: card.id, x: card.x, y: card.y, w: card.w, h: card.h };
    const set = (d: Drag | null) => { dragRef.current = d; setDrag(d); };
    set({ id: card.id, mode, origin, box: origin, dx: 0, dy: 0, moved: false });
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) * (rtl ? -1 : 1);
      const dy = ev.clientY - sy;
      const cur = dragRef.current;
      if (!cur) return;
      const moved = cur.moved || Math.hypot(dx, dy) > DRAG_SLOP_PX;
      set({ ...cur, dx, dy, moved, box: mode === 'move' ? movedBox(origin, dx, dy, colW) : resizedBox(origin, dx, dy, colW) });
    };
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      const cur = dragRef.current;
      set(null);
      if (!cur?.moved) return;
      const next = previewLayout(cards, cur.box, cur.mode === 'move' ? cur.origin : undefined);
      if (sameLayout(next, cards)) return;
      remember(KEY, { cards: next });
      keep(rpc('dashboard.layout', { moved: cur.id, cards: next.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })) }));
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };

  const target = drag?.moved ? boxRect(drag.box, colW) : null;
  return (
    <div ref={ref} className={cn('relative', stacked && 'flex flex-col')} style={stacked ? { gap: GAP_PX } : { height: width ? boardHeight(layout) : 0 }}>
      {width && target ? <div aria-hidden className="dash-slot squircle absolute" style={{ insetInlineStart: target.left, top: target.top, width: target.width, height: target.height }} /> : null}
      {width ? layout.map((card) => {
        const own = drag?.moved && drag.id === card.id ? drag : null;
        const rect = boxRect(own ? own.origin : card, colW);
        const style = stacked
          ? { height: card.h * ROW_PX + (card.h - 1) * GAP_PX }
          : own?.mode === 'move'
            ? { insetInlineStart: rect.left, top: rect.top, width: rect.width, height: rect.height, translate: `${own.dx * (document.dir === 'rtl' ? -1 : 1)}px ${own.dy}px` }
            : own?.mode === 'resize'
              ? { insetInlineStart: rect.left, top: rect.top, width: Math.max(colW * 2, rect.width + own.dx), height: Math.max(ROW_PX * 2, rect.height + own.dy) }
              : { insetInlineStart: rect.left, top: rect.top, width: rect.width, height: rect.height };
        return <CardFrame key={card.id} card={card} style={style} stacked={stacked} lifted={!!own} onMove={begin(card, 'move')} onResize={begin(card, 'resize')} />;
      }) : null}
    </div>
  );
}

function CardFrame({ card, style, stacked, lifted, onMove, onResize }: {
  card: DashboardCard; style: React.CSSProperties; stacked: boolean; lifted: boolean;
  onMove: (e: ReactPointerEvent<HTMLElement>) => void; onResize: (e: ReactPointerEvent<HTMLElement>) => void;
}) {
  const t = useT();
  const asking = !!card.source && !card.source.allowed;
  const { pages, current } = usePages();
  const others = pages.filter((p) => p.id !== current);
  return (
    <section aria-label={card.title} className={cn('dash-card squircle group/card flex min-w-0 flex-col', stacked ? 'relative' : 'absolute', lifted && 'dash-lifted')} style={style}>
      <header onPointerDown={onMove} className={cn('flex h-10 shrink-0 items-center gap-1.5 ps-3.5 pe-1.5', !stacked && 'cursor-grab active:cursor-grabbing')}>
        <h2 dir="auto" className="min-w-0 flex-1 truncate text-note font-medium text-muted">{card.title}</h2>
        {card.kind === 'app' ? (
          <>
            <Badge className="shrink-0">{t('dashboard.interactive')}</Badge>
            <Tooltip label={t('dashboard.reload')}>
              <Button variant="ghost" size="icon-xs" aria-label={t('dashboard.reload')} onClick={() => reloadCard(card.id)} className="text-muted">
                <Icon icon={RotateCw} size={14} />
              </Button>
            </Tooltip>
          </>
        ) : null}
        {card.error && card.source?.allowed ? (
          <Tooltip label={card.error}>
            <span role="img" aria-label={card.error} className="size-1.5 shrink-0 rounded-full bg-attention" />
          </Tooltip>
        ) : null}
        <Menu
          items={[
            ...(card.source?.allowed ? [{ label: t('dashboard.refresh'), icon: RefreshCw, onSelect: () => keep(rpc('dashboard.refresh', { id: card.id })) }] : []),
            // to another page of the Dashboard
            ...(others.length ? [{ label: t('dashboard.pages.moveTo'), icon: ArrowRight, onSelect: () => undefined, items: others.map((p) => ({ label: p.name || t('nav.page.dashboard'), onSelect: () => keep(rpc('dashboard.moveCard', { id: card.id, pageId: p.id })) })) }] : []),
            { label: t('dashboard.remove'), icon: Trash2, danger: true, onSelect: () => keep(rpc('dashboard.remove', { id: card.id })) },
          ]}
          trigger={(p) => (
            <Button {...p} variant="ghost" size="icon-xs" aria-label={t('dashboard.more')} className="text-muted opacity-0 group-hover/card:opacity-100 aria-expanded:opacity-100 focus-visible:opacity-100">
              <Icon icon={MoreHorizontal} size={15} />
            </Button>
          )}
        />
      </header>
      <div className={cn('relative min-h-0 flex-1 px-3.5 pb-3.5', asking && 'invisible')}>
        <CardBody card={card} />
      </div>
      {asking ? <SourceAsk card={card} /> : null}
      {card.network && !card.network.allowed ? <NetworkAsk card={card} /> : null}
      {!stacked ? <span aria-hidden onPointerDown={onResize} className="dash-grip" /> : null}
    </section>
  );
}

/**
 * The sites a card asks to reach, over its foot: the card works meanwhile, with no network. Only the computer's own
 * window allows them (handlers.ts), the list exactly as shown here.
 */
function NetworkAsk({ card }: { card: DashboardCard }) {
  const t = useT();
  const origins = card.network!.origins;
  const canAllow = canAllowHere();
  return (
    <div className="dash-ask squircle absolute inset-x-2 bottom-2 flex max-h-[calc(100%-3rem)] flex-col gap-2 p-2.5">
      <div className="flex min-h-0 items-start gap-2">
        <Icon icon={Globe} size={14} className="mt-[2px] shrink-0 text-muted" />
        <code dir="ltr" className="dash-scroll min-h-0 flex-1 overflow-y-auto font-mono text-[11.5px] leading-[1.45] break-all whitespace-pre-wrap text-fg select-text">{origins.map((o) => o.replace(/^https:\/\//, '')).join('\n')}</code>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <Button size="xs" variant="ghost" onClick={() => keep(rpc('dashboard.denyNetwork', { id: card.id }))}>{t('dashboard.dontAllow')}</Button>
        {canAllow ? <Button size="xs" variant="primary" onClick={() => keep(rpc('dashboard.allowNetwork', { id: card.id, origins }))}>{t('dashboard.allow')}</Button> : null}
      </div>
    </div>
  );
}

/**
 * Whether this window may allow a card's refresh or network: the computer's own window, or the owner's device on one of
 * their self-hosted servers (a VPS has no window of its own: the device paired as its owner is the only hand on it, and
 * the server hears it as the owner, handlers.ts). Never AppuBot Cloud's, nor the web app.
 */
function canAllowHere(): boolean {
  if (IS_WEB) return false;
  if (activeComputer() === 'local') return true;
  return isSelfHostedTarget(useCloudLink.getState().team);
}

/** "every 5 min", in the app's language */
function useEvery(seconds: number): string {
  const locale = useLocale();
  const hours = seconds % 3600 === 0;
  return new Intl.NumberFormat(locale, { style: 'unit', unit: hours ? 'hour' : 'minute', unitDisplay: 'short' }).format(hours ? seconds / 3600 : Math.round(seconds / 60));
}

function SourceAsk({ card }: { card: DashboardCard }) {
  const t = useT();
  const s = card.source!;
  const every = useEvery(s.everyS);
  // a URL or a command run on the computer, again and again: the computer's own window allows it (handlers.ts)
  const canAllow = canAllowHere();
  return (
    <div className="dash-ask squircle absolute inset-x-2 top-10 bottom-2 flex flex-col gap-2 p-2.5">
      <div className="flex min-h-0 flex-1 items-start gap-2">
        <Icon icon={s.kind === 'url' ? Globe : Terminal} size={14} className="mt-[2px] shrink-0 text-muted" />
        <div className="dash-scroll flex min-h-0 flex-1 flex-col gap-1 self-stretch overflow-y-auto">
          <code dir="ltr" className="font-mono text-[11.5px] leading-[1.45] break-all whitespace-pre-wrap text-fg select-text">{s.target}</code>
          <span className="text-note tabular-nums text-muted">{t('dashboard.every', { time: every })}</span>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        <Button size="xs" variant="ghost" onClick={() => keep(rpc('dashboard.deny', { id: card.id }))}>{t('dashboard.dontAllow')}</Button>
        {canAllow ? <Button size="xs" variant="primary" onClick={() => keep(rpc('dashboard.allow', { id: card.id, target: s.target }))}>{t('dashboard.allow')}</Button> : null}
      </div>
    </div>
  );
}
