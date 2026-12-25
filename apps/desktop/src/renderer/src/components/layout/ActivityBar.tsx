/**
 * The activity bar: a slim column at the window's left edge, before the bots' list, with one icon per page
 * (2026-12-05, the owner's pick of "option 1"): Discussions (the bots and their chats), the Library (every picture
 * shared with the bots or by them), Planning (the routines on a calendar) and the Marketplace (Apps, more to come).
 * The page on screen has a pill behind its icon that slides from one to the next (motion's shared layout), and a bar
 * at the edge. The bots' list shows with Discussions only; the other pages take the whole window beside the bar.
 * At its foot, the computer picker and the account (once the sidebar's foot, 2026-12-05; Connect apps went: the
 * Marketplace's icon opens the same page).
 */
import { motion } from 'motion/react';
import { create } from 'zustand';
import { useT } from '../../lib/i18n';
import { IS_MAC } from '../../lib/platform';
import { setState, ui, useStore, WIDE_PAGES, type MainPage } from '../../lib/store';
import { Icon, Menu, Tooltip, cn } from '../ui';
import { Album, Calendar, Check, Chats, Gauge, LayoutDashboard, MoreHorizontal, Search, Store, type LucideIcon } from '../ui/icons';
import { Journal } from '../ui/icons';
import { ComputerMenu } from '../../features/cloud/ComputerMenu';
import { AccountButton } from './Sidebar';

export type ActivityPage = 'chats' | 'search' | 'dashboard' | 'library' | 'planning' | 'usage' | 'journal' | 'marketplace';

const PAGES: { id: ActivityPage; icon: LucideIcon; label: string }[] = [
  { id: 'chats', icon: Chats, label: 'nav.page.chats' },
  { id: 'search', icon: Search, label: 'common.search' },
  { id: 'dashboard', icon: LayoutDashboard, label: 'nav.page.dashboard' },
  { id: 'library', icon: Album, label: 'nav.page.library' },
  { id: 'planning', icon: Calendar, label: 'nav.page.planning' },
  { id: 'usage', icon: Gauge, label: 'nav.page.usage' },
  { id: 'journal', icon: Journal, label: 'nav.page.journal' },
];
/** the Marketplace sits at the foot, over the computer picker (2026-12-10, the owner's call) */
const MARKETPLACE = { id: 'marketplace' as const, icon: Store, label: 'nav.page.marketplace' };

/**
 * Pages the bar can leave out, to keep it short (2026-12-10): those left out are under ⋯, which also says which show.
 * Search, the Dashboard and the Library start out there; Discussions always shows.
 */
const HIDDEN_KEY = 'appubot:activityHidden';
const HIDDEN_DEFAULT: ActivityPage[] = ['search', 'dashboard', 'library', 'journal'];
/** the pages the person's list was made with: a page added since starts as its default says (the Journal, hidden) */
const KNOWN_KEY = 'appubot:activityKnown';
function readHidden(): ActivityPage[] {
  try {
    const raw = localStorage.getItem(HIDDEN_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : null;
    if (!Array.isArray(list)) return HIDDEN_DEFAULT;
    const kept = list.filter((x): x is ActivityPage => PAGES.some((p) => p.id === x && p.id !== 'chats'));
    const known = JSON.parse(localStorage.getItem(KNOWN_KEY) ?? '["chats","search","dashboard","library","planning","usage"]') as string[];
    return [...kept, ...HIDDEN_DEFAULT.filter((id) => !known.includes(id) && !kept.includes(id))];
  } catch { return HIDDEN_DEFAULT; }
}
export const useActivityHidden = create<{ hidden: ActivityPage[] }>()(() => ({ hidden: readHidden() }));
export function toggleActivityPage(id: ActivityPage): void {
  if (id === 'chats') return;
  const cur = useActivityHidden.getState().hidden;
  const hidden = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
  useActivityHidden.setState({ hidden });
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden)); localStorage.setItem(KNOWN_KEY, JSON.stringify(PAGES.map((p) => p.id))); } catch { /* no storage */ }
}

/** the activity page on screen: any page that isn't one of the bar's own is the chats' */
export const activityOf = (p: MainPage | null): ActivityPage => (p && WIDE_PAGES.has(p) ? (p as ActivityPage) : 'chats');

export function openActivity(page: ActivityPage): void {
  if (page === 'chats') { setState({ mainPage: null, settingsSection: null, settingsTarget: null }); return; }
  if (page === 'marketplace') { ui.openApps(); return; }
  ui.openPage(page);
}

export function ActivityBar() {
  const t = useT();
  // Settings opens from the account picture at the foot, not a page of the bar: no icon lights up while it is open
  const on = useStore((s) => (s.settingsSection !== null ? null : activityOf(s.mainPage)));
  // what needs the person on the chats' icon: a question or an approval waiting, else unread replies
  const needs = useStore((s) => s.pendingPermissions.length > 0);
  const unread = useStore((s) => Object.keys(s.unread).length > 0);
  const hidden = useActivityHidden((s) => s.hidden);
  const shown = PAGES.filter((p) => !hidden.includes(p.id));
  const tucked = PAGES.filter((p) => hidden.includes(p.id));
  const moreLabel = t('nav.more');
  const tuckedOn = tucked.some((p) => p.id === on);
  const pageButton = (p: { id: ActivityPage; icon: LucideIcon; label: string }, i: number) => {
    const here = p.id === on;
    const label = t(p.label);
    return (
      <Tooltip key={p.id} label={label} side="right" always>
        <motion.button
          type="button"
          aria-label={label}
          aria-current={here ? 'page' : undefined}
          onClick={() => openActivity(p.id)}
          initial={{ opacity: 0, x: -10 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: 0.04 * i, type: 'spring', stiffness: 420, damping: 30 }}
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.92 }}
          className={cn('no-drag squircle relative grid size-10 place-items-center rounded-[12px] outline-none focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]', here ? 'text-fg' : 'text-muted hover:text-fg-2')}
        >
          {here ? <motion.span layoutId="activity-pill" aria-hidden transition={{ type: 'spring', stiffness: 520, damping: 38 }} className="ab-edge absolute inset-0 rounded-[12px] bg-surface-2" /> : null}
          <span className="relative grid place-items-center"><Icon icon={p.icon} size={20} /></span>
        </motion.button>
      </Tooltip>
    );
  };
  return (
    <nav aria-label={t('nav.pages')} className={cn('drag flex w-[58px] shrink-0 flex-col items-center gap-1.5', IS_MAC ? 'pt-[46px]' : 'pt-3')}>
      {shown.map((p, i) => {
        const here = p.id === on;
        const label = t(p.label);
        return (
          <Tooltip key={p.id} label={label} side="right" always>
            <motion.button
              type="button"
              aria-label={label}
              aria-current={here ? 'page' : undefined}
              onClick={() => openActivity(p.id)}
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.04 * i, type: 'spring', stiffness: 420, damping: 30 }}
              whileHover={{ scale: 1.06 }}
              whileTap={{ scale: 0.92 }}
              className={cn(
                'no-drag squircle relative grid size-10 place-items-center rounded-[12px] outline-none focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]',
                here ? 'text-fg' : 'text-muted hover:text-fg-2',
              )}
            >
              {here ? (
                <>
                  <motion.span layoutId="activity-pill" aria-hidden transition={{ type: 'spring', stiffness: 520, damping: 38 }} className="ab-edge absolute inset-0 rounded-[12px] bg-surface-2" />
                  <motion.span layoutId="activity-edge" aria-hidden transition={{ type: 'spring', stiffness: 520, damping: 38 }} className="absolute -start-[9px] top-2 bottom-2 w-[3px] rounded-full bg-fg" />
                </>
              ) : null}
              <motion.span
                key={here ? 'on' : 'off'}
                className="relative grid place-items-center"
                initial={here ? { scale: 0.7, rotate: -12 } : false}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ type: 'spring', stiffness: 500, damping: 18 }}
              >
                <Icon icon={p.icon} size={20} />
              </motion.span>
              {p.id === 'chats' && !here && (needs || unread) ? (
                <span aria-hidden className={cn('absolute end-1.5 top-1.5 size-2 rounded-full ring-2 ring-[var(--ab-coat-solid,var(--ab-bg))]', needs ? 'bg-attention' : 'bg-unread')} />
              ) : null}
            </motion.button>
          </Tooltip>
        );
      })}
      {/* ⋯: the pages left out of the bar, and which ones show */}
      <Menu
        align="start"
        items={[
          ...tucked.map((p) => ({ label: t(p.label), icon: p.icon, current: p.id === on, onSelect: () => openActivity(p.id) })),
          ...(tucked.length ? ['separator' as const] : []),
          {
            label: t('nav.customize'), icon: MoreHorizontal, onSelect: () => undefined,
            items: PAGES.filter((p) => p.id !== 'chats').map((p) => ({ label: t(p.label), icon: p.icon, hint: hidden.includes(p.id) ? undefined : <Icon icon={Check} size={13} className="text-accent" />, onSelect: () => toggleActivityPage(p.id) })),
          },
        ]}
        trigger={(tp) => (
          <Tooltip label={moreLabel} side="right" always>
            <button type="button" aria-label={moreLabel} {...tp} className={cn('no-drag squircle relative grid size-10 place-items-center rounded-[12px] outline-none hover:text-fg-2 focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]', tuckedOn ? 'bg-surface-2 text-fg ab-edge' : 'text-muted')}>
              <Icon icon={MoreHorizontal} size={20} />
            </button>
          </Tooltip>
        )}
      />
      {/* at the foot: the Marketplace, the computer on screen (its menu switches) and who you are (Settings, the account) */}
      <motion.div
        className="no-drag mt-auto flex flex-col items-center gap-2.5 pb-3"
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.2, type: 'spring', stiffness: 380, damping: 30 }}
      >
        {pageButton(MARKETPLACE, 0)}
        <ComputerMenu rail />
        <AccountButton compact />
      </motion.div>
    </nav>
  );
}
