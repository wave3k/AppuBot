import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../ui';
import type { LucideIcon } from '../ui/icons';

/** where a page puts its own line (its subtitle, a count, a button) in the bar at its top */
const SlotContext = createContext<HTMLElement | null>(null);

/**
 * A page's bar (2026-12-13, "the floating name hides what scrolls under it"): its icon and name at the start, then the
 * page's own line (`PageBar`), in a strip of its own over the page; the page scrolls below it and nothing runs under it.
 * 56px, a drag region like the chat's header (its buttons and fields are not).
 */
export function PageHeader({ icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <SlotContext.Provider value={slot}>
      <header className="app-header drag flex h-14 shrink-0 items-center gap-4 ps-8" style={{ paddingRight: 'calc(24px + var(--wco-right))' }}>
        <h1 className="flex shrink-0 items-center gap-2 text-copy font-semibold text-fg">
          <Icon icon={icon} size={17} className="shrink-0 text-fg-2" />
          <span className="max-w-[16rem] truncate">{title}</span>
        </h1>
        <div ref={setSlot} className="flex min-w-0 flex-1 items-center gap-3" />
      </header>
      {children}
    </SlotContext.Provider>
  );
}

/** a page's own line in its bar (its subtitle, a count, a button); in place where the page has no bar */
export function PageBar({ children }: { children: ReactNode }) {
  const slot = useContext(SlotContext);
  const line = <div className="no-drag ab-fade-up flex min-w-0 flex-1 items-center gap-3">{children}</div>;
  return slot ? createPortal(line, slot) : null;
}

/** a page's subtitle in its bar: one quiet line, cut short when the window is narrow */
export const PAGE_SUBTITLE = 'min-w-0 truncate text-ui text-muted';

/** a page's column: the width of Settings' pages, centred */
export const PAGE_COLUMN = 'mx-auto w-full max-w-[720px] px-6';
/** a section's name over its rows: the palette's group label */
export const PAGE_LABEL = 'px-2.5 pt-5 pb-1 text-note font-medium text-muted/80 first:pt-1';
/** a row: the side panel's thread row (rounded rectangle, a light fill under the pointer, the darker one pressed) */
export const PAGE_ROW = 'squircle flex w-full min-w-0 items-center gap-3 rounded-row px-2.5 py-2 text-start outline-none hover:bg-[color-mix(in_srgb,var(--ab-fg)_4.5%,transparent)] active:bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--ab-fg)_4.5%,transparent)]';
