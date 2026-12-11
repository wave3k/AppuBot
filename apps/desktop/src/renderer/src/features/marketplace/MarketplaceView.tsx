/**
 * The Marketplace (the activity bar's last page, 2026-12-05): what bots can be given, in pages of their own behind
 * a second row of tabs. For now one page, Apps: the directory of apps to connect (features/apps/AppsView.tsx, once a
 * dialog over the chat). More pages (skills, characters, bots…) take a tab of their own in `TABS`.
 */
import { useState } from 'react';
import { motion } from 'motion/react';
import { AppsAdd } from '../../components/ui/icons';
import { Icon, cn } from '../../components/ui';
import { useT } from '../../lib/i18n';
import { AppsBody, AppsConnectedLink } from '../apps/AppsView';

type Tab = 'apps';
const TABS: { id: Tab; label: string; icon: typeof AppsAdd }[] = [{ id: 'apps', label: 'marketplace.tab.apps', icon: AppsAdd }];

export function MarketplaceView() {
  const t = useT();
  const [tab, setTab] = useState<Tab>('apps');
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="relative shrink-0 overflow-hidden px-8 pt-2">
        {/* two soft lights drifting behind the title */}
        <span aria-hidden className="ab-drift pointer-events-none absolute -top-24 end-[8%] size-[300px] rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,var(--ab-primary)_28%,transparent),transparent_70%)]" />
        <span aria-hidden className="ab-drift-2 pointer-events-none absolute -top-32 end-[30%] size-[240px] rounded-full bg-[radial-gradient(circle,color-mix(in_srgb,#c084fc_22%,transparent),transparent_70%)]" />
        <div className="relative flex items-center gap-4">
          <div className="ab-fade-up min-w-0 flex-1">
            <p className="max-w-[560px] text-copy text-muted">{t('marketplace.subtitle')}</p>
          </div>
          <div className="no-drag"><AppsConnectedLink /></div>
        </div>
        {/* the Marketplace's own pages */}
        <nav aria-label={t('marketplace.pages')} className="no-drag relative mt-4 flex gap-1 border-b border-[var(--ab-hairline)]">
          {TABS.map((x) => {
            const on = tab === x.id;
            return (
              <button
                key={x.id}
                type="button"
                aria-current={on ? 'page' : undefined}
                onClick={() => setTab(x.id)}
                className={cn('relative flex h-10 items-center gap-2 px-3 text-copy font-semibold outline-none', on ? 'text-fg' : 'text-muted hover:text-fg-2')}
              >
                <Icon icon={x.icon} size={16} />
                {t(x.label)}
                {on ? <motion.span layoutId="market-tab" className="absolute inset-x-2 -bottom-px h-[2.5px] rounded-full bg-fg" transition={{ type: 'spring', stiffness: 520, damping: 38 }} /> : null}
              </button>
            );
          })}
        </nav>
      </header>
      <motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }} className="flex min-h-0 flex-1 flex-col pt-4">
        {tab === 'apps' ? <AppsBody /> : null}
      </motion.div>
    </div>
  );
}
