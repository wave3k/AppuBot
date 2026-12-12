import { CRUMB_CAPSULE, CRUMB_TEXT, HEADER_STRIP } from '../../features/chat/ChatHeader';
import { Icon, cn } from '../ui';
import type { LucideIcon } from '../ui/icons';

/**
 * A page in the chat's place (Today, Search): the chat header's strip, with the page's icon and name in the capsule
 * where a chat shows its bot (the same face, not a button).
 */
export function PageHeader({ icon, title, floating }: { icon: LucideIcon; title: string; /** over the page, taking no room of its own: the page runs up to the top and scrolls under it */ floating?: boolean }) {
  return (
    <header className={floating ? cn(HEADER_STRIP.replace(/\bdrag\b/, ''), 'pointer-events-none absolute inset-x-0 top-0 z-20') : HEADER_STRIP} style={{ paddingRight: 'calc(12px + var(--wco-right))' }}>
      <span aria-hidden />
      {/* a narrow window: the page's own first line would run under it, and the activity bar already says where you are */}
      <div className={cn(CRUMB_CAPSULE, floating && 'pointer-events-auto max-[1100px]:hidden')}>
        <h1 className="ab-edge ab-pill no-drag squircle flex h-10 min-w-0 items-center gap-2 rounded-control-lg bg-surface-2 ps-[11px] pe-[13.5px]">
          <Icon icon={icon} size={17} className="shrink-0 text-fg-2" />
          <span className={cn(CRUMB_TEXT, 'max-w-[16rem]')}>{title}</span>
        </h1>
      </div>
      <span aria-hidden />
    </header>
  );
}

/** a page's column: the width of Settings' pages, centred */
export const PAGE_COLUMN = 'mx-auto w-full max-w-[720px] px-6';
/** a section's name over its rows: the palette's group label */
export const PAGE_LABEL = 'px-2.5 pt-5 pb-1 text-note font-medium text-muted/80 first:pt-1';
/** a row: the side panel's thread row (rounded rectangle, a light fill under the pointer, the darker one pressed) */
export const PAGE_ROW = 'squircle flex w-full min-w-0 items-center gap-3 rounded-row px-2.5 py-2 text-start outline-none hover:bg-[color-mix(in_srgb,var(--ab-fg)_4.5%,transparent)] active:bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--ab-fg)_4.5%,transparent)]';
