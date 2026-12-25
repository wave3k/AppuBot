import { AnimatePresence, motion } from 'motion/react';
import { Maximize2, Minimize2, X } from '../ui/icons';
import { useEffect, useState } from 'react';
import { Button, Tooltip } from '../ui';
import { SIDEBAR_RAIL, selectSelectedBot, setState, ui, useStore, type RightTab } from '../../lib/store';
import { BotPanel } from '../../features/bots/BotPanel';
import { ThreadsPanel } from '../../features/chat/ThreadsPanel';
import { SkillsPanel } from '../../features/skills/SkillsPanel';
import { MemoryPanel } from '../../features/memory/MemoryPanel';
import { RoutinesPanel } from '../../features/routines/RoutinesPanel';
import { FilesPanel } from '../../features/files/FilesPanel';
import { ComputerPanel } from '../../features/cloud/ComputerPanel';
import { ComputerPromo } from '../../features/cloud/ComputerPromo';
import { BrowserPanel } from '../../features/browser/BrowserPanel';
import { PanelHome } from '../../features/bots/PanelHome';
import { LibraryPanel } from '../../features/library/LibraryPanel';
import { HtmlViewerPanel } from '../../features/viewer/HtmlViewerPanel';
import { useCloudLink } from '../../features/cloud/cloudClient';
import { ResizeHandle } from './ResizeHandle';
import { PaneTabs } from './PaneTabs';
import { availablePanes, isPane, type Pane } from './panes';
import { useT } from '../../lib/i18n';

/** dev: `?screen=<state>` shows the Computer tab in the browser mock (no remote computer there) */
const MOCK_SCREEN = import.meta.env.DEV && typeof location !== 'undefined' && new URLSearchParams(location.search).has('screen');

/** the chat beside the panel keeps at least this much room (a readable column) */
const CHAT_MIN = 440;
const PANEL_MIN = 280;
const PANEL_MAX = 720;

/** the chat keeps this much beside a maximized panel */
const CHAT_MAXIMIZED = 340;
/** the pages\u2019 icons, at the window\u2019s left edge (ActivityBar) */
const ACTIVITY_BAR = 58;

/** How wide the panel can be in a window this wide: what was dragged, less what the chat needs (never under PANEL_MIN). Maximized: all the room but a strip of chat. */
function panelWidth(wanted: number, windowWidth: number, sidebarWidth: number, maximized = false): number {
  if (maximized) return Math.max(PANEL_MIN, windowWidth - ACTIVITY_BAR - sidebarWidth - CHAT_MAXIMIZED);
  const room = Math.max(PANEL_MIN, windowWidth - ACTIVITY_BAR - sidebarWidth - CHAT_MIN);
  return Math.min(wanted, room, PANEL_MAX);
}

function useWindowWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return w;
}

function Body({ tab, remote }: { tab: RightTab; remote: boolean }) {
  switch (tab) {
    case 'home': return <PanelHome />;
    case 'library': return <LibraryPanel />;
    case 'viewer': return <HtmlViewerPanel />;
    case 'threads': return <ThreadsPanel />;
    case 'bot': return <BotPanel />;
    case 'skills': return <SkillsPanel />;
    case 'memory': return <MemoryPanel />;
    case 'routines': return <RoutinesPanel />;
    case 'files': return <FilesPanel />;
    case 'computer': return remote ? <ComputerPanel /> : <ComputerPromo />;
    case 'browser': return <BrowserPanel />;
  }
}

/**
 * The bot's panel beside its chat, opened and closed by the bot's name in the chat header, and the one place a bot is
 * set up (there is no editor dialog). It works the way OpenBot's side panel does (2026-12-18): a strip (the window drags
 * by it) with a tab per open pane and a + that adds another (Bot settings, Library, HTML viewer, Threads, Files, Skills,
 * Memory, Routines, Computer, and the Browser while the bot shows a page), Maximize and ✕ at its end, then the pane, which
 * takes all the rest of the panel and carries no heading of its own. The bot's avatar, name and job are the top of its
 * Bot settings pane (features/bots/BotHero.tsx). With no pane open, the launcher (features/bots/PanelHome.tsx) asks what to do.
 * A group's room has no bot of its own, so only the computer's screen (a remote computer) shows beside it, bare.
 */
export function RightPanel() {
  const t = useT();
  const wantOpen = useStore((s) => s.rightOpen);
  const remote = useCloudLink((s) => s.computer === 'cloud') || MOCK_SCREEN;
  const chosen = useStore((s) => s.rightTab);
  const panes = useStore((s) => s.rightPanes);
  const maximized = useStore((s) => s.rightMax);
  const inGroup = useStore((s) => s.selectedGroupId !== null);
  const bot = useStore(selectSelectedBot);
  // the bot's own browser has a pane only while it shows a page
  const browsing = useStore((s) => !!s.computer?.browsers?.some((b) => b.botId === s.selectedBotId));
  const available = availablePanes(browsing);
  // the open panes: those listed, and the one on screen (the dev mock sets it without listing it)
  const listed = isPane(chosen) && !panes.includes(chosen) ? [...panes, chosen] : panes;
  const open = listed.filter((p): p is Pane => isPane(p) && available.some((a) => a.id === p));
  // the pane on screen: the chosen one when it is open, else the one beside it, else the launcher
  const tab: RightTab = isPane(chosen) && open.includes(chosen) ? chosen : open[open.length - 1] ?? 'home';
  // a group's room has no bot of its own: only a remote computer's screen shows beside it
  const shown = wantOpen && (!inGroup || (tab === 'computer' && remote));
  const wanted = useStore((s) => s.rightWidth);
  const sidebar = useStore((s) => (s.sidebarFolded ? SIDEBAR_RAIL : s.sidebarWidth));
  // a narrow window: the panel gives way so the chat stays usable (the dragged width comes back as the window grows)
  const windowWidth = useWindowWidth();
  const width = panelWidth(wanted, windowWidth, sidebar, maximized);
  const maxWidth = panelWidth(PANEL_MAX, windowWidth, sidebar);
  // a window too narrow for Maximize to widen anything leaves its button's room to the tabs
  const canMaximize = maximized || panelWidth(wanted, windowWidth, sidebar, true) > width;

  // slides in from the right edge and back out (Reduce motion: it just appears, MotionConfig)
  return (
    <AnimatePresence initial={false}>
    {shown ? (
    <motion.aside
      key="panel"
      initial={{ opacity: 0, x: 28 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 28 }}
      transition={{ type: 'spring', stiffness: 440, damping: 42, opacity: { duration: 0.18 } }}
      style={{ width }}
      className="app-panel relative flex h-full shrink-0 flex-col overflow-hidden pl-1.5"
    >
      <div className="content-card flex h-full flex-col overflow-hidden" style={{ width: width - 6 }}>
        {/* at the window's right edge: clear of Windows' and Linux's window buttons (--wco-right) */}
        {/* the strip the window drags by: the panes' tabs and + at its left (a group's room has none), Maximize and ✕ at its right,
            clear of Windows' and Linux's window buttons (--wco-right) */}
        <div className="drag flex h-14 shrink-0 items-center gap-1.5 ps-3 pr-[calc(10px+var(--wco-right))]">
          {bot && !inGroup ? (
            <PaneTabs
              open={open}
              active={isPane(tab) ? tab : null}
              available={available}
              onPick={(p) => ui.openRight(p)}
              onClose={(p) => ui.closeRightPane(p)}
              onAdd={(p) => ui.openRight(p)}
            />
          ) : <span className="flex-1" />}
          {!inGroup && canMaximize ? (
            <Tooltip label={t(maximized ? 'nav.panel.restore' : 'nav.panel.maximize')}>
              <Button size="icon-sm" variant="ghost" icon={maximized ? Minimize2 : Maximize2} aria-label={t(maximized ? 'nav.panel.restore' : 'nav.panel.maximize')} aria-pressed={maximized} onClick={() => setState({ rightMax: !maximized })} className="no-drag" />
            </Tooltip>
          ) : null}
          <Tooltip label={t('nav.panel.close')}>
            <Button size="icon-sm" variant="secondary" icon={X} aria-label={t('nav.panel.close')} onClick={() => setState({ rightOpen: false })} className="no-drag" />
          </Tooltip>
        </div>
        <div className="min-h-0 flex-1"><Body tab={tab} remote={remote} /></div>
      </div>
      {maximized ? null : <ResizeHandle side="left" label={t('nav.panel.resize')} width={width} min={Math.min(320, maxWidth)} max={maxWidth} onWidth={(w) => setState({ rightWidth: w })} onReset={() => setState({ rightWidth: 380 })} />}
    </motion.aside>
    ) : null}
    </AnimatePresence>
  );
}
