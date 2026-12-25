// The bot chat's top bar (2026-12-05: a row of tabs, the owner's picture): the chat's tab, the subagents opened as
// tabs, + for a new chat; at the right the agent's background work, the model, pin and the side panel. The group
// room's header keeps the older strip and capsule (CRUMB, HEADER_STRIP below; GroupView).
import { useEffect, useMemo } from 'react';
import { ecoActive, type Bot, type Thread } from '@appubot/protocol';
import { BotAvatar, Button, Icon, Menu, Tooltip, cn } from '../../components/ui';
import { GlobeSimple, PanelRight, Pin, Plus, SquarePen, X } from '../../components/ui/icons';
import { shortcut } from '../../lib/platform';
import { botTabs, useBotTabs } from './botTabs';
import { setState, ui, useStore } from '../../lib/store';
import { useWorkMood } from '../../lib/workMood';
import { useT } from '../../lib/i18n';
import { setPinned, startThread, updateBot } from '../../lib/actions';
import { ThreadModelPicker } from './ComposerBar';
import { SubagentAvatar, ThreadActivity, useMinuteNow } from './ThreadActivity';
import { subTabs, useThreadTabs } from './subTabs';
import { liveSubagents, subagents } from './turnExtras';
import { useThreadMessages } from './useThreadMessages';

/**
 * the capsule's one crumb is the capsule's whole face: the raised fill of the sidebar's own controls, a shade deeper
 * under the pointer edge to edge (no ring of the capsule left around it), 40px tall, a pill in the Round look
 */
export const CRUMB = 'ab-edge ab-pill no-drag squircle flex h-10 min-w-0 items-center gap-2 rounded-control-lg bg-surface-2 hover:bg-surface-3 focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]';
/**
 * The header's strip: three columns, so the capsule sits in the chat's middle whatever is at its right. 64px tall (main's `TOP_STRIP`: the capsule keeps 12px above it, as from the sides) and
 * a drag region like the sidebar's strip beside it; at the window's right edge (no side panel) the buttons keep clear
 * of Windows' and Linux's window buttons (`--wco-right`, set by the caller).
 */
export const HEADER_STRIP = 'app-header drag grid h-16 shrink-0 grid-cols-[minmax(0,1fr)_minmax(0,auto)_minmax(0,1fr)] items-center gap-2 pe-3 ps-3';
/** The breadcrumb's capsule: the strip's middle column, holding its one crumb. */
export const CRUMB_CAPSULE = 'no-drag flex min-w-0 max-w-full items-center';
/** the crumb's content: an avatar of 24px (the bot, a group's members) and the name in 14px medium, 7.5px before the avatar and 13.5 after the name */
export const CRUMB_LEAD = 'shrink-0 pe-[13.5px] ps-[7.5px]';
/** the name in it */
export const CRUMB_TEXT = 'truncate text-copy font-medium leading-5 text-fg';
/** a tab of the top bar: the chat, or a subagent opened from the menu */
const TAB = 'ab-press squircle no-drag group/tab relative flex h-9 min-w-0 shrink-0 items-center gap-2 rounded-[10px] ps-2 pe-2.5 text-ui outline-none focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]';
const TAB_ON = 'ab-edge bg-surface-2 text-fg';
const TAB_OFF = 'text-muted hover:bg-[color-mix(in_srgb,var(--ab-fg)_5%,transparent)] hover:text-fg-2';
/** the bar's square buttons (+, pin, the side panel) */
const BAR_BUTTON = 'ab-press squircle no-drag grid size-8 shrink-0 place-items-center rounded-[9px] text-muted outline-none hover:bg-[color-mix(in_srgb,var(--ab-fg)_6%,transparent)] hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]';

const TAB_X = 'grid size-5 shrink-0 place-items-center rounded-[6px] text-muted opacity-60 hover:bg-[color-mix(in_srgb,var(--ab-fg)_10%,transparent)] hover:text-fg hover:opacity-100';

/** A bot's tab: its avatar and name (its title on the one on screen, room allowing); × closes it, as does a middle click. */
function BotTab({ bot, on, here, solo, onOpen, onClose }: { bot: Bot; on: boolean; here: boolean; solo: boolean; onOpen: () => void; onClose: () => void }) {
  const t = useT();
  const work = useWorkMood(bot.id);
  const presence = useStore((s) => s.threads.some((x) => x.botId === bot.id && x.status === 'waiting') ? 'needs-you' : s.threads.some((x) => x.botId === bot.id && x.status === 'running') ? 'working' : null);
  const unread = useStore((s) => !here && s.threads.some((x) => x.botId === bot.id && !!s.unread[x.id]));
  const now = useMinuteNow();
  const eco = useStore((s) => {
    const l = s.limits.find((x) => x.providerId === bot.providerId);
    return ecoActive(bot, now, l?.windows.length ? Math.max(...l.windows.map((w) => w.usedPercent)) : undefined).on;
  });
  return (
    <div
      role="tab"
      aria-selected={on}
      onAuxClick={(e) => { if (e.button === 1 && !solo) { e.preventDefault(); onClose(); } }}
      className={cn(TAB, 'pe-1', here ? 'min-w-[44px] shrink-[0.4]' : 'min-w-[36px] shrink', on || here ? TAB_ON : TAB_OFF)}
    >
      <button type="button" onClick={onOpen} title={bot.name} className="flex min-w-0 items-center gap-2 outline-none">
        <BotAvatar bot={bot} size={20} compact mood={presence === 'needs-you' ? 'needs-you' : presence === 'working' ? work ?? 'working' : 'rest'} className="ab-bot-calm" />
        <span className="min-w-0 truncate font-medium">{bot.name}</span>
        {here && bot.title ? <span className="hidden min-w-0 truncate text-muted @[720px]:inline">· {bot.title}</span> : null}
        {eco ? <span title={t('bots.panel.eco')} className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--ab-success)_16%,transparent)] px-1.5 text-[10.5px] leading-4 font-semibold text-[var(--ab-success)]">🌿{here ? ` ${t('chat.header.eco')}` : ''}</span> : null}
        {unread ? <span role="img" aria-label={t('sidebar.unread')} className="size-1.5 shrink-0 rounded-full bg-unread" /> : null}
        {presence === 'needs-you' && !here ? <span role="img" aria-label={t('chat.header.needsYou')} className="size-1.5 shrink-0 rounded-full bg-attention" /> : null}
      </button>
      {solo ? <span className="w-1" /> : (
        <button type="button" aria-label={t('chat.tabs.close', { name: bot.name })} onClick={onClose} className={cn(TAB_X, !here && 'opacity-0 group-hover/tab:opacity-60')}>
          <Icon icon={X} size={12} />
        </button>
      )}
    </div>
  );
}

/**
 * The bot chat's top bar (2026-12-05, as a row of tabs): the chat's tab (the bot, its title), a tab per subagent opened
 * from the subagents' menu (read only, closable), + for a new chat; at the right what the agent has running, the
 * model, pin and the side panel.
 */
export function ChatHeader({ bot, thread }: { bot: Bot; thread: Thread | undefined }) {
  const t = useT();
  const panelOpen = useStore((s) => s.rightOpen);
  const browsing = useStore((s) => !!s.computer?.browsers?.some((b) => b.botId === bot.id) && !(s.rightOpen && s.rightTab === 'browser'));
  const tabs = useThreadTabs(thread?.id);
  const messages = useThreadMessages(tabs.open.length ? thread?.id : undefined);
  const now = useMinuteNow();
  const agents = useMemo(() => new Map(liveSubagents(subagents(messages), now).map((a) => [a.toolCallId, a])), [messages, now]);
  const onChat = !tabs.active;
  // the bots open as tabs: this one always (botTabs.ts)
  const bots = useStore((s) => s.bots);
  const tabIds = useBotTabs((s) => s.ids);
  useEffect(() => { botTabs.ensure(bot.id); }, [bot.id]);
  const tabBots = useMemo(() => {
    const byId = new Map(bots.map((b) => [b.id, b]));
    const list = tabIds.map((id) => byId.get(id)).filter((b): b is Bot => !!b);
    return list.some((b) => b.id === bot.id) ? list : [...list, bot];
  }, [bots, tabIds, bot]);

  return (
    <header className="@container app-header drag flex h-14 shrink-0 items-center gap-1 ps-3" style={{ paddingRight: panelOpen ? '12px' : 'calc(12px + var(--wco-right))' }}>
      <div role="tablist" aria-label={t('chat.tabs.label')} className="no-drag flex min-w-[96px] shrink items-center gap-1 overflow-hidden">
        {tabBots.map((b) => <BotTab key={b.id} bot={b} on={b.id === bot.id && onChat} here={b.id === bot.id} solo={tabBots.length === 1}
          onOpen={() => (b.id === bot.id ? thread && subTabs.show(thread.id, null) : ui.selectBot(b.id))}
          onClose={() => botTabs.close(b.id, bot.id, bots.map((x) => x.id))} />)}
        {thread ? tabs.open.map((id) => {
          const a = agents.get(id);
          if (!a) return null;
          const on = tabs.active === id;
          return (
            <div key={id} role="tab" aria-selected={on} className={cn(TAB, 'min-w-[36px] shrink pe-1', on ? TAB_ON : TAB_OFF)}>
              <button type="button" onClick={() => subTabs.show(thread.id, id)} className="flex min-w-0 items-center gap-2 outline-none">
                <SubagentAvatar agent={a} size={20} still={!on || a.state !== 'running'} />
                <span className="min-w-0 truncate font-medium">{a.name}</span>
              </button>
              <button type="button" aria-label={t('chat.tabs.close', { name: a.name })} onClick={() => subTabs.close(thread.id, id)} className={TAB_X}>
                <Icon icon={X} size={12} />
              </button>
            </div>
          );
        }) : null}
        <Menu
          align="start"
          trigger={(p) => (
            <button {...p} type="button" aria-label={t('chat.tabs.open')} className={BAR_BUTTON}><Icon icon={Plus} size={16} /></button>
          )}
          items={[
            { label: t('sidebar.newThread'), icon: SquarePen, onSelect: () => void startThread(bot.id), hint: <span className="text-note text-muted">{shortcut('N')}</span> },
            ...(bots.length > 1 ? ['separator' as const, ...bots.map((b) => ({ label: b.name, leading: <BotAvatar bot={b} size={16} still />, onSelect: () => ui.selectBot(b.id), current: b.id === bot.id }))] : []),
          ]}
        />
      </div>
      {/* the room between drags the window */}
      <span aria-hidden className="min-w-4 flex-1" />
      <div className="no-drag flex min-w-0 shrink items-center justify-end gap-1">
        {thread ? <ThreadActivity threadId={thread.id} /> : null}
        {/* the chat's model, at hand: a pick here is the bot's own from then on */}
        {thread ? <span className="hidden min-w-0 shrink @[400px]:flex"><ThreadModelPicker thread={thread} side="bottom" align="end" className="no-drag min-w-0 shrink" onModel={(modelId) => void updateBot(bot, { modelId })} /></span> : null}
        {browsing ? (
          <Tooltip label={t('nav.panel.browser')}>
            <Button size="icon-sm" variant="ghost" icon={GlobeSimple} aria-label={t('nav.panel.browser')} className="no-drag relative shrink-0" onClick={() => ui.openRight('browser')}>
              <span aria-hidden className="absolute end-1.5 top-1.5 size-1.5 rounded-full bg-accent" />
            </Button>
          </Tooltip>
        ) : null}
        <Tooltip label={bot.pinned ? t('sidebar.unpin') : t('sidebar.pin')}>
          <button type="button" aria-pressed={!!bot.pinned} aria-label={bot.pinned ? t('sidebar.unpin') : t('sidebar.pin')} onClick={() => void setPinned(bot, !bot.pinned)} className={cn(BAR_BUTTON, bot.pinned && 'text-fg')}>
            <Icon icon={Pin} size={16} strokeWidth={bot.pinned ? 2.2 : 1.6} />
          </button>
        </Tooltip>
        <span aria-hidden className="mx-1 h-5 w-px bg-[var(--ab-hairline)]" />
        <Tooltip label={panelOpen ? t('chat.header.hideDetails') : t('chat.header.botDetails')}>
          <button type="button" aria-expanded={panelOpen} aria-label={t('chat.header.detailsOf', { name: bot.name })} onClick={() => (panelOpen ? setState({ rightOpen: false }) : ui.openPanel())} className={cn(BAR_BUTTON, panelOpen && 'text-fg')}>
            <Icon icon={PanelRight} size={16} />
          </button>
        </Tooltip>
      </div>
    </header>
  );
}
