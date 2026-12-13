/**
 * The Dashboard's pages (2026-12-13): tabs in the page's bar, the person's own pages and the bots' spaces (a page
 * with `botId` wears its bot's face). Click one to show it, double-click to rename it, its ⋯ to rename or remove it;
 * + makes a page, empty or a bot's. The page on screen is remembered per window.
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Dashboard, DashboardPage } from '@appubot/protocol';
import { MoreHorizontal, Pencil, Plus, Trash2 } from '../../components/ui/icons';
import { BotAvatar, Button, Icon, Menu, cn } from '../../components/ui';
import { confirm, toastCallError } from '../../lib/actions';
import { rpc } from '../../lib/gateway';
import { remember } from '../../lib/remembered';
import { useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';

const PAGE_KEY = 'appubot.dashboard.page';
const KEY = 'dashboard';
/** a board from before pages: one page */
const ONE_PAGE: DashboardPage[] = [{ id: 'main', name: '' }];

export const pagesOf = (d: Dashboard | null | undefined): DashboardPage[] => (d?.pages?.length ? d.pages : ONE_PAGE);
/** the page a card is on (a card from before pages: the first) */
export const cardPage = (c: { pageId?: string }, pages: readonly DashboardPage[]): string =>
  (c.pageId && pages.some((p) => p.id === c.pageId) ? c.pageId : pages[0]!.id);

/** the page on screen, kept across visits */
export function useCurrentPage(pages: readonly DashboardPage[]): [DashboardPage, (id: string) => void] {
  const [id, setId] = useState<string>(() => { try { return localStorage.getItem(PAGE_KEY) ?? ''; } catch { return ''; } });
  const pick = (next: string) => {
    setId(next);
    try { localStorage.setItem(PAGE_KEY, next); } catch { /* private mode */ }
  };
  return [pages.find((p) => p.id === id) ?? pages[0]!, pick];
}

/** the pages, for a card's "Move to" menu */
export const PagesContext = createContext<{ pages: DashboardPage[]; current: string }>({ pages: ONE_PAGE, current: 'main' });
export const usePages = () => useContext(PagesContext);

const save = (p: Promise<Dashboard>): Promise<Dashboard | undefined> => p.then((d) => { remember(KEY, d); return d; }, (e: unknown) => { toastCallError(e); return undefined; });

export function PageTabs({ pages, current, onPick }: { pages: DashboardPage[]; current: DashboardPage; onPick: (id: string) => void }) {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const [editing, setEditing] = useState<string | null>(null);
  const name = (p: DashboardPage, i: number) => p.name || (i === 0 ? t('nav.page.dashboard') : t('dashboard.pages.untitled'));
  const add = async (botId?: string) => {
    const d = await save(rpc('dashboard.addPage', { name: botId ? '' : t('dashboard.pages.new'), ...(botId ? { botId } : {}) }) as Promise<Dashboard & { added: string }>);
    const added = (d as (Dashboard & { added?: string }) | undefined)?.added;
    if (added) { onPick(added); if (!botId) setEditing(added); }
  };
  const remove = (p: DashboardPage, i: number) => confirm({
    title: t('dashboard.pages.removeTitle', { name: name(p, i) }),
    body: t('dashboard.pages.removeBody'),
    confirmLabel: t('dashboard.pages.remove'),
    danger: true,
    onConfirm: async () => { await save(rpc('dashboard.removePage', { id: p.id })); },
  });
  const withoutPage = bots.filter((b) => !pages.some((p) => p.botId === b.id));

  return (
    <div role="tablist" aria-label={t('dashboard.pages.label')} className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
      {pages.map((p, i) => {
        const on = p.id === current.id;
        const bot = p.botId ? bots.find((b) => b.id === p.botId) : undefined;
        if (editing === p.id) return <RenameField key={p.id} value={name(p, i)} onDone={(v) => { setEditing(null); if (v !== null && v !== name(p, i)) void save(rpc('dashboard.renamePage', { id: p.id, name: v })); }} />;
        return (
          <div key={p.id} className={cn('group/tab flex h-8 shrink-0 items-center rounded-full', on ? 'bg-surface-2 text-fg' : 'text-muted hover:bg-[color-mix(in_srgb,var(--ab-fg)_5%,transparent)] hover:text-fg-2')}>
            <button
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => onPick(p.id)}
              onDoubleClick={() => setEditing(p.id)}
              className={cn('ab-press flex h-full max-w-[14rem] items-center gap-1.5 rounded-full text-ui font-medium outline-none focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]', bot ? 'ps-1' : 'ps-3', on ? 'pe-1' : 'pe-3')}
            >
              {bot ? <BotAvatar bot={bot} size={22} still /> : null}
              <span className="truncate">{name(p, i)}</span>
            </button>
            {on ? (
              <Menu
                align="start"
                items={[
                  { label: t('dashboard.pages.rename'), icon: Pencil, onSelect: () => setEditing(p.id) },
                  ...(pages.length > 1 ? [{ label: t('dashboard.pages.remove'), icon: Trash2, danger: true, onSelect: () => remove(p, i) }] : []),
                ]}
                trigger={(tp) => (
                  <button {...tp} type="button" aria-label={t('dashboard.pages.more', { name: name(p, i) })} className="me-1 grid size-6 place-items-center rounded-full text-muted outline-none hover:bg-fg/[.08] hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]">
                    <Icon icon={MoreHorizontal} size={14} />
                  </button>
                )}
              />
            ) : null}
          </div>
        );
      })}
      <Menu
        align="start"
        items={[
          { label: t('dashboard.pages.new'), icon: Plus, onSelect: () => void add() },
          ...(withoutPage.length ? ['separator' as const, ...withoutPage.map((b) => ({ label: t('dashboard.pages.forBot', { name: b.name }), leading: <BotAvatar bot={b} size={18} still />, onSelect: () => void add(b.id) }))] : []),
        ]}
        trigger={(tp) => (
          <Button {...tp} variant="ghost" size="icon-sm" aria-label={t('dashboard.pages.add')} className="shrink-0 text-muted">
            <Icon icon={Plus} size={15} />
          </Button>
        )}
      />
    </div>
  );
}

function RenameField({ value, onDone }: { value: string; onDone: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { ref.current?.select(); }, []);
  const finish = (out: string | null) => { if (done.current) return; done.current = true; onDone(out); };
  return (
    <input
      ref={ref}
      value={v}
      maxLength={40}
      autoFocus
      onChange={(e) => setV(e.target.value)}
      onBlur={() => finish(v.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(v.trim() || null);
        if (e.key === 'Escape') finish(null);
      }}
      className="h-8 w-40 shrink-0 rounded-full bg-surface-2 px-3 text-ui font-medium text-fg outline-none shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_22%,transparent)]"
    />
  );
}
