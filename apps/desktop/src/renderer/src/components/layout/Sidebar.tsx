import { useT } from '../../lib/i18n';
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { type Bot, type Group, type Thread } from '@appubot/protocol';
import { GROUP_TILE_MAX, GROUP_TILE_TURN_S, buildRoster, groupTileLayout, rosterPreview, sortRosterRows, type RosterSort } from '@appubot/chat-core';
import { ArrowDownAZ, Bot as BotIcon, Check, ChevronDown, ChevronRight, CircleArrowUp, Clock, Folder, FolderInput, FolderMinus, FolderOpen, FolderPlus, PanelLeft, Headset, ListChecks, LogOut, Mail, MessageCircle, Pencil, Pin, Plus, Search, Settings, Smartphone, Trash2, UserPlus, Users } from '../ui/icons';
import { BotAvatar, Button, Icon, Menu, Spinner, TitleTag, Tooltip, cn, type BotPresence, type MenuItem } from '../ui';
import { call, deleteBot, openBot, openBotDetails, openThread, setPinned } from '../../lib/actions';
import { IS_MAC, shortcut } from '../../lib/platform';
import { useHeldFor } from '../../lib/connectionQuiet';
import { SIDEBAR_RAIL, SIDEBAR_WIDTH, getState, setSidebarFolded, setState, ui, useBotUnreadCount, useStore } from '../../lib/store';
import { useWorkMood } from '../../lib/workMood';
import { WhatsNewCard } from '../../features/whatsNew/WhatsNew';
import { CloudPromoCard } from '../../features/cloud/CloudPromoCard';
import { UpdateRow } from '../../features/update/UpdateRow';
import { forgetCloud, useCloudLink } from '../../features/cloud/cloudClient';
import { paywallStart, signOutOfCloud, useCloud } from '../../features/cloud/cloudAccount';
import { emailSupport, openSupport } from '../../features/support/support';
import { BILLING_PLANS_TITLE, settingAnchorId, teamInviteTarget } from '../../features/settings/nav';
import { accountPlan } from './accountMenu';
import { PersonAvatar } from '../../features/cloud/CloudTeams';
import { ResizeHandle } from './ResizeHandle';
import { BotThreads, StatusMark, UnreadCount } from './ThreadList';
import { loadOpenBots, saveOpenBots } from './openBots';
import { AnimatePresence, motion } from 'motion/react';
import { deleteGroup, updateGroup } from '../../features/groups/groups';
import { folderNames, loadClosedFolders, moveFolder, removeFolder, saveClosedFolders, setBotFolder, setGroupFolder } from '../../features/folders/folders';
import { updateSettings } from '../../lib/choices';
import { DROP_LINE, DROP_OVER, botDragProps, useBotDrag, useBotDrop, useBotRowDrop } from '../../features/folders/botDrag';

/**
 * The roster's type and fills, one set for bots and groups (2026-11-27). A row is 58px from
 * one to the next with no fill at rest; its two lines are as tall as its picture (18 + 1 + 17 = 36), so the name starts
 * level with the avatar's top; the second line sits a step back from the name, so the list reads by its names. The
 * hover and the chosen row's wash are rounded rectangles (two-line rows are never pills). No row says when it was last
 * active (the owner's call, 2026-11-11).
 */
const AVATAR = 36;
/** a pinned bot's picture on its tile: three tiles across the default sidebar, each about 95×92 */
const PINNED_AVATAR = 56;
/** a pinned tile: no fill at rest, the avatar and name on the sidebar itself; under the pointer and when open, a row's wash */
const TILE = 'squircle relative min-w-0 rounded-[12px]';
const TILE_BUTTON = 'ab-press squircle no-drag relative flex min-h-[92px] w-full min-w-0 flex-col items-center justify-center gap-1.5 rounded-[12px] px-1 py-2 outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]';
const TILE_NAME = 'min-w-0 truncate text-[13px] leading-[17px] font-medium text-fg';
const ROW_ON = 'bg-[color-mix(in_srgb,var(--ab-fg)_7.5%,transparent)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--ab-fg)_4%,transparent)]';
const ROW_HOVER = 'hover:bg-[color-mix(in_srgb,var(--ab-fg)_4%,transparent)]';
const ROW_BUTTON = 'ab-press squircle no-drag relative flex min-w-0 flex-1 items-center gap-2.5 rounded-row px-2 py-[11px] text-start outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]';
const ROW_NAME = 'min-w-0 truncate text-lead leading-[18px] font-semibold tracking-ui text-fg';
const ROW_PREVIEW = 'truncate text-ui leading-[17px]';
const PREVIEW_INK = 'text-[color-mix(in_srgb,var(--ab-fg)_66%,transparent)]';
/** the sidebar's round buttons, one size: search and + in the top strip, Connect apps at the bottom */
/** the chevron at the end of a bot's name line: shows or hides its threads; a small rounded square, never a circle */
const CHEVRON = 'ab-press squircle no-drag absolute top-[9px] end-1 grid size-[22px] place-items-center rounded-control-sm text-muted outline-none hover:bg-[color-mix(in_srgb,var(--ab-fg)_6%,transparent)] hover:text-fg active:bg-[color-mix(in_srgb,var(--ab-fg)_11%,transparent)] focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]';
const STRIP_BUTTON = 'ab-press ab-pill squircle no-drag relative grid size-[35px] shrink-0 place-items-center rounded-control text-fg-2 hover:text-fg focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]';

/** The chosen row's wash, in place (nothing slides between rows). */
function RowWash() {
  return <span aria-hidden className={cn('squircle pointer-events-none absolute inset-0 rounded-row', ROW_ON)} />;
}

/**
 * A group's picture. In the sidebar its members sit on the corners of a shape that slowly turns, each bot upright
 * (Reduce motion holds it still); an empty group shows the people icon. The room's header (`bare`, a breadcrumb's
 * size, too small for a shape) lays every member in a row, each next one over the one before.
 */
export function GroupTile({ members, size = AVATAR, bare = false }: { members: Bot[]; size?: number; bare?: boolean }) {
  if (!members.length) return <span className="grid shrink-0 place-items-center text-muted" style={{ width: size, height: size }}><Icon icon={Users} size={Math.round(size * 0.5)} /></span>;
  if (!bare) {
    const shown = members.slice(0, GROUP_TILE_MAX);
    const { avatar, points } = groupTileLayout(shown.length, size);
    const spin = shown.length > 1;
    const turn = `${GROUP_TILE_TURN_S}s linear infinite`;
    return (
      <span aria-hidden className={cn('relative block shrink-0', spin && 'motion-reduce:!animate-none')} style={{ width: size, height: size, ...(spin ? { animation: `ab-orbit ${turn}` } : {}) }}>
        {shown.map((b, k) => (
          <span key={b.id} className="absolute grid place-items-center" style={{ left: points[k]!.x - avatar / 2, top: points[k]!.y - avatar / 2, width: avatar, height: avatar }}>
            <span className={cn('grid place-items-center', spin && 'motion-reduce:!animate-none')} style={spin ? { animation: `ab-orbit-upright ${turn}` } : undefined}>
              <BotAvatar bot={b} size={avatar} still />
            </span>
          </span>
        ))}
      </span>
    );
  }
  // the room's header: every member in a row, each next one laid over the one before it
  const shown = members.slice(0, GROUP_TILE_MAX);
  return (
    <span aria-hidden className="flex shrink-0 items-center">
      {shown.map((b, k) => (
        <span key={b.id} className="grid shrink-0 place-items-center" style={{ marginLeft: k ? -Math.round(size * 0.38) : 0, zIndex: k + 1 }}>
          <BotAvatar bot={b} size={size} still />
        </span>
      ))}
    </span>
  );
}

/**
 * Move to folder ›, in a bot's or a group's menu: each other folder, a new one (the folder dialog, with it picked), and
 * out of the one it is in.
 */
function useFolderItem(current: string, move: (folder: string) => void, newFolder: () => void): MenuItem {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const groups = useStore((s) => s.groups);
  const saved = useStore((s) => s.settings?.rosterFolders);
  const names = folderNames(bots, groups, saved ?? []).filter((f) => f !== current);
  return {
    label: t('folders.moveTo'), icon: FolderInput, onSelect: () => {},
    items: [
      ...names.map((f) => ({ label: f, icon: Folder, onSelect: () => move(f) })),
      { label: t('folders.newEllipsis'), icon: FolderPlus, onSelect: newFolder },
      ...(current ? [{ label: t('folders.takeOut'), icon: FolderMinus, onSelect: () => move('') }] : []),
    ],
  };
}

/** A group of bots in the roster: its members on a turning shape, its name, the room's last line, who is working. */
function GroupRow({ group, selected }: { group: Group; selected: boolean }) {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const members = group.botIds.map((id) => bots.find((b) => b.id === id)).filter((b): b is Bot => !!b);
  const working = group.working.map((id) => bots.find((b) => b.id === id)?.name).filter(Boolean) as string[];
  return (
    <div
      onContextMenu={(e) => { e.preventDefault(); e.currentTarget.querySelector<HTMLButtonElement>('[data-group-actions]')?.click(); }}
      className={cn('group/row squircle relative flex w-full items-center rounded-row', !selected && ROW_HOVER)}
    >
      {selected ? <RowWash /> : null}
      <button type="button" aria-current={selected || undefined} onClick={() => ui.selectGroup(group.id)} className={ROW_BUTTON}>
        <span className="ab-lean relative grid size-9 shrink-0 place-items-center">
          <GroupTile members={members} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="flex min-w-0 items-center gap-2">
            <span dir="auto" className={ROW_NAME}>{group.name}</span>
          </span>
          <span dir="auto" className={cn(ROW_PREVIEW, PREVIEW_INK)}>
            {working.length ? t('nav.group.working', { names: working.join(', ') }) : group.lastMessagePreview || members.map((b) => b.name).join(', ') || t('sidebar.noBots')}
          </span>
        </span>
      </button>
      <GroupRowMenu group={group} />
    </div>
  );
}

/** A group's actions, from a right-click on its row or tile (the button only shows for keyboard focus). */
function GroupRowMenu({ group, className }: { group: Group; className?: string }) {
  const t = useT();
  // a computer from before groups could be pinned: no Pin there (it would never stick)
  const pins = useStore((s) => !!s.system?.groupPins);
  const folder = useFolderItem(group.folder ?? '', (f) => void setGroupFolder(group, f), () => ui.openModal({ kind: 'folder', withGroupId: group.id }));
  return (
    <span className={cn('pointer-events-none absolute opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100', className ?? 'top-1/2 end-1.5 -translate-y-1/2')}>
      <Menu
        trigger={(p) => <Button {...p} size="icon-xs" variant="ghost" icon={ChevronRight} aria-label={t('nav.group.actions', { name: group.name })} data-group-actions className="bg-[var(--ab-popover)] shadow-[0_1px_3px_rgba(0,0,0,.12)]" />}
        items={[
          ...(pins ? [{ label: group.pinned ? t('sidebar.unpin') : t('sidebar.pin'), icon: Pin, onSelect: () => void updateGroup(group.id, { pinned: !group.pinned }) }, 'separator' as const] : []),
          { label: t('nav.group.edit'), icon: Pencil, onSelect: () => ui.openModal({ kind: 'group', groupId: group.id }) },
          folder,
          'separator',
          { label: t('nav.group.delete'), icon: Trash2, danger: true, onSelect: () => deleteGroup(group) },
        ]}
      />
    </span>
  );
}

/**
 * A pinned group at the top of the roster, beside the pinned bots: its members' tile large, its name under it; the
 * open one filled like a selected row. Right-click for its actions (Unpin…).
 */
function GroupPinTile({ group, selected }: { group: Group; selected: boolean }) {
  const bots = useStore((s) => s.bots);
  const members = group.botIds.map((id) => bots.find((b) => b.id === id)).filter((b): b is Bot => !!b);
  return (
    <div
      onContextMenu={(e) => { e.preventDefault(); e.currentTarget.querySelector<HTMLButtonElement>('[data-group-actions]')?.click(); }}
      className={cn('group/tile', TILE, selected ? ROW_ON : ROW_HOVER)}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={() => ui.selectGroup(group.id)}
        className={TILE_BUTTON}
      >
        <span className="grid place-items-center" style={{ width: PINNED_AVATAR, height: PINNED_AVATAR }}><GroupTile members={members} size={PINNED_AVATAR} /></span>
        <span className={cn(TILE_NAME, 'max-w-full')}>{group.name}</span>
      </button>
      <GroupRowMenu group={group} className="top-1.5 end-1.5" />
    </div>
  );
}

/**
 * A bot: its latest message (from whichever of its threads), an unread dot for any of them, its presence. Clicking it
 * opens its main thread (its current one, where Telegram and turns that name no thread go); the chevron shows or
 * hides its threads under it. While they show, the open thread's row carries the wash instead of the bot's and each
 * thread its own status; closed, the end of its name line shows the strongest of them (waiting on you, working, unread).
 */
function BotRow({ bot, latest, main, selected, unread, presence, expanded, onToggle }: {
  bot: Bot; latest: Thread | undefined; main: Thread | undefined; selected: boolean; unread: boolean; presence: BotPresence;
  /** its threads are listed under it (undefined: it has none to list, so no chevron) */
  expanded: boolean | undefined; onToggle: () => void;
}) {
  const t = useT();
  const work = useWorkMood(presence === 'working' ? bot.id : undefined);
  const unreadCount = useBotUnreadCount(bot.id);
  const rowDrop = useBotRowDrop(bot.id, 'y');
  return (
    <div
      {...botDragProps(bot)}
      {...rowDrop.props}
      // right-click opens the bot's actions (the menu button only shows for keyboard focus)
      onContextMenu={(e) => { e.preventDefault(); e.currentTarget.querySelector<HTMLButtonElement>('[data-bot-actions]')?.click(); }}
      className={cn(
        'group/row squircle relative flex w-full items-center rounded-row transition-shadow',
        !selected && ROW_HOVER,
        rowDrop.side && DROP_LINE[rowDrop.side],
      )}
    >
      {selected && !expanded ? <RowWash /> : null}
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={() => (main ? void openThread(main.id) : openBot(bot.id))}
        className={ROW_BUTTON}
      >
        <span className="ab-lean grid shrink-0 place-items-center"><BotAvatar bot={bot} size={AVATAR} presence={presence} badge compact mood={presence === 'working' ? work ?? 'working' : undefined} /></span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="flex min-w-0 items-center gap-2">
            <span dir="auto" className={ROW_NAME}>{bot.name}</span>
            {bot.title ? <TitleTag title={bot.title} /> : null}
            <span className="min-w-1 flex-1" />
            {expanded ? null : <StatusMark mark={presence === 'needs-you' ? 'waiting' : presence === 'working' ? 'working' : unread ? 'unread' : null} count={unreadCount} />}
            {expanded === undefined ? null : <span aria-hidden className="w-4 shrink-0" />}
          </span>
          <span dir="auto" className={cn(ROW_PREVIEW, unread ? 'text-fg-2' : PREVIEW_INK)}>
            {rosterPreview(bot, latest, presence)}
          </span>
        </span>
      </button>
      {expanded === undefined ? null : (
        <button type="button" aria-label={t('nav.botThreads', { name: bot.name })} aria-expanded={expanded} onClick={onToggle} className={CHEVRON}>
          <Icon icon={ChevronDown} size={14} className={cn('transition-transform duration-200 motion-reduce:transition-none', !expanded && '-rotate-90 rtl:rotate-90')} />
        </button>
      )}
      <BotRowMenu bot={bot} />
    </div>
  );
}

/** A bot's actions, from a right-click on its row or tile (the button only shows for keyboard focus). */
function BotRowMenu({ bot, className }: { bot: Bot; className?: string }) {
  // a remote computer's workspace folder can't open in this Mac's Finder
  const remote = useCloudLink((s) => s.computer === 'cloud');
  const groups = useStore((s) => s.groupsSupported);
  const t = useT();
  const folder = useFolderItem(bot.folder ?? '', (f) => void setBotFolder(bot, f), () => ui.openModal({ kind: 'folder', withBotId: bot.id }));
  return (
    <span className={cn('pointer-events-none absolute opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100', className ?? 'top-1/2 end-1.5 -translate-y-1/2')}>
      <Menu
        trigger={(p) => <Button {...p} size="icon-xs" variant="ghost" icon={ChevronRight} aria-label={t('sidebar.actions', { name: bot.name })} data-bot-actions className="bg-[var(--ab-popover)] shadow-[0_1px_3px_rgba(0,0,0,.12)]" />}
        items={[
          { label: bot.pinned ? t('sidebar.unpin') : t('sidebar.pin'), icon: Pin, onSelect: () => setPinned(bot, !bot.pinned) },
          'separator',
          { label: t('sidebar.botSettings'), icon: Settings, onSelect: () => openBotDetails(bot.id) },
          // a group starts here (the + makes bots only): this bot in it, the others picked in the editor
          ...(groups ? [{ label: t('sidebar.makeGroup'), icon: Users, onSelect: () => ui.openModal({ kind: 'group', withBotId: bot.id }) }] : []),
          folder,
          ...(remote ? [] : [{ label: t('sidebar.openWorkspace'), icon: FolderOpen, onSelect: () => void call('system.openPath', { path: bot.workspace }) }]),
          'separator',
          {
            label: t('sidebar.deleteBot'), icon: Trash2, danger: true,
            onSelect: () => deleteBot(bot, { body: t(getState().system?.trash ? 'sidebar.deleteBot.bodyTrash' : 'sidebar.deleteBot.body'), confirmLabel: t('common.delete') }),
          },
        ]}
      />
    </span>
  );
}

/**
 * A pinned bot at the top of the roster: its avatar large with its presence, its name under it; the open one filled
 * like a selected row. A reply you haven't seen puts a blue dot where the presence dot sits, at the avatar's
 * bottom-left (the chief's badge has the right), while the bot isn't working or waiting on you. Right-click for its actions (Unpin…).
 */
function BotTile({ bot, selected, unread, presence }: { bot: Bot; selected: boolean; unread: boolean; presence: BotPresence }) {
  const work = useWorkMood(presence === 'working' ? bot.id : undefined);
  const unreadCount = useBotUnreadCount(bot.id);
  const rowDrop = useBotRowDrop(bot.id, 'x');
  return (
    <div
      {...botDragProps(bot)}
      {...rowDrop.props}
      onContextMenu={(e) => { e.preventDefault(); e.currentTarget.querySelector<HTMLButtonElement>('[data-bot-actions]')?.click(); }}
      className={cn('group/tile transition-shadow', TILE, selected ? ROW_ON : ROW_HOVER, rowDrop.side === 'before' && DROP_LINE.beforeX, rowDrop.side === 'after' && DROP_LINE.afterX)}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={() => openBot(bot.id)}
        className={TILE_BUTTON}
      >
        <span className="relative">
          <span className="ab-lean grid place-items-center"><BotAvatar bot={bot} size={PINNED_AVATAR} presence={presence} badge compact mood={presence === 'working' ? work ?? 'working' : undefined} /></span>
          {unread && !presence ? <UnreadCount count={unreadCount} className="absolute -start-1 -bottom-1 ring-2 ring-[var(--ab-coat-solid,var(--ab-bg))]" /> : null}
        </span>
        <span className="flex max-w-full min-w-0 flex-col items-center">
          <span className={cn(TILE_NAME, 'max-w-full')}>{bot.name}</span>
          {bot.title ? <TitleTag title={bot.title} className="mt-0.5 max-w-full" /> : null}
        </span>
      </button>
      <BotRowMenu bot={bot} className="top-1.5 end-1.5" />
    </div>
  );
}

/**
 * The sidebar's round buttons (search, +, Connect apps) are the app's secondary button (components/ui/Button.tsx): an
 * ink fill with a hairline edge (index.css `.ab-edge`), a light step deeper under the pointer, and a dark one
 * while pressed or while what they open is open.
 */
const RAISED = 'ab-edge bg-surface-2 hover:bg-[color-mix(in_srgb,var(--ab-fg)_7.5%,transparent)] active:bg-[color-mix(in_srgb,var(--ab-fg)_12%,transparent)]';

/**
 * Who is using AppuBot, at the foot's left: their picture (or initials) and name, signed in; else the Settings gear and
 * its word. Only a lost connection puts a dot on it. It opens the account menu, in three groups: the plan (Upgrade plan,
 * not on the top plan; Invite teammates, on a Work plan you run; how much is used lives in Settings › Usage, not here:
 * the owner's call, 2026-11-28), then AppuBot on your phone (a code to scan and the stores' badges), Support (a chat
 * with us or an email) and Settings, then Log out. The row has no fill of its own, under the pointer, pressed or open (the owner's call, 2026-11-27: "rm
 * this hover bro on name"). The name is grey at rest and turns white under the pointer and while the menu is open.
 * The picture is the round buttons' size with their edge, centred on their line, so the foot reads as one row of circles.
 */
export function AccountButton({ compact }: { compact?: boolean }) {
  const t = useT();
  const conn = useStore((s) => s.conn);
  // opening the app, a switch or a cloud computer waking say nothing (lib/connectionQuiet.ts): the dot shows only once
  // the connection has been down a while, or at once for a refusal that waiting can't fix
  const down = useHeldFor(conn !== 'connected') || conn === 'unauthorized' || conn === 'incompatible';
  const view = useCloud((s) => s.view);
  const supported = useCloud((s) => s.supported !== false);
  const email = view?.signedIn ? view.account?.email : undefined;
  const name = view?.signedIn ? (view.account?.name ?? email) : undefined;
  const plan = accountPlan(view);
  const upgrade = () => {
    paywallStart.kind = plan.upgrade ?? 'personal';
    ui.openSettings('billing', plan.name === t('nav.account.free') ? settingAnchorId(BILLING_PLANS_TITLE) : undefined);
  };
  const planRows: MenuItem[] = !supported ? [] : [
    ...(plan.upgrade ? [{ label: t('nav.account.upgrade'), icon: CircleArrowUp, onSelect: upgrade }] : []),
    ...(plan.inviteTeam ? [{ label: t('nav.account.invite'), icon: UserPlus, onSelect: () => ui.openSettings('team', teamInviteTarget(plan.inviteTeam!)) }] : []),
  ];
  const items: (MenuItem | 'separator')[] = [
    ...planRows,
    ...(planRows.length ? ['separator' as const] : []),
    { label: t('nav.account.mobile'), icon: Smartphone, onSelect: () => ui.openModal({ kind: 'phone-app' }) },
    { label: t('nav.account.support'), icon: Headset, onSelect: () => {}, items: [
      { label: t('nav.account.chat'), icon: MessageCircle, onSelect: openSupport },
      { label: t('nav.account.email'), icon: Mail, onSelect: emailSupport },
    ] },
    { label: t('common.settings'), icon: Settings, hint: <span className="text-note text-muted">{shortcut(',')}</span>, onSelect: () => ui.openSettings() },
    ...(view?.signedIn ? ['separator' as const, { label: t('nav.account.logOut'), icon: LogOut, onSelect: () => { forgetCloud(); void signOutOfCloud(); } }] : []),
  ];
  return (
    <Menu
      align="start"
      anchorClassName={compact ? 'flex shrink-0' : 'min-w-0 flex-1'}
      className="mb-1 min-w-[248px]"
      items={items}
      trigger={(p) => (
        <Tooltip label={down ? t('common.reconnecting') : compact ? (name ?? t('common.settings')) : null} side={compact ? 'right' : 'top'}>
          <button
            {...p}
            type="button"
            aria-label={name ? `${name}, ${t('common.settings')}` : t('common.settings')}
            className={cn(
              'ab-press ab-pill squircle no-drag flex items-center text-start text-muted outline-none hover:text-fg aria-expanded:text-fg focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]',
              compact ? 'size-10 justify-center rounded-full' : 'h-[43px] w-full min-w-0 gap-2.5 rounded-row px-1',
            )}
          >
            <span className="relative grid size-[35px] shrink-0 place-items-center">
              {email ? <PersonAvatar email={email} name={view?.account?.name} size={35} photoUrl={view?.account?.photoUrl} />
                : <span className="grid size-[35px] place-items-center rounded-full bg-surface-2 text-fg-2"><Icon icon={Settings} size={16} /></span>}
              <span aria-hidden className="ab-edge pointer-events-none absolute inset-0 rounded-full" />
              {down ? <span className="absolute end-0 bottom-0 size-2.5 rounded-full bg-attention ring-2 ring-[var(--ab-coat-solid,var(--ab-bg))]" /> : null}
            </span>
            {compact ? null : <span className="min-w-0 truncate text-copy font-medium">{name ?? t('common.settings')}</span>}
          </button>
        </Tooltip>
      )}
    />
  );
}

/** a folder dragged by its header, its name in its own type (nothing else is taken for one) */
const FOLDER_MIME = 'application/x-appubot-folder';

/**
 * A folder in the roster (features/folders): its name on a quiet header line that folds it, and its bots and groups
 * under it. Right-click the header (or its button, for the keyboard) to edit what is in it or take everything out.
 */
function FolderSection({ name, open, onToggle, children }: { name: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const t = useT();
  const drop = useBotDrop({ folder: name });
  // a folder dragged by its header onto another's: it takes that one's place (`moveFolder`)
  const [folderOver, setFolderOver] = useState(false);
  return (
    <li {...drop.props} className={cn('squircle relative rounded-row transition-shadow', drop.over && DROP_OVER)}>
      {folderOver ? <span aria-hidden className="pointer-events-none absolute inset-x-2 -top-px h-0.5 rounded-full bg-accent" /> : null}
      <div
        draggable
        onDragStart={(e) => { e.dataTransfer.setData(FOLDER_MIME, name); e.dataTransfer.effectAllowed = 'move'; }}
        onDragOver={(e) => { if (!e.dataTransfer.types.includes(FOLDER_MIME)) return; e.preventDefault(); e.stopPropagation(); setFolderOver(true); }}
        onDragLeave={() => setFolderOver(false)}
        onDrop={(e) => {
          const moved = e.dataTransfer.getData(FOLDER_MIME);
          setFolderOver(false);
          if (!moved) return;
          e.preventDefault(); e.stopPropagation();
          void moveFolder(moved, name);
        }}
        onContextMenu={(e) => { e.preventDefault(); e.currentTarget.querySelector<HTMLButtonElement>('[data-folder-actions]')?.click(); }}
        className={cn('group/folder squircle relative flex w-full items-center rounded-row', ROW_HOVER)}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={t('folders.toggle', { name })}
          onClick={onToggle}
          className="ab-press squircle no-drag flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-row px-2 text-start outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]"
        >
          <Icon icon={ChevronDown} size={13} className={cn('shrink-0 text-muted transition-transform duration-200 motion-reduce:transition-none', !open && '-rotate-90 rtl:rotate-90')} />
          <span dir="auto" className="min-w-0 truncate text-ui font-semibold tracking-ui text-fg-2">{name}</span>
          <span className="min-w-1 flex-1" />
          <Icon icon={Folder} size={14} className="shrink-0 text-muted" />
        </button>
        <span className="pointer-events-none absolute top-1/2 end-1.5 -translate-y-1/2 opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100">
          <Menu
            trigger={(p) => <Button {...p} size="icon-xs" variant="ghost" icon={ChevronRight} aria-label={t('folders.actions', { name })} data-folder-actions className="bg-[var(--ab-popover)] shadow-[0_1px_3px_rgba(0,0,0,.12)]" />}
            items={[
              { label: t('folders.edit'), icon: Pencil, onSelect: () => ui.openModal({ kind: 'folder', name }) },
              'separator',
              { label: t('folders.remove'), icon: FolderMinus, onSelect: () => void removeFolder(name) },
            ]}
          />
        </span>
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.ul
            key="items"
            aria-label={name}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ height: { type: 'spring', stiffness: 420, damping: 38 }, opacity: { duration: 0.16 } }}
            className="flex flex-col gap-px overflow-hidden"
          >
            {children}
          </motion.ul>
        ) : null}
      </AnimatePresence>
    </li>
  );
}

/**
 * How the roster's bots are sorted (the top strip's third round button, between Search and + — the strip's own
 * size and style, so the rail gains no line): by hand (drag between rows), by name, by recent activity, unread first.
 * Kept in Settings (`rosterSort`), so every device showing this computer sorts it the same way.
 */
function SortMenu() {
  const t = useT();
  const sort = useStore((s) => s.settings?.rosterSort ?? 'manual');
  const modes: { mode: RosterSort; icon: typeof ListChecks; label: string }[] = [
    { mode: 'manual', icon: ListChecks, label: t('sidebar.sort.manual') },
    { mode: 'name', icon: ArrowDownAZ, label: t('sidebar.sort.name') },
    { mode: 'recent', icon: Clock, label: t('sidebar.sort.recent') },
    { mode: 'unread', icon: Mail, label: t('sidebar.sort.unread') },
  ];
  return (
    <Menu
      align="end"
      className="min-w-[200px]"
      items={modes.map((m) => ({
        label: m.label,
        icon: m.icon,
        current: sort === m.mode,
        hint: sort === m.mode ? <Icon icon={Check} size={14} /> : undefined,
        onSelect: () => { if (sort !== m.mode) void updateSettings({ rosterSort: m.mode }); },
      }))}
      trigger={(p) => (
        <Tooltip label={t('sidebar.sort')}>
          <button {...p} type="button" aria-label={t('sidebar.sort')} className={cn(STRIP_BUTTON, RAISED, 'aria-expanded:bg-[color-mix(in_srgb,var(--ab-fg)_12%,transparent)]')}>
            <Icon icon={ArrowDownAZ} size={15} />
          </button>
        </Tooltip>
      )}
    />
  );
}

/** The + at the top of the sidebar: a new bot, group or folder. */
function NewMenu() {
  const t = useT();
  const groups = useStore((s) => s.groupsSupported);
  const anyBot = useStore((s) => s.bots.length > 0);
  return (
    <Menu
      align="end"
      className="min-w-[200px]"
      items={[
        { label: t('sidebar.newBot'), icon: BotIcon, onSelect: () => ui.openModal({ kind: 'new-bot' }) },
        ...(groups && anyBot ? [{ label: t('folders.newGroup'), icon: Users, onSelect: () => ui.openModal({ kind: 'group' }) }] : []),
        ...(anyBot ? [{ label: t('folders.new'), icon: FolderPlus, onSelect: () => ui.openModal({ kind: 'folder' }) }] : []),
      ]}
      trigger={(p) => (
        <Tooltip label={t('folders.newMenu')}>
          <button {...p} type="button" aria-label={t('folders.newMenu')} className={cn(STRIP_BUTTON, RAISED, 'aria-expanded:bg-[color-mix(in_srgb,var(--ab-fg)_12%,transparent)]')}>
            <Icon icon={Plus} size={16} />
          </button>
        </Tooltip>
      )}
    />
  );
}

/** The label beside a rail item under the pointer: its name (and a bot's title), outside the rail's scroll. */
function RailLabel({ anchor, name, title }: { anchor: DOMRect | null; name: string; title?: string }) {
  return (
    <AnimatePresence>
      {anchor ? (
        <motion.span
          key="label"
          role="tooltip"
          initial={{ opacity: 0, x: -4 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -4, transition: { duration: 0.1 } }}
          transition={{ duration: 0.14 }}
          style={{ top: anchor.top + anchor.height / 2, left: anchor.right + 10 }}
          className="pointer-events-none fixed z-[70] flex -translate-y-1/2 items-center gap-1.5 rounded-[8px] bg-[var(--ab-popover)] px-2.5 py-1.5 whitespace-nowrap shadow-[0_4px_16px_rgba(0,0,0,.18)] ab-edge"
        >
          <span className="text-ui font-semibold text-fg">{name}</span>
          {title ? <TitleTag title={title} className="max-w-[12rem]" /> : null}
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}

/** One bot or group in the rail: its character, its presence or unread dot, a wash when open, its name on hover. */
function RailItem({ label, title, selected, unread, unreadCount = 0, onClick, onContextMenu, delay = 0, children }: {
  label: string; title?: string; selected: boolean; unread: boolean; unreadCount?: number; onClick: () => void; onContextMenu?: (e: ReactMouseEvent) => void;
  /** its entrance's delay, so the rail fills in one after another */
  delay?: number;
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  return (
    <motion.li initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay, duration: 0.2 }} className="relative flex justify-center">
      {/* the open one: a bar at the rail's edge, sliding between items */}
      {selected ? <motion.span layoutId="rail-on" aria-hidden className="absolute start-0 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-e-full bg-fg" transition={{ type: 'spring', stiffness: 500, damping: 38 }} /> : null}
      <motion.button
        type="button"
        aria-label={title ? `${label}, ${title}` : label}
        aria-current={selected || undefined}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onPointerEnter={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setAnchor(null)}
        onFocus={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
        onBlur={() => setAnchor(null)}
        whileHover={{ scale: 1.08 }}
        whileTap={{ scale: 0.94 }}
        transition={{ type: 'spring', stiffness: 520, damping: 26 }}
        className={cn('squircle no-drag relative grid size-[50px] place-items-center rounded-[14px] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]', selected ? ROW_ON : 'hover:bg-[color-mix(in_srgb,var(--ab-fg)_5%,transparent)]')}
      >
        {children}
        {unread && !selected ? (unreadCount ? <UnreadCount count={unreadCount} className="absolute end-0.5 top-0.5 ring-2 ring-[var(--ab-coat-solid,var(--ab-bg))]" /> : <span aria-hidden className="absolute end-1 top-1 size-2.5 rounded-full bg-unread ring-2 ring-[var(--ab-coat-solid,var(--ab-bg))]" />) : null}
      </motion.button>
      <RailLabel anchor={anchor} name={label} title={title} />
    </motion.li>
  );
}

/**
 * The sidebar folded (the strip's fold button): a rail of the bots' characters, pinned ones first, then the groups,
 * each with its presence; a click opens it like its row would. The + and the computer picker stay; the fold button opens
 * the sidebar again.
 */
function BotRail({ rows, groups }: { rows: ReturnType<typeof buildRoster>; groups: Group[] }) {
  const t = useT();
  const selectedBotId = useStore((s) => s.selectedBotId);
  const selectedGroupId = useStore((s) => (s.mainPage ? '' : s.selectedGroupId));
  const bots = useStore((s) => s.bots);
  const ordered = [...rows.filter((r) => r.bot.pinned), ...rows.filter((r) => !r.bot.pinned)];
  const unreadMarks = useStore((s) => s.unread);
  const unreadCounts = useStore((s) => s.unreadCount);
  const threads = useStore((s) => s.threads);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of threads) if (x.source !== 'group' && unreadMarks[x.id]) m.set(x.botId, (m.get(x.botId) ?? 0) + Math.max(1, unreadCounts[x.id] ?? 1));
    return m;
  }, [threads, unreadMarks, unreadCounts]);
  return (
    <>
      {/* on a Mac the window's buttons sit at the top left: the fold button goes under them */}
      <div className={cn('drag flex shrink-0 justify-center', IS_MAC ? 'h-[84px] items-end pb-1' : 'h-16 items-center')}>
        <FoldButton folded />
      </div>
      <nav aria-label={t('sidebar.bots')} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-2 [scrollbar-width:none]">
        <ul className="flex flex-col items-stretch gap-1.5 pt-1">
          <li className="flex justify-center pb-1"><NewMenu /></li>
          {ordered.map((r, k) => (
            <RailItem
              key={r.bot.id} delay={Math.min(k, 12) * 0.025}
              label={r.bot.name} title={r.bot.title} selected={selectedGroupId === null && r.bot.id === selectedBotId} unread={r.unread} unreadCount={counts.get(r.bot.id) ?? 0}
              onClick={() => (r.chat ? void openThread(r.chat.id) : openBot(r.bot.id))}
            >
              <BotAvatar bot={r.bot} size={40} presence={r.presence} badge compact />
            </RailItem>
          ))}
          {groups.length ? <li aria-hidden className="mx-auto my-1 h-px w-8 bg-[color-mix(in_srgb,var(--ab-fg)_10%,transparent)]" /> : null}
          {groups.map((g) => (
            <RailItem key={g.id} label={g.name} selected={g.id === selectedGroupId} unread={false} onClick={() => ui.selectGroup(g.id)}>
              <GroupTile members={g.botIds.map((id) => bots.find((b) => b.id === id)).filter((b): b is Bot => !!b)} size={40} />
            </RailItem>
          ))}
        </ul>
      </nav>
    </>
  );
}

/** Folds the sidebar to its rail of bots, or opens it again. */
function FoldButton({ folded }: { folded: boolean }) {
  const t = useT();
  const label = folded ? t('sidebar.unfold') : t('sidebar.fold');
  return (
    <Tooltip label={`${label} ${shortcut('B')}`}>
      <button type="button" aria-label={label} aria-expanded={!folded} onClick={() => setSidebarFolded(!folded)} className={cn(STRIP_BUTTON, 'hover:bg-[color-mix(in_srgb,var(--ab-fg)_7.5%,transparent)]')}>
        <motion.span animate={{ rotate: folded ? 180 : 0 }} transition={{ type: 'spring', stiffness: 400, damping: 28 }} className="grid place-items-center">
          <Icon icon={PanelLeft} size={16} />
        </motion.span>
      </button>
    </Tooltip>
  );
}

export function Sidebar() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const threads = useStore((s) => s.threads);
  const selectedBotId = useStore((s) => s.selectedBotId);
  const unread = useStore((s) => s.unread);
  const pending = useStore((s) => s.pendingPermissions);
  const width = useStore((s) => s.sidebarWidth);
  const folded = useStore((s) => s.sidebarFolded);
  /** it was folded in this window: unfolding grows it back from the rail (not at launch) */
  const unfolded = useRef(false);
  const [settled, setSettled] = useState(false);
  useEffect(() => { if (folded) { unfolded.current = true; setSettled(false); } }, [folded]);
  // Ctrl/⌘B folds or opens the sidebar
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); setSidebarFolded(!useStore.getState().sidebarFolded); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  // the cloud computer on screen, its bots not here yet (waking): the roster waits rather than saying "No bots yet"
  const cloudLoading = useCloudLink((s) => s.computer === 'cloud' && !s.ready);
  /** bots whose threads are listed under them, kept across restarts */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(loadOpenBots);
  const setOpen = (id: string, open: boolean) => setExpanded((prev) => {
    if (prev.has(id) === open) return prev;
    const next = new Set(prev);
    if (open) next.add(id);
    else next.delete(id);
    saveOpenBots(next);
    return next;
  });
  // a bot's threads open only from its chevron (2026-12-05, the owner's call): opening a bot or a thread leaves the list as it is
  /** bots with threads to list: the others get no chevron */
  const withThreads = useMemo(() => new Set(threads.filter((x) => x.source !== 'group').map((x) => x.botId)), [threads]);

  const rosterSort = useStore((s) => s.settings?.rosterSort ?? 'manual');
  const rows = useMemo(
    () => sortRosterRows(buildRoster(bots, threads, { unread, waiting: new Set(pending.map((p) => p.threadId)) }), rosterSort),
    [bots, threads, unread, pending, rosterSort],
  );
  // pinned bots sit on top as tiles, in the roster's order
  const pinned = rows.filter((r) => r.bot.pinned);
  const listed = rows.filter((r) => !r.bot.pinned);
  // groups of bots, newest activity first
  const allGroups = useStore((s) => s.groups);
  const groupsSupported = useStore((s) => s.groupsSupported);
  const selectedGroupId = useStore((s) => (s.mainPage ? '' : s.selectedGroupId));
  const sortedGroups = useMemo(() => (groupsSupported ? [...allGroups] : []).sort((a, b) => (b.lastActiveAt ?? b.createdAt) - (a.lastActiveAt ?? a.createdAt)), [allGroups, groupsSupported]);
  // pinned groups sit on top as tiles, after the pinned bots; the rest in the list
  const pinnedGroups = useMemo(() => (groupsSupported ? allGroups.filter((g) => g.pinned) : []), [allGroups, groupsSupported]);
  const groups = useMemo(() => sortedGroups.filter((g) => !g.pinned), [sortedGroups]);
  // folders: the listed bots and groups filed in one sit under its header, the folders first. A pinned one stays a tile
  // and its folder stays on the list (empty, if everything in it is pinned), so unpinning puts it back there. A folder
  // emptied entirely also stays (its kept name in Settings), until its own menu removes it.
  const rosterFolders = useStore((s) => s.settings?.rosterFolders);
  const folders = useMemo(() => folderNames(bots, groupsSupported ? allGroups : [], rosterFolders ?? []), [bots, allGroups, groupsSupported, rosterFolders]);
  const [closedFolders, setClosedFolders] = useState<ReadonlySet<string>>(loadClosedFolders);
  const toggleFolder = (name: string) => setClosedFolders((prev) => {
    const next = new Set(prev);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    saveClosedFolders(next);
    return next;
  });
  const dragging = useBotDrag((d) => d.id !== null);
  const pinDrop = useBotDrop({ pin: true });
  const listDrop = useBotDrop({ folder: '' });
  const botItem = (r: (typeof rows)[number]) => (
    <li key={r.bot.id}>
      <BotRow
        bot={r.bot} latest={r.latest} main={r.chat} selected={selectedGroupId === null && r.bot.id === selectedBotId} unread={r.unread} presence={r.presence}
        expanded={withThreads.has(r.bot.id) ? expanded.has(r.bot.id) : undefined} onToggle={() => setOpen(r.bot.id, !expanded.has(r.bot.id))}
      />
      <AnimatePresence initial={false}>{expanded.has(r.bot.id) && withThreads.has(r.bot.id) ? <BotThreads key="threads" bot={r.bot} /> : null}</AnimatePresence>
    </li>
  );
  const groupItem = (g: Group) => <li key={g.id}><GroupRow group={g} selected={g.id === selectedGroupId} /></li>;

  if (folded) {
    return (
      <motion.aside initial={{ width }} animate={{ width: SIDEBAR_RAIL }} transition={{ type: 'spring', stiffness: 420, damping: 40 }} className="relative flex h-full shrink-0 flex-col overflow-hidden">
        <BotRail rows={rows} groups={[...pinnedGroups, ...groups]} />
      </motion.aside>
    );
  }

  return (
    <motion.aside
      // opening from the rail: it grows back; after that its width follows the resize handle at once
      initial={unfolded.current ? { width: SIDEBAR_RAIL } : false}
      animate={{ width }}
      transition={settled ? { duration: 0 } : { type: 'spring', stiffness: 420, damping: 40 }}
      onAnimationComplete={() => setSettled(true)}
      className="relative flex h-full shrink-0 flex-col"
    >
      <>
        {/* top strip: traffic lights at its left, and at its right three round buttons, 11px apart: search (it opens the ⌘K
            palette: bots, groups, chats, actions, settings; the roster has no field), the bots' sort order, and +, which
            makes a bot (a group starts from a bot's menu). The computer picker sits at the foot. The room between drags the window. */}
        <div className="drag flex h-16 shrink-0 items-center justify-end gap-[11px] pe-2.5 pl-[84px]">
          <span className={cn('me-auto', !IS_MAC && '-ms-[72px]')}><FoldButton folded={false} /></span>
          <Tooltip label={`${t('common.search')} ${shortcut('K')}`}>
            <button type="button" aria-label={t('common.search')} onClick={() => ui.openModal({ kind: 'quick' })} className={cn(STRIP_BUTTON, RAISED)}>
              <Icon icon={Search} size={15} />
            </button>
          </Tooltip>
          <SortMenu />
          {/* + opens a menu: a new bot, a new group, a new folder (like a bot's menu's Make a group, which still works) */}
          <NewMenu />
        </div>

        {/* one rail, no headings: the pinned bots as tiles, every other bot, then the groups */}
        <nav className="min-h-0 flex-1 overflow-y-auto px-2 pt-2 pb-2" aria-label={t('sidebar.bots')}>
          {pinned.length || pinnedGroups.length || dragging ? (
            <ul {...pinDrop.props} className={cn('squircle mb-2 grid min-h-14 grid-cols-3 gap-1 rounded-row transition-shadow', dragging && !pinned.length && !pinnedGroups.length && 'border border-dashed border-[var(--ab-hairline)]', pinDrop.over && DROP_OVER)} aria-label={t('sidebar.pinned')}>
              {dragging && !pinned.length && !pinnedGroups.length ? <li className="col-span-3 grid place-items-center text-note text-muted">{t('sidebar.dropToPin')}</li> : null}
              {pinned.map((r) => (
                <li key={r.bot.id} className="min-w-0">
                  <BotTile bot={r.bot} selected={selectedGroupId === null && r.bot.id === selectedBotId} unread={r.unread} presence={r.presence} />
                </li>
              ))}
              {pinnedGroups.map((g) => (
                <li key={g.id} className="min-w-0"><GroupPinTile group={g} selected={g.id === selectedGroupId} /></li>
              ))}
            </ul>
          ) : null}
          <ul {...listDrop.props} className={cn('squircle flex min-h-10 flex-col gap-px rounded-row transition-shadow', listDrop.over && DROP_OVER)}>
            {folders.map((f) => (
              <FolderSection key={`folder:${f}`} name={f} open={!closedFolders.has(f)} onToggle={() => toggleFolder(f)}>
                {listed.filter((r) => r.bot.folder === f).map(botItem)}
                {groups.filter((g) => g.folder === f).map(groupItem)}
              </FolderSection>
            ))}
            {folders.length ? <li aria-hidden className="h-1" /> : null}
            {listed.filter((r) => !r.bot.folder).map(botItem)}
            {groups.filter((g) => !g.folder).map(groupItem)}
          </ul>
          {!rows.length && !groups.length && !pinnedGroups.length ? (
            cloudLoading ? <div className="flex justify-center px-3 py-8"><Spinner size={14} className="text-muted" /></div>
              : <div className="px-3 py-8 text-center text-ui text-muted">{t('sidebar.noBots')}</div>
          ) : null}
        </nav>

        <WhatsNewCard />
        <CloudPromoCard />
        <UpdateRow />
        {/* who you are and the computer picker live at the foot of the activity bar (ActivityBar) */}
        <div className="h-2 shrink-0" />
      </>

      <ResizeHandle side="right" label={t('sidebar.resize')} width={width} min={240} max={380} onWidth={(w) => setState({ sidebarWidth: w })} onReset={() => setState({ sidebarWidth: SIDEBAR_WIDTH })} />
    </motion.aside>
  );
}
