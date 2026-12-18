// The side panel's launcher (2026-12-18), what it shows while no pane is open: what do you want to do? The bot's
// settings, the Library and the HTML viewer as cards with a line each, then the other panes as buttons (the way
// OpenBot's panel opens on "Open a pane").
import { ChevronRight } from '../../components/ui/icons';
import { Icon } from '../../components/ui';
import { availablePanes, paneInfo, type Pane } from '../../components/layout/panes';
import { ui, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';

const HINTS: Partial<Record<Pane, string>> = {
  bot: 'nav.panel.home.botHint',
  library: 'nav.panel.home.libraryHint',
  viewer: 'nav.panel.home.viewerHint',
};
const CARDS: Pane[] = ['bot', 'library', 'viewer'];

export function PanelHome() {
  const t = useT();
  const browsing = useStore((s) => !!s.computer?.browsers?.some((b) => b.botId === s.selectedBotId));
  const others = availablePanes(browsing).filter((p) => !CARDS.includes(p.id));
  return (
    <div className="flex h-full flex-col gap-2.5 overflow-y-auto px-4 pb-6" role="group" aria-label={t('nav.panel.launcher')}>
      <p className="px-1 pt-1 pb-1 text-ui font-medium text-muted">{t('nav.panel.home.title')}</p>
      {CARDS.map((id) => {
        const p = paneInfo(id);
        return (
          <button key={id} type="button" onClick={() => ui.openRight(id)} className="ab-pill squircle group/card no-drag flex w-full items-center gap-3 rounded-card bg-surface-2 p-3 text-start hover:bg-surface-3 focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_30%,transparent)]">
            <span className="grid size-10 shrink-0 place-items-center rounded-control bg-surface-3 text-fg-2 group-hover/card:text-fg"><Icon icon={p.icon} size={20} /></span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-copy font-semibold text-fg">{t(p.label)}</span>
              <span className="text-ui leading-snug text-muted">{t(HINTS[id]!)}</span>
            </span>
            <Icon icon={ChevronRight} size={16} className="shrink-0 text-muted" />
          </button>
        );
      })}
      <div className="mt-1 flex flex-wrap gap-1.5">
        {others.map((p) => (
          <button key={p.id} type="button" onClick={() => ui.openRight(p.id)} className="ab-pill squircle no-drag flex h-8 items-center gap-1.5 rounded-control bg-surface-2 px-2.5 text-ui font-medium text-fg-2 hover:bg-surface-3 hover:text-fg focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_30%,transparent)]">
            <Icon icon={p.icon} size={14} />{t(p.label)}
          </button>
        ))}
      </div>
    </div>
  );
}
