import { useEffect, useRef, useState, type ReactNode } from 'react';
import { startServerUnread } from '../../lib/serverUnread';
import { playBotAct } from '../../lib/botActs';
import { lazyComponent } from '../../lib/lazyComponent';
import { PREFETCH_DELAY_MS, loadConversation, prefetchChats, startThread } from '../../lib/actions';
import { isDialogOpen } from '../ui';
import { useHotkey } from '../../lib/hooks';
import { getState, ui, useStore, WIDE_PAGES } from '../../lib/store';
import { motion } from 'motion/react';
import { ActivityBar } from './ActivityBar';
import { ThreadView } from '../../features/chat/ThreadView';
import { GroupView } from '../../features/groups/GroupView';
import { SearchView } from '../../features/search/SearchView';
import { PageBoundary } from './PageBoundary';
import { PageHeader } from './PageHeader';
import { Album, Calendar, Gauge, LayoutDashboard, Search, Store, type LucideIcon } from '../ui/icons';
import { Journal } from '../ui/icons';
import { useT } from '../../lib/i18n';
import { TeachBanner } from '../../features/skills/TeachBanner';
import { SupportWidget } from '../../features/support/SupportWidget';
import { useWhatsNewAutoOpen } from '../../features/whatsNew/WhatsNew';
import { useAgentUpdateNotices } from '../../features/providers/agentUpdates';
import { ReconnectBanner } from './Connection';
import { preloadDialogs } from './ModalHost';
import { RightPanel } from './RightPanel';
import { Sidebar } from './Sidebar';
import { CloudPane } from '../../features/cloud/CloudPane';
import { DesktopView } from '../../features/cloud/DesktopView';
import { BrowserViewer } from '../../features/browser/BrowserViewer';
import { MoveBotDialog } from '../../features/bots/MoveBotDialog';
import { useCloudLink, watchCloudCopies, watchCloudVisibility } from '../../features/cloud/cloudClient';
import { CloudSyncStrip } from '../../features/cloud/CloudSyncStrip';
import { markOnce } from '../../lib/perfMarks';
import { appearanceNow } from '../../lib/appearance';
import { loadMath } from '../../features/chat/Markdown';

function useShortcuts(): void {
  const cmd = (e: KeyboardEvent) => e.metaKey || e.ctrlKey;
  useHotkey((e) => cmd(e) && e.key.toLowerCase() === 'k', () => {
    const m = getState().modal;
    if (m?.kind === 'quick') ui.closeModal(); else if (!isDialogOpen()) ui.openModal({ kind: 'quick' });
  });
  useHotkey((e) => cmd(e) && e.key === ',', () => ui.openSettings());
  // ⌘N: a new thread with the selected bot (settings steps aside so you see it)
  useHotkey((e) => cmd(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n', () => {
    const s = getState();
    if (isDialogOpen() || !s.selectedBotId) return;
    if (s.settingsSection !== null) ui.closeSettings();
    void startThread(s.selectedBotId);
  });
  // ⌘1…⌘9 jump to the n-th bot
  useHotkey((e) => cmd(e) && !e.shiftKey && /^[1-9]$/.test(e.key), (e) => {
    const bot = getState().bots[Number(e.key) - 1];
    if (bot && !isDialogOpen()) ui.selectBot(bot.id);
  });
}

/** How long away before the bots are glad to see you back (ms). */
const AWAY_MS = 10 * 60_000;

/**
 * The bots greet you (chat-core BOT_ACTS, 2026-12-07): the one whose chat you open waves, and every bot hops when you
 * come back to the window after a while away.
 */
function useBotGreetings(): void {
  const botId = useStore((s) => s.selectedBotId);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (botId) playBotAct(botId, 'wave');
  }, [botId]);
  useEffect(() => {
    let awayAt = 0;
    const onChange = () => {
      if (document.visibilityState === 'hidden' || !document.hasFocus()) { awayAt ||= Date.now(); return; }
      if (awayAt && Date.now() - awayAt > AWAY_MS) playBotAct('*', 'hop');
      awayAt = 0;
    };
    document.addEventListener('visibilitychange', onChange);
    window.addEventListener('blur', onChange);
    window.addEventListener('focus', onChange);
    return () => { document.removeEventListener('visibilitychange', onChange); window.removeEventListener('blur', onChange); window.removeEventListener('focus', onChange); };
  }, []);
}

/** Mark the thread on screen read while the window has focus (a visit only counts when you can see it). */
function useReadTracking(): void {
  const threadId = useStore((s) => s.selectedThreadId);
  const isUnread = useStore((s) => !!s.selectedThreadId && !!s.unread[s.selectedThreadId]);
  // the settings page covers the chat
  const hidden = useStore((s) => s.settingsSection !== null || s.selectedGroupId !== null || s.mainPage !== null);
  useEffect(() => {
    if (!threadId || hidden) return;
    const mark = () => { if (document.hasFocus() && document.visibilityState === 'visible') ui.markRead(threadId); };
    mark();
    window.addEventListener('focus', mark);
    document.addEventListener('visibilitychange', mark);
    return () => { window.removeEventListener('focus', mark); document.removeEventListener('visibilitychange', mark); };
  }, [threadId, isUnread, hidden]);
}

// Settings (its pages, Billing's plan cards, Team…) isn't needed to show the chat: its code loads in a quiet moment
// after launch, or at once when it is opened first
// the activity bar's pages: their code loads when one is first opened
const LibraryView = lazyComponent(() => import('../../features/library/LibraryView').then((m) => m.LibraryView));
const PlanningView = lazyComponent(() => import('../../features/planning/PlanningView').then((m) => m.PlanningView));
const UsageView = lazyComponent(() => import('../../features/usage/UsageView').then((m) => m.UsageView));
const MarketplaceView = lazyComponent(() => import('../../features/marketplace/MarketplaceView').then((m) => m.MarketplaceView));

/** A page coming on screen: it rises and fades in (no exit: the next one simply takes its place). Transform and
 * opacity only, so it costs the compositor, not a layout or a repaint per frame. */
/** each page's name and icon, in the capsule at the top (the one the Dashboard had), as in the activity bar */
const PAGE_FACE: Record<string, { icon: LucideIcon; label: string }> = {
  search: { icon: Search, label: 'common.search' },
  dashboard: { icon: LayoutDashboard, label: 'nav.page.dashboard' },
  library: { icon: Album, label: 'nav.page.library' },
  planning: { icon: Calendar, label: 'nav.page.planning' },
  usage: { icon: Gauge, label: 'nav.page.usage' },
  journal: { icon: Journal, label: 'nav.page.journal' },
  marketplace: { icon: Store, label: 'nav.page.marketplace' },
};

function PageIn({ id, children }: { id: string; children: ReactNode }) {
  const t = useT();
  const face = PAGE_FACE[id];
  return (
    <motion.div
      key={id}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 380, damping: 34, mass: 0.8 }}
    >
      {/* the page's name and its own line in a bar over it; the page scrolls below, nothing under the bar */}
      {face ? (
        <PageHeader icon={face.icon} title={t(face.label)}>
          <div className="flex min-h-0 min-w-0 flex-1">{children}</div>
        </PageHeader>
      ) : <div className="flex min-h-0 min-w-0 flex-1">{children}</div>}
    </motion.div>
  );
}

// the Dashboard (its charts, bodies and frames) loads when first opened, not with the window
// the proactive bots' journal (what each wake came to, what they keep open)
const JournalView = lazyComponent(() => import('../../features/journal/JournalView').then((m) => m.JournalView));
const DashboardView = lazyComponent(() => import('../../features/dashboard/DashboardView').then((m) => m.DashboardView));
const SettingsPage = lazyComponent(() => import('../../features/settings/SettingsView').then((m) => m.SettingsPage));

function SettingsHost() {
  const open = useStore((s) => s.settingsSection !== null);
  const [wanted, setWanted] = useState(open);
  if (open && !wanted) setWanted(true);
  useEffect(() => {
    const id = requestIdleCallback(() => setWanted(true), { timeout: 5000 });
    return () => cancelIdleCallback(id);
  }, []);
  // once loaded it stays mounted: it opens and closes by itself
  return wanted ? <SettingsPage /> : null;
}

export function MainLayout() {
  const selectedThreadId = useStore((s) => s.selectedThreadId);
  const groupOpen = useStore((s) => s.selectedGroupId !== null);
  const mainPage = useStore((s) => s.mainPage);
  const settingsOpen = useStore((s) => s.settingsSection !== null);
  useShortcuts();
  useReadTracking();
  useEffect(() => startServerUnread(), []);
  useBotGreetings();
  useWhatsNewAutoOpen();
  useAgentUpdateNotices();
  useEffect(() => markOnce('appubot:main-painted', true), []);
  // what launch left out (KaTeX and the dialogs: chunks of their own) in a quiet moment, so a reply with
  // maths or a dialog opened later draws in its first frame
  useEffect(() => {
    const id = requestIdleCallback(() => { if (appearanceNow().math) void loadMath(); preloadDialogs(); }, { timeout: 8000 });
    return () => cancelIdleCallback(id);
  }, []);
  // the cloud computer's connection follows what the user looks at (plan §5.8): open while on screen, closed when not
  useEffect(() => watchCloudVisibility(), []);
  // its saved copy kept as it changes (shown at once on the next switch there)
  useEffect(() => watchCloudCopies(), []);
  // with no saved copy to show, the cloud's pane says it is waking; with one, the chat shows it (CloudSyncStrip)
  const cloudWaiting = useCloudLink((s) => s.computer === 'cloud' && !s.ready && !s.cached);

  // lazy-load the thread on screen whenever it changes (also after reconnects)
  const conn = useStore((s) => s.conn);
  const stale = useStore((s) => !!s.selectedThreadId && !s.convo[s.selectedThreadId]?.loaded);
  useEffect(() => {
    if (selectedThreadId && conn === 'connected') void loadConversation(selectedThreadId);
  }, [selectedThreadId, conn, stale]);
  // the chats opening a bot would show, fetched ahead once connected (and on each computer's hello), so they open at once
  const hydrated = useStore((s) => s.hydrated);
  const computer = useCloudLink((s) => s.computer);
  useEffect(() => {
    if (conn !== 'connected' || !hydrated) return;
    const t = setTimeout(() => void prefetchChats(), PREFETCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [conn, hydrated, computer]);

  return (
    <div className="app-shell flex h-full">
      <ActivityBar />
      <div className="relative flex min-w-0 flex-1">
      {/* under Settings the page stays as it was (a chat's scroll, a draft), hidden and out of reach */}
      <div className={settingsOpen ? 'invisible contents' : 'contents'} inert={settingsOpen}>
      {mainPage && WIDE_PAGES.has(mainPage) ? null : <Sidebar />}
      <main className="app-main flex min-w-0 flex-1 py-[3px] pr-[3px]">
        <section className="content-card flex min-w-0 flex-1 flex-col overflow-hidden">
          <ReconnectBanner />
          <CloudSyncStrip />
          <TeachBanner />
          {cloudWaiting ? (
            <CloudPane />
          ) : mainPage ? (
            <PageIn id={mainPage}>
              <PageBoundary key={mainPage}>
              {mainPage === 'library' ? <LibraryView />
                : mainPage === 'planning' ? <PlanningView />
                : mainPage === 'marketplace' ? <MarketplaceView />
                : mainPage === 'usage' ? <UsageView />
                : mainPage === 'dashboard' ? <DashboardView />
                : mainPage === 'journal' ? <JournalView />
                : <SearchView />}
              </PageBoundary>
            </PageIn>
          ) : groupOpen ? (
            <div className="flex min-h-0 flex-1">
              <PageBoundary><GroupView /></PageBoundary>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1">
              <PageBoundary><ThreadView /></PageBoundary>
            </div>
          )}
        </section>
        <RightPanel />
      </main>
      </div>
      <SettingsHost />
      </div>
      <DesktopView />
      <BrowserViewer />
      <MoveBotDialog />
      <SupportWidget />
    </div>
  );
}
