// The side panel's panes (2026-12-18): what can be open in it, each with its tab's name and icon. The panel works the way
// OpenBot's does: a tab per open pane, a + to add one, and a launcher where none is open.
import type { RightTab } from '../../lib/store';
import { Album, Brain, Calendar, Code, GlobeSimple, MessageCircle, Monitor, Paperclip, SlidersHorizontal, Sparkles, type IconComponent } from '../ui/icons';

export type Pane = Exclude<RightTab, 'home'>;
export interface PaneInfo { id: Pane; /** the i18n key of its tab's name */ label: string; icon: IconComponent }

/** every pane, in the order the + and the launcher list them */
export const PANES: readonly PaneInfo[] = [
  { id: 'bot', label: 'nav.panel.home.bot', icon: SlidersHorizontal },
  { id: 'library', label: 'nav.panel.library', icon: Album },
  { id: 'viewer', label: 'nav.panel.viewer', icon: Code },
  { id: 'threads', label: 'nav.panel.threads', icon: MessageCircle },
  { id: 'files', label: 'nav.panel.files', icon: Paperclip },
  { id: 'skills', label: 'nav.panel.skills', icon: Sparkles },
  { id: 'memory', label: 'nav.panel.memory', icon: Brain },
  { id: 'routines', label: 'nav.panel.routines', icon: Calendar },
  { id: 'computer', label: 'nav.panel.computer', icon: Monitor },
  { id: 'browser', label: 'nav.panel.browser', icon: GlobeSimple },
];
export const paneInfo = (id: Pane): PaneInfo => PANES.find((p) => p.id === id)!;
export const isPane = (t: RightTab): t is Pane => t !== 'home';

/** The panes that can be opened now: the bot's own browser only while it shows a page. */
export const availablePanes = (browsing: boolean): readonly PaneInfo[] => PANES.filter((p) => p.id !== 'browser' || browsing);
