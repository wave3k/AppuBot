import { AppsAdd, type LucideIcon } from '../../components/ui/icons';
import {
  SettingsBlocks, SettingsCard, SettingsCode, SettingsChart, SettingsDevices, SettingsDownload, SettingsDrive, SettingsFileText, SettingsGear, SettingsInfo,
  SettingsMic, SettingsMonitor, SettingsChannels, SettingsShield, SettingsSparkles, SettingsSun, SettingsTrash, SettingsUpload, SettingsUser, SettingsUserRound, SettingsUsers, SettingsVault,
} from './settingsIcons';
import type { SettingsSection } from '../../lib/store';
import { ACP_REGISTRY } from '@appubot/protocol';
import { COMPUTER_USE, IS_MAC } from '../../lib/platform';
import { en, onLocaleChange } from '@appubot/chat-core';
import { machineParams, t } from '../../lib/i18n';

/*
 * Settings taxonomy shared by the sidebar nav, the page header and the settings search.
 *
 * Pages (`SETTINGS_PAGES`, one per `SettingsSection`) are what deep links, `ui.openSettings` and the search name; the
 * sidebar (`SETTINGS_NAV_ITEMS`) has one row per page, in five groups, and no page hides behind tabs on another (the
 * owner's call 2026-11-28: Vault, Usage, Instructions, Permissions and What’s new each got their own row). The ids are
 * the ones the tabs had, so every old link opens its page directly.
 *
 * The groups are named for what is in them (the owner's ask 2026-11-14, after You / AppuBot / Bots / This Mac read
 * as arbitrary): Account (the person, the money, the team), AI (what bots think and speak with), Connections (what
 * they reach and what reaches them: apps, chat channels, phones, another computer's bots), Computer (how the computer
 * picked in Settings' switcher behaves) and App (how AppuBot looks and which version it is).
 */

export type SettingsGroupId = 'account' | 'ai' | 'connections' | 'computer' | 'app';

export interface SettingsPage {
  id: SettingsSection;
  /** the page's name in the nav, over the page and in the search */
  label: string;
  /** the line under the page's title */
  description: string;
  icon: LucideIcon;
}

export interface SettingsNavItem extends SettingsPage {
  group: SettingsGroupId;
}

/*
 * Labels and descriptions are read in the interface's language as they are used (getters over chat-core `t`), so
 * these constants stay constants while a component that re-renders on a language change sees the new words.
 */
/** a word as a heading: its first letter a capital ("computer" → "Computer", in whatever language) */
const heading = (word: string): string => word.charAt(0).toLocaleUpperCase() + word.slice(1);

export const SETTINGS_NAV_GROUPS: { id: SettingsGroupId; label: string }[] = [
  { id: 'account', get label() { return t('settings.page.account'); } },
  { id: 'ai', get label() { return t('settings.group.ai'); } },
  { id: 'connections', get label() { return t('settings.group.connections'); } },
  { id: 'computer', get label() { return heading(t('machine.computer')); } },
  { id: 'app', get label() { return t('settings.group.app'); } },
];

/**
 * The Computer use page: allowing it, background mode, the bot's cursor, and while the system still has to allow
 * something, a way to the Permissions page (where Teach mode's "Set up" goes too).
 */
export const SHOW_COMPUTER_SETTINGS = COMPUTER_USE;

/** A page whose label and line are read in the current language (`settings.page.<id>`, `.desc`). */
const page = (id: SettingsSection, icon: LucideIcon): SettingsPage => ({
  id,
  icon,
  get label() { return t(`settings.page.${id}`); },
  get description() { return t(`settings.page.${id}.desc`, machineParams()); },
});

export const SETTINGS_PAGES: SettingsPage[] = [
  page('account', SettingsUser),
  page('billing', SettingsCard),
  page('team', SettingsUsers),
  page('providers', SettingsBlocks),
  page('usage', SettingsChart),
  page('instructions', SettingsFileText),
  page('about-you', SettingsUserRound),
  page('apps', AppsAdd),
  page('vault', SettingsVault),
  page('voice', SettingsMic),
  page('channels', SettingsChannels),
  page('api', SettingsCode),
  page('transfer', SettingsUpload),
  page('import', SettingsDownload),
  page('general', SettingsGear),
  page('appearance', SettingsSun),
  page('computer', SettingsMonitor),
  page('permissions', SettingsShield),
  page('devices', SettingsDevices),
  page('server', SettingsDrive),
  page('about', SettingsInfo),
  page('whats-new', SettingsSparkles),
  page('storage', SettingsDrive),
  page('trash', SettingsTrash),
];

export function settingsPage(id: SettingsSection): SettingsPage {
  return SETTINGS_PAGES.find((s) => s.id === id) ?? SETTINGS_PAGES[0]!;
}

const row = (group: SettingsGroupId, id: SettingsSection): SettingsNavItem => {
  const page = settingsPage(id);
  return { id, icon: page.icon, group, get label() { return page.label; }, get description() { return page.description; } };
};

export const SETTINGS_NAV_ITEMS: SettingsNavItem[] = [
  // the account, the money and the team first: where people look for them (Team only while on one: SettingsView)
  row('account', 'account'),
  row('account', 'billing'),
  row('account', 'team'),
  // what bots think and speak with: the agents, how much of their plans is left, what every bot is told, their voice
  row('ai', 'providers'),
  row('ai', 'usage'),
  row('ai', 'instructions'),
  row('ai', 'about-you'),
  row('ai', 'voice'),
  // what bots reach and what reaches them: apps and the Vault's saved logins beside them first
  row('connections', 'apps'),
  row('connections', 'vault'),
  row('connections', 'channels'),
  row('connections', 'devices'),
  // scripts and MCP clients on the computer reaching the bots (the computer's own window only: SettingsView)
  row('connections', 'api'),
  // only while an AppuBot computer is on screen (SettingsView): one way, from this Mac to it
  row('connections', 'transfer'),
  // bots from another assistant (Grok Bot, dots, Muse…): a prompt to send it, then the file it answers with
  row('connections', 'import'),
  // how the computer behaves; Computer use only where it exists, Permissions on every system
  row('computer', 'general'),
  ...(SHOW_COMPUTER_SETTINGS ? [row('computer', 'computer')] : []),
  row('computer', 'permissions'),
  row('computer', 'storage'),
  // deleted bots and chats (only where the computer keeps them: SettingsView)
  row('computer', 'trash'),
  row('computer', 'server'),
  // the app itself
  row('app', 'appearance'),
  row('app', 'about'),
  row('app', 'whats-new'),
];

/** The sidebar row of a page (General's for Computer use where it doesn't exist). */
export function settingsNavItem(id: SettingsSection): SettingsNavItem {
  return SETTINGS_NAV_ITEMS.find((s) => s.id === id) ?? SETTINGS_NAV_ITEMS.find((s) => s.id === 'general')!;
}

/** Stable DOM id for a setting row or group, so search results can scroll to it. */
export function settingAnchorId(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  // a title in another script slugs to little or nothing: a short hash of the whole title keeps anchors apart
  const latin = title.replace(/[^\x20-\x7e]/g, '').length;
  if (slug.length >= 3 && latin * 2 >= title.length) return `setting-${slug}`;
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return `setting-${slug ? `${slug}-` : ''}${h.toString(36)}`;
}

/** titles that name the machine ("Keep this PC awake"), shared with the rows they find; in the current language */
export const keepAwakeTitle = (): string => t('general.keepAwake', machineParams());
export const openAtLoginTitle = (): string => t('general.openAtLogin');
/** Settings › Appearance's rows */
export const colorSchemeTitle = (): string => t('appearance.colorScheme');
export const themeTitle = (): string => t('appearance.theme');
export const glassOpacityTitle = (): string => t('appearance.glassOpacity');
export const mathTitle = (): string => t('appearance.math');
export const sendShortcutTitle = (): string => t('appearance.sendShortcut');
export const clockTitle = (): string => t('appearance.clock');
export const animatedBackgroundTitle = (): string => t('appearance.animatedBackground');
export const tooltipsTitle = (): string => t('appearance.tooltips');
export const shapeTitle = (): string => t('appearance.shape');
/** "Chat shows": the bot's replies alone, or its work too (Appearance › Chats; the words General's hidden row had) */
export const chatShowsTitle = (): string => t('general.chatShows');
/** Settings › Transfer: its page's title names the Mac the bots come from ("Transfer from Sarthak’s MacBook Pro") */
export const transferTitle = (macName: string): string => t('prefs.title.transfer.from', { name: macName });
/** Settings › Team opened on a team's invite (the account menu's Invite teammates), and the team it names */
export const teamInviteTarget = (team: string): string => `invite:${team}`;
export const invitedTeam = (target: string | null): string | null => (target?.startsWith('invite:') ? target.slice(7) : null);

/*
 * Titles that rows and groups render and other places name (to scroll to them: `settingAnchorId`), in the current
 * language: read once here and again on every language change, so each import reads the words on screen now.
 */
/** Settings › Vault's section: the search finds it by this title. */
export let VAULT_TITLE = '';
/** Settings › Apps' own MCP servers */
export let CONNECTORS_TITLE = '';
export let WHATS_NEW_TITLE = '';
/** Settings › Apps' last row (what was Sign out of the apps account) */
export let DISCONNECT_APPS_TITLE = '';
/** Settings › About's links: the support chat, the site, X, email */
export let LINKS_TITLE = '';
export let CREDITS_TITLE = '';
export let WORK_IN_BACKGROUND_TITLE = '';
/** Settings › Agents' agents from the ACP registry (features/providers/RegistryCatalog.tsx) */
export let MORE_AGENTS_TITLE = '';
/** Settings › Voice's rows (the search finds them by these titles) */
export let SPEECH_MODEL_TITLE = '';
export let ALL_SPEECH_MODELS_TITLE = '';
export let WHICH_LANGUAGE_TITLE = '';
export let VOICE_MODEL_TITLE = '';
export let ALL_VOICE_MODELS_TITLE = '';
export let SPEECH_VOICE_TITLE = '';
export let TELEGRAM_VOICE_TITLE = '';
export let VOICE_STORAGE_TITLE = '';
export let LIVE_CALLS_TITLE = '';
export let LIVE_VOICE_TITLE = '';
export let HEAR_WITH_TITLE = '';
export let READ_WITH_TITLE = '';
/** Settings › Permissions: what AppuBot needs the system to allow (the chat's notices open it) */
export let PERMISSIONS_TITLE = '';
/** Settings › Usage's groups */
export let USAGE_LIMITS_TITLE = '';
export let USAGE_TITLE = '';
export let USAGE_ACTIVITY_TITLE = '';
export let USAGE_BY_MODEL_TITLE = '';
export let USAGE_BY_AGENT_TITLE = '';
/** Settings › Account's groups */
export let ACCOUNT_YOU_TITLE = '';
export let ACCOUNT_COMPUTERS_TITLE = '';
/** the "Only in the cloud" / "Cloud and this Mac" choice (shown to people with a cloud computer that can work) */
export let ACCOUNT_WHERE_TITLE = '';
/** the Fix your computer rows under a computer's Manage (Account) */
export let FIX_COMPUTER_TITLE = '';
/** Settings › Billing's groups */
export let BILLING_PLAN_TITLE = '';
export let BILLING_PLANS_TITLE = '';
export let BILLING_TEAMS_TITLE = '';
/** Settings › Team's groups */
export let TEAM_PEOPLE_TITLE = '';
export let TEAM_LOGINS_TITLE = '';
export let TEAM_PLAN_TITLE = '';
/** Settings › Transfer's groups */
export let TRANSFER_BOTS_TITLE = '';
export let TRANSFER_SKILLS_TITLE = '';
export let TRANSFER_GROUPS_TITLE = '';
export let TRANSFER_VAULT_TITLE = '';
export let TRANSFER_GIT_TITLE = '';
export let TRANSFER_FILES_TITLE = '';
export let TRANSFER_SECRETS_TITLE = '';
/** Settings › Storage's rows */
export let STORAGE_TITLE = '';
export let KEEP_FILES_TITLE = '';
export let KEEP_LOGS_TITLE = '';
/** Settings › API's groups */
export let API_KEYS_TITLE = '';
export let API_MCP_TITLE = '';
/** where the API and the MCP mode are written up */
export const API_DOCS_URL = 'https://github.com/sarthakguptadev/AppuBot/blob/main/docs/api.md';

function readTitles(): void {
  VAULT_TITLE = t('prefs.title.vault.saved');
  CONNECTORS_TITLE = t('prefs.title.apps.connectors');
  WHATS_NEW_TITLE = t('settings.page.whats-new');
  DISCONNECT_APPS_TITLE = t('prefs.title.apps.disconnectAll');
  LINKS_TITLE = t('prefs.title.about.links');
  CREDITS_TITLE = t('prefs.title.about.credits');
  WORK_IN_BACKGROUND_TITLE = t('prefs.title.computer.background');
  MORE_AGENTS_TITLE = t('prefs.title.providers.moreAgents');
  SPEECH_MODEL_TITLE = t('prefs.title.voice.speechModel');
  ALL_SPEECH_MODELS_TITLE = t('prefs.title.voice.allSpeechModels');
  WHICH_LANGUAGE_TITLE = t('prefs.title.voice.whichLanguage');
  VOICE_MODEL_TITLE = t('prefs.title.voice.voiceModel');
  ALL_VOICE_MODELS_TITLE = t('prefs.title.voice.allVoiceModels');
  SPEECH_VOICE_TITLE = t('prefs.title.voice.voice');
  TELEGRAM_VOICE_TITLE = t('prefs.title.voice.telegram');
  VOICE_STORAGE_TITLE = t('prefs.title.voice.storage');
  LIVE_CALLS_TITLE = t('prefs.title.voice.live');
  LIVE_VOICE_TITLE = t('prefs.title.voice.liveVoice');
  HEAR_WITH_TITLE = t('prefs.title.voice.hearWith');
  READ_WITH_TITLE = t('prefs.title.voice.readWith');
  PERMISSIONS_TITLE = t('settings.page.permissions');
  USAGE_LIMITS_TITLE = t('prefs.title.usage.limits');
  USAGE_TITLE = t('prefs.title.usage.used');
  USAGE_ACTIVITY_TITLE = t('prefs.title.usage.activity');
  USAGE_BY_MODEL_TITLE = t('prefs.title.usage.byModel');
  USAGE_BY_AGENT_TITLE = t('prefs.title.usage.byAgent');
  ACCOUNT_YOU_TITLE = t('prefs.title.account.signedIn');
  ACCOUNT_COMPUTERS_TITLE = t('prefs.title.account.computers');
  ACCOUNT_WHERE_TITLE = t('prefs.title.account.where');
  FIX_COMPUTER_TITLE = t('prefs.title.account.fix');
  BILLING_PLAN_TITLE = t('prefs.title.billing.plan');
  BILLING_PLANS_TITLE = t('prefs.title.billing.plans');
  BILLING_TEAMS_TITLE = t('prefs.title.billing.teams');
  TEAM_PEOPLE_TITLE = t('prefs.title.team.people');
  TEAM_LOGINS_TITLE = t('prefs.title.team.logins');
  TEAM_PLAN_TITLE = t('prefs.title.team.plan');
  TRANSFER_BOTS_TITLE = t('prefs.title.transfer.bots');
  TRANSFER_SKILLS_TITLE = t('prefs.title.transfer.skills');
  TRANSFER_GROUPS_TITLE = t('prefs.title.transfer.groups');
  TRANSFER_VAULT_TITLE = t('prefs.title.transfer.vault');
  TRANSFER_GIT_TITLE = t('prefs.title.transfer.git');
  TRANSFER_FILES_TITLE = t('prefs.title.transfer.files');
  TRANSFER_SECRETS_TITLE = t('prefs.title.transfer.secrets');
  STORAGE_TITLE = t('prefs.title.storage.space');
  KEEP_FILES_TITLE = t('prefs.title.storage.keepFiles');
  KEEP_LOGS_TITLE = t('prefs.title.storage.keepLogs');
  API_KEYS_TITLE = t('prefs.api.bots');
  API_MCP_TITLE = t('prefs.api.mcp');
}
readTitles();
onLocaleChange(readTitles);

export interface SettingsSearchEntry {
  section: SettingsSection;
  /** the row or group title exactly as rendered (its anchor is derived from it) */
  title: string;
  keywords?: string;
}

/**
 * A searchable setting: its title (it must match the rendered row's) and the words that find it, both in the current
 * language; the English words (`en`) find it in every language too.
 */
const entry = (section: SettingsSection, title: () => string, words: string): SettingsSearchEntry => ({
  section,
  get title() { return title(); },
  get keywords() {
    const own = t(words);
    const english = (en as Record<string, string>)[words] ?? '';
    return own === english ? own : `${own} ${english}`;
  },
});
const key = (k: string) => (): string => t(k);

/** Every searchable setting. Titles must match the rendered SettingRow / SettingsGroup titles. */
export const SETTINGS_SEARCH_ENTRIES: SettingsSearchEntry[] = [
  entry('appearance', colorSchemeTitle, 'prefs.kw.colorScheme'),
  entry('appearance', themeTitle, 'prefs.kw.background'),
  ...(IS_MAC ? [
    entry('appearance', key('appearance.translucency'), 'prefs.kw.translucency'),
    entry('appearance', key('appearance.reduceTransparency'), 'prefs.kw.reduceTransparency'),
  ] : []),
  entry('appearance', glassOpacityTitle, 'prefs.kw.glassOpacity'),
  entry('appearance', chatShowsTitle, 'prefs.kw.chatShows'),
  entry('appearance', mathTitle, 'prefs.kw.math'),
  entry('appearance', sendShortcutTitle, 'prefs.kw.sendShortcut'),
  entry('appearance', clockTitle, 'prefs.kw.clock'),
  entry('appearance', animatedBackgroundTitle, 'prefs.kw.animatedBackground'),
  entry('appearance', tooltipsTitle, 'prefs.kw.tooltips'),
  entry('appearance', shapeTitle, 'prefs.kw.shape'),
  entry('general', key('general.language.title'), 'prefs.kw.language'),
  entry('general', key('general.model'), 'prefs.kw.model'),
  entry('general', key('general.permissions'), 'prefs.kw.newBotPermissions'),
  entry('general', keepAwakeTitle, 'prefs.kw.keepAwake'),
  entry('general', key('general.lid'), 'prefs.kw.lid'),
  entry('general', key('general.desktopNotifications'), 'prefs.kw.desktopNotifications'),
  entry('general', key('general.phoneNotifications'), 'prefs.kw.phoneNotifications'),
  entry('general', openAtLoginTitle, 'prefs.kw.openAtLogin'),
  entry('providers', key('settings.page.providers'), 'prefs.kw.agents'),
  entry('instructions', key('instructions.title'), 'prefs.kw.instructions'),
  entry('about-you', key('settings.page.about-you'), 'prefs.kw.aboutYou'),
  ...(ACP_REGISTRY ? [entry('providers', () => MORE_AGENTS_TITLE, 'prefs.kw.moreAgents')] : []),
  entry('providers', () => 'Tailscale', 'prefs.kw.tailscale'),
  entry('apps', () => DISCONNECT_APPS_TITLE, 'prefs.kw.disconnectApps'),
  entry('apps', key('prefs.apps.connected'), 'prefs.kw.connectedApps'),
  entry('devices', key('prefs.devices.paired'), 'prefs.kw.pairedDevices'),
  entry('devices', () => 'AppuBot Connect', 'prefs.kw.connect'),
  entry('devices', key('prefs.devices.sameWifi'), 'prefs.kw.sameWifi'),
  entry('devices', key('prefs.tailscale.guide'), 'prefs.kw.tailscaleGuide'),
  ...(SHOW_COMPUTER_SETTINGS ? [
    entry('computer', key('prefs.computer.allow'), 'prefs.kw.allowComputerUse'),
    entry('computer', key('prefs.computer.liveView'), 'prefs.kw.liveView'),
    entry('computer', () => WORK_IN_BACKGROUND_TITLE, 'prefs.kw.workInBackground'),
    entry('computer', key('prefs.computer.cursor'), 'prefs.kw.cursor'),
    entry('computer', key('prefs.computer.quick'), 'prefs.kw.quickTurns'),
    entry('computer', key('prefs.computer.liveViewQuality'), 'prefs.kw.liveViewQuality'),
  ] : []),
  // "cloud" stays a keyword (people search for it), never a name
  entry('account', () => ACCOUNT_YOU_TITLE, 'prefs.kw.accountYou'),
  entry('account', () => ACCOUNT_COMPUTERS_TITLE, 'prefs.kw.accountComputers'),
  entry('account', () => ACCOUNT_WHERE_TITLE, 'prefs.kw.accountWhere'),
  entry('account', () => FIX_COMPUTER_TITLE, 'prefs.kw.fixComputer'),
  entry('billing', () => BILLING_PLAN_TITLE, 'prefs.kw.billingPlan'),
  entry('billing', () => BILLING_PLANS_TITLE, 'prefs.kw.billingPlans'),
  entry('team', () => TEAM_PEOPLE_TITLE, 'prefs.kw.teamPeople'),
  entry('team', () => TEAM_LOGINS_TITLE, 'prefs.kw.teamLogins'),
  entry('team', () => TEAM_PLAN_TITLE, 'prefs.kw.teamPlan'),
  // after Team's own rows, so "invite" finds People first
  entry('billing', () => BILLING_TEAMS_TITLE, 'prefs.kw.billingTeams'),
  entry('import', key('prefs.import.from'), 'prefs.kw.import'),
  entry('transfer', () => TRANSFER_BOTS_TITLE, 'prefs.kw.transferBots'),
  entry('transfer', () => TRANSFER_SKILLS_TITLE, 'prefs.kw.transferSkills'),
  entry('transfer', () => TRANSFER_GROUPS_TITLE, 'prefs.kw.transferGroups'),
  entry('transfer', () => TRANSFER_VAULT_TITLE, 'prefs.kw.transferVault'),
  entry('transfer', () => TRANSFER_GIT_TITLE, 'prefs.kw.transferGit'),
  entry('transfer', () => TRANSFER_FILES_TITLE, 'prefs.kw.transferFiles'),
  entry('channels', key('settings.page.channels'), 'prefs.kw.channels'),
  entry('api', () => API_KEYS_TITLE, 'prefs.kw.apiKeys'),
  entry('api', () => API_MCP_TITLE, 'prefs.kw.mcp'),
  entry('channels', key('prefs.channels.telegramBot'), 'prefs.kw.telegramBot'),
  entry('channels', key('prefs.channels.botToken'), 'prefs.kw.botToken'),
  entry('channels', key('prefs.channels.allowedUsers'), 'prefs.kw.allowedUsers'),
  entry('vault', () => VAULT_TITLE, 'prefs.kw.vault'),
  entry('apps', () => CONNECTORS_TITLE, 'prefs.kw.connectors'),
  entry('usage', () => USAGE_LIMITS_TITLE, 'prefs.kw.usageLimits'),
  entry('usage', () => USAGE_TITLE, 'prefs.kw.usageUsed'),
  entry('usage', () => USAGE_ACTIVITY_TITLE, 'prefs.kw.usageActivity'),
  entry('usage', () => USAGE_BY_MODEL_TITLE, 'prefs.kw.usageByModel'),
  entry('usage', () => USAGE_BY_AGENT_TITLE, 'prefs.kw.usageByAgent'),
  entry('about', key('prefs.about.version'), 'prefs.kw.version'),
  entry('about', () => LINKS_TITLE, 'prefs.kw.links'),
  entry('about', () => CREDITS_TITLE, 'prefs.kw.credits'),
  entry('whats-new', () => WHATS_NEW_TITLE, 'prefs.kw.whatsNew'),
  entry('permissions', () => PERMISSIONS_TITLE, 'prefs.kw.permissions'),
  // last, so Channels' own rows rank first for "telegram"
  entry('voice', () => SPEECH_MODEL_TITLE, 'prefs.kw.speechModel'),
  entry('voice', () => WHICH_LANGUAGE_TITLE, 'prefs.kw.whichLanguage'),
  entry('voice', () => VOICE_MODEL_TITLE, 'prefs.kw.voiceModel'),
  entry('voice', () => SPEECH_VOICE_TITLE, 'prefs.kw.speechVoice'),
  entry('voice', () => TELEGRAM_VOICE_TITLE, 'prefs.kw.telegramVoice'),
  // after the speech rows, so "voice" finds the Voice model first
  entry('voice', () => LIVE_CALLS_TITLE, 'prefs.kw.liveCalls'),
  entry('voice', () => LIVE_VOICE_TITLE, 'prefs.kw.liveVoice'),
  entry('voice', () => HEAR_WITH_TITLE, 'prefs.kw.hearWith'),
  entry('voice', () => READ_WITH_TITLE, 'prefs.kw.readWith'),
  entry('storage', () => STORAGE_TITLE, 'prefs.kw.storage'),
  entry('storage', () => KEEP_FILES_TITLE, 'prefs.kw.keepFiles'),
  entry('storage', () => KEEP_LOGS_TITLE, 'prefs.kw.keepLogs'),
  entry('voice', () => VOICE_STORAGE_TITLE, 'prefs.kw.voiceStorage'),
];
