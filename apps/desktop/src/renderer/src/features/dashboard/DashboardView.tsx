/**
 * The Dashboard (2026-12-06): the cards bots put up (numbers, charts, notes, tables, lists) on a grid of 12 columns.
 * A card moves by its title bar and resizes from its corner; the others make room as it goes (protocol `settle`).
 * A card that refreshes itself says when it last did. The page can open in a window of its own (`?view=dashboard`).
 * On a narrow window the cards stack in one column.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { DASHBOARD_COLS, settle, type Bot, type DashboardCard } from '@appubot/protocol';
import { timeAgo } from '@appubot/chat-core';
import { ExternalLink, LayoutDashboard, LayoutGrid, MoreHorizontal, RefreshCw, Trash2 } from '../../components/ui/icons';
import { BotAvatar, Button, EmptyState, Icon, Menu, Spinner, cn } from '../../components/ui';
import { call } from '../../lib/actions';
import { useNow } from '../../lib/hooks';
import { native } from '../../lib/native';
import { getState, ui, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { ChatMarkdown } from '../chat/Markdown';
import { DashboardChart } from './DashboardChart';
import { HtmlBody, ImageBody, ProgressBody, Sparkline } from './DashboardBits';
import { loadDashboard, useDashboard } from './dashboardData';
import { useCloudLink } from '../cloud/cloudClient';

const ROW_H = 76;
const GAP = 12;
/** below this width the cards stack */
const STACK_BELOW = 640;

type Box = Pick<DashboardCard, 'id' | 'x' | 'y' | 'w' | 'h'>;
interface Drag { id: string; mode: 'move' | 'size'; startX: number; startY: number; from: Box; dx: number; dy: number }

/** The element's width, measured from when it appears (a callback ref: the grid comes after the cards are read). */
function useWidth(): [(el: HTMLDivElement | null) => void, number] {
  const [w, setW] = useState(0);
  const ro = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    setW(el.getBoundingClientRect().width);
    ro.current = new ResizeObserver(([e]) => { if (e) setW(e.contentRect.width); });
    ro.current.observe(el);
  }, []);
  return [ref, w];
}

export function DashboardView({ standalone = false, hold, holdError }: {
  standalone?: boolean;
  /** the window's own: still reaching the computer it is for (nothing of this one shows meanwhile) */
  hold?: boolean;
  /** …and that computer didn't answer */
  holdError?: string;
}) {
  const t = useT();
  const board = useDashboard((s) => s.board);
  const outdated = useDashboard((s) => s.outdated);
  const conn = useStore((s) => s.conn);
  const bots = useStore((s) => s.bots);
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const [gridRef, width] = useWidth();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [preview, setPreview] = useState<Box[] | null>(null);
  useEffect(() => { if (conn === 'connected' && !hold && !holdError) loadDashboard(); }, [conn, hold, holdError]);

  const cards = board?.cards ?? [];
  const stacked = width > 0 && width < STACK_BELOW;
  const colW = (width - GAP * (DASHBOARD_COLS - 1)) / DASHBOARD_COLS;
  const boxes = preview ?? cards;
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const height = stacked ? 0 : Math.max(0, ...boxes.map((b) => (b.y + b.h) * (ROW_H + GAP))) - GAP;

  const begin = (e: ReactPointerEvent, card: DashboardCard, mode: Drag['mode']) => {
    if (stacked || e.button !== 0) return;
    if (mode === 'move' && (e.target as HTMLElement).closest('button, a, input')) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ id: card.id, mode, startX: e.clientX, startY: e.clientY, from: { id: card.id, x: card.x, y: card.y, w: card.w, h: card.h }, dx: 0, dy: 0 });
  };
  const move = (e: ReactPointerEvent) => {
    if (!drag) return;
    // the card follows the pointer to the pixel; its place on the grid shows under it
    setDrag({ ...drag, dx: e.clientX - drag.startX, dy: e.clientY - drag.startY });
    const dx = Math.round((e.clientX - drag.startX) / (colW + GAP));
    const dy = Math.round((e.clientY - drag.startY) / (ROW_H + GAP));
    const f = drag.from;
    const next: Box = drag.mode === 'move'
      ? { ...f, x: Math.max(0, Math.min(DASHBOARD_COLS - f.w, f.x + dx)), y: Math.max(0, f.y + dy) }
      : { ...f, w: Math.max(2, Math.min(DASHBOARD_COLS - f.x, f.w + dx)), h: Math.max(1, Math.min(12, f.h + dy)) };
    const was = preview?.find((b) => b.id === f.id);
    if (was && was.x === next.x && was.y === next.y && was.w === next.w && was.h === next.h) return;
    setPreview(settle(cards.map((c) => (c.id === f.id ? { ...c, ...next } : c)), f.id));
  };
  const end = () => {
    if (!drag) return;
    const moved = preview;
    setDrag(null);
    if (!moved) return;
    // shown as dropped at once; the computer's answer (and `dashboard.updated`) settles it
    useDashboard.setState((s) => (s.board ? { board: { cards: s.board.cards.map((c) => ({ ...c, ...(moved.find((b) => b.id === c.id) ?? {}) })) } } : {}));
    setPreview(null);
    void call('dashboard.layout', { moved: drag.id, cards: moved.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })) }, { errorTitle: t('dashboard.saveFailed') });
  };

  const askBot = () => {
    const s = getState();
    const id = s.selectedBotId ?? s.bots[0]?.id;
    if (id) ui.selectBot(id);
  };
  const canWindow = !standalone && !!native().openDashboard;
  const tidy = () => void call('dashboard.arrange', {}, { errorTitle: t('dashboard.saveFailed') }).then((b) => { if (b) useDashboard.setState({ board: b }); });
  const px = (b: Box) => ({ left: b.x * (colW + GAP), top: b.y * (ROW_H + GAP), width: b.w * colW + (b.w - 1) * GAP, height: b.h * ROW_H + (b.h - 1) * GAP });
  const target = drag ? byId.get(drag.id) : undefined;

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <header className="drag flex flex-wrap items-end gap-3 px-8 pt-10 pb-5">
          <div className="min-w-0 flex-1">
            <div className="ab-fade-up flex items-end gap-3">
              <h1 className="font-display text-[34px] leading-none font-semibold tracking-heading text-fg">{t('nav.page.dashboard')}</h1>
              {cards.length && !hold && !holdError ? <span className="mb-1 rounded-full bg-surface-2 px-2 py-0.5 text-note font-semibold text-muted tabular-nums">{cards.length}</span> : null}
            </div>
            <p className="ab-fade-up mt-2 max-w-[600px] text-copy text-muted [animation-delay:60ms]">{t('dashboard.subtitle')}</p>
          </div>
          <div className="no-drag flex shrink-0 items-center gap-2">
            {cards.length > 1 && !outdated ? <Button size="sm" variant="secondary" icon={LayoutGrid} onClick={tidy}>{t('dashboard.arrange')}</Button> : null}
            {canWindow ? <Button size="sm" variant="secondary" icon={ExternalLink} onClick={() => { const l = useCloudLink.getState(); void native().openDashboard?.(l.computer === 'cloud' ? { computer: 'cloud', ...(l.team ? { team: l.team } : {}) } : { computer: 'local' }); }}>{t('dashboard.openWindow')}</Button> : null}
            {!standalone ? <Button size="sm" variant="primary" onClick={askBot}>{t('dashboard.askBot')}</Button> : null}
          </div>
        </header>

        <div className="px-8 pb-24">
          {holdError ? (
            <EmptyState icon={LayoutDashboard} title={t('dashboard.unreachable')} body={holdError} className="py-24" />
          ) : board === null || hold ? (
            <div className="flex justify-center py-24"><Spinner size={16} className="text-muted" /></div>
          ) : outdated ? (
            <EmptyState icon={LayoutDashboard} title={t('dashboard.outdated')} className="py-24" />
          ) : !cards.length ? (
            <EmptyState icon={LayoutDashboard} title={t('dashboard.empty.title')} body={t('dashboard.empty.body')} className="py-24"
              action={standalone ? undefined : <Button variant="outline" onClick={askBot}>{t('dashboard.askBot')}</Button>} />
          ) : (
            <div
              ref={gridRef}
              className={cn('relative', stacked && 'flex flex-col gap-3', drag && 'select-none')}
              style={stacked ? undefined : { height }}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={end}
            >
              {target && !stacked ? (
                <div aria-hidden className="pointer-events-none absolute rounded-card border-2 border-dashed border-[color-mix(in_srgb,var(--ab-accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--ab-accent)_8%,transparent)] transition-[left,top,width,height] duration-150 ease-out" style={px(target)} />
              ) : null}
              {width > 0 ? (stacked ? [...cards].sort((a, b) => a.y - b.y || a.x - b.x) : cards).map((card) => {
                const b = byId.get(card.id) ?? card;
                const dragged = drag?.id === card.id ? drag : null;
                // the one in hand: where the pointer has it (moving), or its new size as it is dragged out (resizing)
                const style = stacked ? { height: Math.max(2, b.h) * ROW_H } : dragged ? (dragged.mode === 'move'
                  ? { ...px(dragged.from), left: px(dragged.from).left + dragged.dx, top: px(dragged.from).top + dragged.dy }
                  : { ...px(dragged.from), width: Math.max(2 * colW + GAP, px(dragged.from).width + dragged.dx), height: Math.max(ROW_H, px(dragged.from).height + dragged.dy) })
                  : px(b);
                return (
                  <CardFrame
                    key={card.id}
                    card={card}
                    bot={card.botId ? botsById.get(card.botId) : undefined}
                    style={style}
                    stacked={stacked}
                    active={drag?.id === card.id}
                    moving={!!drag}
                    onMoveStart={(e) => begin(e, card, 'move')}
                    onSizeStart={(e) => begin(e, card, 'size')}
                  />
                );
              }) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** A card's background and colours by its look (the accent: its colour, else the theme's). */
function lookStyle(card: DashboardCard): { className: string; style: React.CSSProperties } {
  const accent = card.color ?? 'var(--ab-accent)';
  switch (card.look) {
    case 'tint': return { className: '', style: { background: `color-mix(in srgb, ${accent} 13%, transparent)` } };
    case 'gradient': return { className: '', style: { background: `linear-gradient(140deg, color-mix(in srgb, ${accent} 34%, transparent), color-mix(in srgb, ${accent} 5%, transparent) 70%)` } };
    case 'solid': return {
      className: '',
      // the text turns light on the filled card
      style: { background: accent, ['--ab-fg' as string]: '#fff', ['--ab-fg-2' as string]: 'rgba(255,255,255,.92)', ['--ab-muted' as string]: 'rgba(255,255,255,.72)', ['--ab-border' as string]: 'rgba(255,255,255,.25)', ['--ab-accent' as string]: '#fff' },
    };
    case 'outline': return { className: 'bg-transparent', style: { boxShadow: `inset 0 0 0 1.5px color-mix(in srgb, ${accent} 55%, transparent)` } };
    default: return { className: 'bg-[color-mix(in_srgb,var(--ab-fg)_4.5%,transparent)]', style: {} };
  }
}

function CardFrame({ card, bot, style, stacked, active, moving, onMoveStart, onSizeStart }: {
  card: DashboardCard; bot: Bot | undefined; style: React.CSSProperties; stacked: boolean; active: boolean; moving: boolean;
  onMoveStart: (e: ReactPointerEvent) => void; onSizeStart: (e: ReactPointerEvent) => void;
}) {
  const t = useT();
  const now = useNow(60_000);
  const [busy, setBusy] = useState(false);
  const r = card.refresh;
  const refresh = async () => { setBusy(true); await call('dashboard.refresh', { id: card.id }, { errorTitle: t('dashboard.refreshFailed') }); setBusy(false); };
  const look = lookStyle(card);
  // a card that shows only its content: the title bar and footer come over it on hover
  const bare = !!card.hideTitle;
  const bar = (
    <div onPointerDown={onMoveStart} className={cn('flex shrink-0 items-center gap-2 px-4 pt-3 pb-1', !stacked && 'cursor-grab active:cursor-grabbing',
      bare && 'absolute inset-x-0 top-0 z-[1] pb-3 opacity-0 transition-opacity duration-150 group-hover/card:opacity-100 bg-[linear-gradient(to_bottom,var(--ab-content)_30%,transparent)]')}>
      {card.icon ? <span aria-hidden className="shrink-0 text-[15px] leading-none">{card.icon}</span>
        : card.color && (!card.look || card.look === 'plain') ? <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: card.color }} /> : null}
      <h2 className="min-w-0 flex-1 truncate text-ui font-semibold text-fg-2">{card.title}</h2>
      {busy ? <Spinner size={12} className="text-muted" /> : null}
      <Menu
        align="end"
        items={[
          ...(r ? [{ label: t('dashboard.refresh'), icon: RefreshCw, onSelect: () => void refresh() }] : []),
          { label: t('dashboard.remove'), icon: Trash2, danger: true, onSelect: () => void call('dashboard.remove', { id: card.id }, { errorTitle: t('dashboard.saveFailed') }) },
        ]}
        trigger={(p) => (
          <button {...p} type="button" aria-label={t('dashboard.cardMenu', { name: card.title })} className="grid size-6 place-items-center rounded-md text-muted opacity-0 outline-none group-hover/card:opacity-100 hover:bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] hover:text-fg focus-visible:opacity-100 aria-expanded:opacity-100">
            <Icon icon={MoreHorizontal} size={15} />
          </button>
        )}
      />
    </div>
  );
  return (
    <section
      aria-label={card.title}
      style={{ ...look.style, ...style }}
      className={cn(
        'ab-edge squircle group/card flex min-w-0 flex-col overflow-hidden rounded-card',
        look.className,
        !stacked && 'absolute',
        !stacked && !active && 'transition-[left,top,width,height] duration-200 ease-[cubic-bezier(.2,.8,.2,1)]',
        active && 'z-10 scale-[1.01] shadow-[0_18px_50px_-14px_rgba(0,0,0,0.5)]',
      )}
    >
      {bar}
      <div className={cn('min-h-0 flex-1 overflow-hidden [container-type:size]', bare ? 'p-0' : 'px-4 pb-2')}><CardBody card={card} still={!moving} /></div>
      {bare ? null : (
        <footer className="flex shrink-0 items-center gap-1.5 px-4 pb-2.5 text-[11px] text-muted">
          {bot ? <BotAvatar bot={bot} size={14} still /> : null}
          <span className="min-w-0 truncate">
            {r?.lastError ? <span className="text-danger">{t('dashboard.refreshFailed')}</span>
              : r ? t('dashboard.refreshes', { when: timeAgo(r.lastAt ?? card.updatedAt, now), every: r.everyMin })
                : t('dashboard.updatedAt', { when: timeAgo(card.updatedAt, now) })}
          </span>
        </footer>
      )}
      {!stacked ? (
        <span
          role="presentation"
          onPointerDown={onSizeStart}
          className="absolute end-0 bottom-0 z-[2] size-4 cursor-nwse-resize opacity-0 group-hover/card:opacity-100"
          style={{ background: 'linear-gradient(135deg, transparent 50%, color-mix(in srgb, var(--ab-fg) 28%, transparent) 50%)', borderBottomRightRadius: 'inherit' }}
        />
      ) : null}
    </section>
  );
}

const TONE: Record<string, string> = { ok: 'var(--ab-success)', warn: 'var(--ab-warning)', bad: 'var(--ab-danger)', info: 'var(--ab-accent)' };

function CardBody({ card, still }: { card: DashboardCard; still: boolean }) {
  const accent = card.look === 'solid' ? '#fff' : card.color ?? 'var(--ab-accent)';
  if (card.kind === 'number' && card.number) {
    const n = card.number;
    const tone = n.trend === 'up' ? 'text-[var(--ab-success)]' : n.trend === 'down' ? 'text-danger' : 'text-muted';
    const spark = n.spark && n.spark.length > 1;
    return (
      <div className="flex h-full min-h-0 flex-col justify-center gap-[3cqh]">
        <div className="flex min-w-0 items-baseline gap-1.5">
          {/* the value grows with the card: its height and its width, whichever is shorter */}
          <span className="truncate font-display leading-none font-semibold tracking-heading tabular-nums"
            style={{ color: card.look === 'solid' ? 'var(--ab-fg)' : card.color ?? 'var(--ab-fg)', fontSize: spark ? 'clamp(20px, min(30cqh, 15cqw), 110px)' : 'clamp(22px, min(46cqh, 17cqw), 140px)' }}>{n.value}</span>
          {n.unit ? <span className="text-muted" style={{ fontSize: 'clamp(12px, min(12cqh, 5cqw), 28px)' }}>{n.unit}</span> : null}
        </div>
        {n.delta || n.caption ? (
          <div className="flex min-w-0 items-center gap-2 text-note">
            {n.delta ? <span className={cn('shrink-0 font-semibold tabular-nums', tone)}>{n.trend === 'up' ? '↑ ' : n.trend === 'down' ? '↓ ' : ''}{n.delta}</span> : null}
            {n.caption ? <span className="truncate text-muted">{n.caption}</span> : null}
          </div>
        ) : null}
        {spark ? <div className="h-[24cqh] min-h-4 shrink-0"><Sparkline values={n.spark!} color={accent} /></div> : null}
      </div>
    );
  }
  if (card.kind === 'chart' && card.chart) return <DashboardChart chart={card.chart} accent={card.look === 'solid' ? undefined : card.color} />;
  if (card.kind === 'note' && card.note) return <div className="selectable h-full overflow-y-auto text-copy"><ChatMarkdown text={card.note.markdown} /></div>;
  if (card.kind === 'progress' && card.progress) return <ProgressBody progress={card.progress} accent={accent} />;
  if (card.kind === 'html' && card.html) return <HtmlBody html={card.html.html} title={card.title} still={still} />;
  if (card.kind === 'image' && card.image) return <ImageBody image={card.image} title={card.title} />;
  if (card.kind === 'table' && card.table) {
    const tb = card.table;
    return (
      <div className="selectable h-full overflow-auto">
        <table className="w-full border-collapse text-note">
          <thead><tr>{tb.columns.map((c, i) => <th key={i} className="sticky top-0 border-b border-[var(--ab-border)] bg-[var(--ab-surface,var(--ab-content))] px-2 py-1.5 text-start font-semibold text-fg-2">{c}</th>)}</tr></thead>
          <tbody>{tb.rows.map((row, i) => <tr key={i} className="border-b border-[color-mix(in_srgb,var(--ab-fg)_6%,transparent)] last:border-0">{row.map((v, j) => <td key={j} className="px-2 py-1.5 text-fg-2">{v}</td>)}</tr>)}</tbody>
        </table>
      </div>
    );
  }
  if (card.kind === 'list' && card.list) {
    return (
      <ul className="selectable flex h-full flex-col gap-1.5 overflow-y-auto text-copy">
        {card.list.items.map((it, i) => (
          <li key={i} className="flex min-w-0 items-start gap-2">
            {it.icon ? <span aria-hidden className="w-4 shrink-0 text-center leading-[1.45]">{it.icon}</span>
              : it.tone ? <span aria-hidden className="mt-[7px] size-2 shrink-0 rounded-full" style={{ background: TONE[it.tone], boxShadow: `0 0 0 3px color-mix(in srgb, ${TONE[it.tone]} 22%, transparent)` }} />
                : <span aria-hidden className={cn('mt-[7px] size-2 shrink-0 rounded-full', it.done ? 'bg-[var(--ab-success)]' : 'border border-[color-mix(in_srgb,var(--ab-fg)_35%,transparent)]')} />}
            <span className={cn('min-w-0 flex-1', it.done && 'text-muted line-through')}>{it.text}</span>
            {it.meta ? <span className="shrink-0 text-note text-muted">{it.meta}</span> : null}
          </li>
        ))}
      </ul>
    );
  }
  // waiting for its first refresh
  return <div className="flex h-full items-center justify-center"><Spinner size={14} className="text-muted" /></div>;
}
