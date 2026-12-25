// The side panel's row of tabs, one per open pane, and the + that adds another (the way OpenBot's panel does it).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Plus, X } from '../ui/icons';
import { Icon, Menu, Tooltip, cn } from '../ui';
import { useT } from '../../lib/i18n';
import { paneInfo, type Pane, type PaneInfo } from './panes';

/** what a tab with its name takes, about */
const TAB_ROOM = 112;
/** and one with its icon only */
const ICON_TAB = 28;

export function PaneTabs({ open, active, available, onPick, onClose, onAdd }: {
  /** the open panes, in tab order */
  open: readonly Pane[];
  /** the one on screen (null on the launcher) */
  active: Pane | null;
  /** every pane that could be opened */
  available: readonly PaneInfo[];
  onPick: (p: Pane) => void;
  onClose: (p: Pane) => void;
  onAdd: (p: Pane) => void;
}) {
  const t = useT();
  const closed = available.filter((p) => !open.includes(p.id));
  // the tab on screen stays in view when the row scrolls
  const row = useRef<HTMLDivElement>(null);
  // a row short of room keeps its name on the tab on screen only
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const compact = width > 0 && width < open.length * TAB_ROOM;
  // not even room for its name beside the others' icons: the tab on screen is its icon too
  const tiny = width > 0 && width - (open.length - 1) * ICON_TAB < TAB_ROOM - ICON_TAB;
  useEffect(() => { row.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [active, open.length, width]);
  return (
    <div className="no-drag flex min-w-0 flex-1 items-center gap-1">
      <div ref={row} role="tablist" aria-label={t('nav.panel.tabs')} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
        {open.map((id) => {
          const p = paneInfo(id);
          const on = id === active;
          const name = t(p.label);
          return (
            <div key={id} className={cn('group/tab ab-pill squircle relative flex h-7 items-center rounded-control-sm', compact && on && !tiny ? 'min-w-0 shrink' : 'shrink-0', open.length > 1 && 'max-w-[140px]', on ? 'bg-surface-3 text-fg' : 'text-muted hover:text-fg')}>
              <button type="button" role="tab" aria-selected={on} onClick={() => onPick(id)} title={name} className="flex h-full min-w-0 items-center gap-1.5 ps-2 pe-1 text-ui font-medium focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_35%,transparent)]">
                <Icon icon={p.icon} size={14} className="shrink-0" />
                <span className={tiny || (compact && !on) ? 'sr-only' : 'truncate'}>{name}</span>
              </button>
              <button type="button" aria-label={t('nav.panel.closePane', { name })} title={t('nav.panel.closePane', { name })} onClick={() => onClose(id)} className={cn('me-1 grid size-5 shrink-0 place-items-center rounded-full hover:bg-fg/10', compact && !on && 'hidden', on ? 'opacity-70' : 'opacity-0 group-hover/tab:opacity-70 focus-visible:opacity-70')}>
                <Icon icon={X} size={11} />
              </button>
            </div>
          );
        })}
      </div>
      {closed.length ? (
        <Menu
          align="end"
          items={closed.map((p) => ({ label: t(p.label), icon: p.icon, onSelect: () => onAdd(p.id) }))}
          trigger={(props) => (
            <Tooltip label={t('nav.panel.addPane')}>
              <button type="button" {...props} aria-label={t('nav.panel.addPane')} className="ab-pill squircle grid size-7 shrink-0 place-items-center rounded-control-sm text-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_35%,transparent)]">
                <Icon icon={Plus} size={15} />
              </button>
            </Tooltip>
          )}
        />
      ) : null}
    </div>
  );
}
