import { isSelfHostedTarget } from '@appubot/protocol';
import { useT } from '../../lib/i18n';
import { useEffect, useRef, useState, type ComponentType, type KeyboardEvent, type RefObject } from 'react';
import { X } from '../../components/ui/icons';
import { SettingsSearch, SettingsX } from './settingsIcons';
import './settings.css';
import { Button, Icon, Kbd, cn, isDialogOpen } from '../../components/ui';
import { useHotkey } from '../../lib/hooks';
import { ui, useStore, type SettingsSection } from '../../lib/store';
import { SETTINGS_NAV_ITEMS, transferTitle, settingsPage } from './nav';
import { searchSettings, settingRows, type SettingRow } from './settingsSearch';
import { Marked, PALETTE_ROW, PALETTE_ROW_ON, PaletteFooter } from '../../components/layout/PaletteRow';
import { IS_MAC, shortcut } from '../../lib/platform';

type SettingResult = ReturnType<typeof searchSettings<SettingRow>>[number];
import { AboutSection } from './sections/About';
import { ServerSection } from './sections/Server';
import { AppearanceSection } from './sections/Appearance';
import { PermissionsSection } from './sections/Permissions';
import { WhatsNewSection } from '../whatsNew/WhatsNew';
import { AppsSection } from './sections/Apps';
import { ChannelsSection } from './sections/Channels';
import { ComputerUseSection } from './sections/ComputerUse';
import { DevicesSection } from './sections/Devices';
import { GeneralSection } from './sections/General';
import { InstructionsSection } from './sections/Instructions';
import { AboutYouSection } from './sections/AboutYou';
import { usePermissionsNeeded } from './sections/Permissions';
import { ProvidersSection } from './sections/Providers';
import { VoiceSection } from './sections/Voice';
import { UsageSection } from './sections/Usage';
import { VaultSection } from './sections/Vault';
import { StorageSection } from './sections/Storage';
import { TrashSection } from './sections/Trash';
import { AccountSection } from './sections/Account';
import { BillingSection } from './sections/Billing';
import { TeamSection } from './sections/Team';
import { TransferSection } from './sections/Transfer';
import { ImportSection } from './sections/Import';
import { ApiSection } from './sections/Api';
import { ComputerMenu } from '../cloud/ComputerMenu';
import { useCloudLink } from '../cloud/cloudClient';
import { useMacName } from '../../lib/macName';
import { useCloudLacks } from '../cloud/useCloudLacks';
import { useCloud } from '../cloud/cloudAccount';

/*
 * Settings is a page (settings.css holds its colours): a nav down its left (search with "/", 32px rows, 14px labels,
 * Lucide's 16px icons at a 1.5px line) and the section's page beside it: an 18px title, then small grey labels over
 * rounded cards of 38px rows; ✕ at the top right.
 */

const PAGES: Record<SettingsSection, ComponentType> = {
  general: GeneralSection,
  appearance: AppearanceSection,
  providers: ProvidersSection,
  instructions: InstructionsSection,
  'about-you': AboutYouSection,
  apps: AppsSection,
  devices: DevicesSection,
  computer: ComputerUseSection,
  channels: ChannelsSection,
  voice: VoiceSection,
  usage: UsageSection,
  vault: VaultSection,
  storage: StorageSection,
  trash: TrashSection,
  about: AboutSection,
  'whats-new': WhatsNewSection,
  permissions: PermissionsSection,
  account: AccountSection,
  billing: BillingSection,
  team: TeamSection,
  transfer: TransferSection,
  import: ImportSection,
  api: ApiSection,
  server: ServerSection,
};

/*
 * The nav's rows: 32px, 2px apart, a 16px icon and a 14px label in the text colour, 10px corners; a light
 * fill under the pointer, and the chosen or pressed one the darker fill, in place.
 */
const NAV_ROW =
  'no-drag relative flex h-8 w-full min-w-0 items-center gap-2 rounded-[10px] px-[9px] text-start text-[14px] leading-5 text-fg select-none outline-none ' +
  'focus-visible:ring-2 focus-visible:ring-[var(--ab-ring)] focus-visible:ring-inset';
const NAV_ROW_IDLE = 'hover:bg-[var(--st-hover)] active:bg-[var(--st-selected)]';
const NAV_ROW_ACTIVE = 'bg-[var(--st-selected)]';

/** Which pages show here: Voice on a cloud computer only once it reads aloud, no Account/Billing without the account service, Team only on a team. */
function useShownPages(): (id: SettingsSection) => boolean {
  // the cloud computer hears nothing, but one that reads aloud (`VoiceStatus.speaks`) has its voice to pick; Permissions
  // stays there too, as this Mac's notifications alone (it is this Mac that shows them: sections/Permissions.tsx)
  const lacks = useCloudLacks();
  const speaks = useStore((s) => !!s.voice?.speaks);
  // Account and Billing need this Mac's AppuBot account service; Team shows only to people on a team
  const accountOff = useCloud((s) => s.supported === false);
  const onTeam = useCloud((s) => !!s.view?.signedIn && !!s.view.teams?.length);
  // Transfer brings bots from this Mac to the AppuBot computer on screen: only there (one way)
  const onCloud = useCloudLink((s) => s.computer === 'cloud');
  // one of the person's own servers keeps its API (reached over Tailscale); AppuBot Cloud's computers have none
  const onOwnServer = useCloudLink((s) => s.computer === 'cloud' && isSelfHostedTarget(s.team));
  // a computer from before the trash deletes for good: no page for it there
  const hasTrash = useStore((s) => !!s.system?.trash);
  return (id) => !(id === 'trash' && !hasTrash) && !(id === 'voice' && lacks.voice && !speaks)
    && !((id === 'account' || id === 'billing') && accountOff) && !(id === 'team' && !onTeam) && !(id === 'transfer' && !onCloud) && !(id === 'api' && onCloud && !onOwnServer);
}

/** The left column: the search field on top, the computer switcher, then the pages. */
function SettingsNav({ query, setQuery, input, onSearchKey }: {
  query: string; setQuery: (q: string) => void;
  input: RefObject<HTMLInputElement | null>;
  onSearchKey: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const t = useT();
  const active = useStore((s) => s.settingsSection) ?? 'general';
  // its row carries a dot while a permission is missing
  const permissionsNeeded = usePermissionsNeeded();
  const shown = useShownPages();
  const searching = query.trim().length > 0;

  // one list, no headings (the owner's call 2026-11-14, "rm grouping in settings"): the rows keep the order nav.ts
  // lists them in (account, AI, connections, the computer, the app), a little space between one group and the next
  const items = SETTINGS_NAV_ITEMS.filter((r) => shown(r.id));
  const rows = (
    <ul className="flex flex-col gap-0.5">
      {items.map((r, i) => {
        const on = !searching && r.id === active;
        return (
          <li key={r.id} className={cn(i > 0 && items[i - 1]!.group !== r.group && 'mt-2.5')}>
            <button
              type="button"
              aria-current={on ? 'page' : undefined}
              className={cn(NAV_ROW, on ? NAV_ROW_ACTIVE : NAV_ROW_IDLE)}
              onClick={() => { setQuery(''); ui.openSettings(r.id); }}
            >
              <Icon icon={r.icon} size={16} className="shrink-0" />
              <span className="truncate">{r.label}</span>
              {r.id === 'permissions' && permissionsNeeded ? <span aria-label={t('settings.needsAttention')} className="ms-auto size-1.5 shrink-0 rounded-full bg-attention" /> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <nav aria-label={t('settings.nav.aria')} className="flex w-[232px] shrink-0 flex-col border-e border-[var(--st-divider)]">
      {/* the top: the search field, always there (the owner's call 2026-11-27: "like command K but for it"), a nav
          row's size and shape with a hairline round it */}
      {/* macOS: under the window's traffic lights, which sit over this corner now Settings is a page */}
      <div className={cn('shrink-0 px-3 pb-2', IS_MAC ? 'pt-[46px]' : 'pt-[17px]')}>
        <label className="no-drag flex h-8 w-full items-center gap-2 rounded-[10px] px-[9px] text-[14px] text-muted shadow-[inset_0_0_0_1px_var(--st-field-edge)] hover:bg-[var(--st-hover)] focus-within:bg-[var(--st-hover)]">
          <Icon icon={SettingsSearch} size={16} className="shrink-0" />
          <input
            ref={input}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKey}
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            placeholder={t('common.search')}
            aria-label={t('settings.search.aria')}
            role="combobox"
            aria-expanded={searching}
            aria-controls={RESULTS_ID}
            aria-autocomplete="list"
            className="min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
          />
          {searching ? (
            <button type="button" aria-label={t('settings.search.clear')} onMouseDown={(e) => e.preventDefault()} onClick={() => { setQuery(''); input.current?.focus(); }} className="ab-pill flex size-5 shrink-0 items-center justify-center rounded text-muted hover:text-fg">
              <Icon icon={X} size={12} />
            </button>
          ) : <Kbd>{shortcut('F')}</Kbd>}
        </label>
      </div>
      <div className="no-drag min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pb-3">
        {/* whose settings these are: this Mac, the person's cloud computer or a team's (nothing where there is only this one) */}
        <div className="pb-2 empty:hidden"><ComputerMenu inSettings /></div>
        {rows}
      </div>
    </nav>
  );
}

const RESULTS_ID = 'settings-search-results';

/**
 * Settings' search, the ⌘K palette's list over every setting on every page (features/settings/settingsSearch.ts):
 * each row its page's icon, its name with the matched words in semibold and where it is, the highlight moved by the
 * arrows and the pointer; Enter or a click opens it (SettingsPage `pick`).
 */
function SettingsResults({ results, at, setAt, onPick }: {
  results: SettingResult[]; at: number; setAt: (i: number) => void; onPick: (r: SettingResult) => void;
}) {
  const t = useT();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-index="${at}"]`)?.scrollIntoView({ block: 'nearest' }); }, [at]);
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col pt-14">
      <div ref={list} id={RESULTS_ID} role="listbox" aria-label={t('settings.search.results')} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2">
        {results.map((r, i) => (
          <button
            key={r.key}
            type="button"
            id={`${RESULTS_ID}-${i}`}
            role="option"
            aria-selected={i === at}
            tabIndex={-1}
            data-index={i}
            onMouseMove={() => { if (i !== at) setAt(i); }}
            // the field keeps the focus (and its caret)
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(r)}
            className={cn(PALETTE_ROW, 'rounded-control-lg', i === at && PALETTE_ROW_ON)}
          >
            <span className="flex size-5 shrink-0 items-center justify-center text-fg-2"><Icon icon={r.icon} size={16} /></span>
            <span className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="max-w-[65%] shrink-0 truncate text-copy text-fg"><Marked text={r.label} ranges={r.ranges} /></span>
              {r.trail ? <span className="min-w-0 truncate text-note text-muted">{r.trail}</span> : null}
            </span>
          </button>
        ))}
        {!results.length ? <p role="status" className="px-3 py-10 text-center text-copy text-muted">{t('settings.search.none')}</p> : null}
      </div>
      <PaletteFooter verb={results.length ? t('prefs.search.open') : undefined} escKeys={['esc']} escLabel={t('prefs.search.clear')} />
    </div>
  );
}

/** The section's page: its title and line (✕ sits at the overlay's top right), then its settings scrolling below them. */
function SettingsContent() {
  const t = useT();
  const section = useStore((s) => s.settingsSection) ?? 'general';
  const target = useStore((s) => s.settingsTarget);
  const onCloud = useCloudLink((c) => c.computer === 'cloud');
  const page = settingsPage(section);
  const Page = PAGES[section];
  const scroller = useRef<HTMLDivElement>(null);
  const macName = useMacName();
  const title = section === 'transfer' ? transferTitle(macName) : page.label;

  // each section starts at the top
  useEffect(() => { if (scroller.current) scroller.current.scrollTop = 0; }, [section]);
  // search results scroll their row into view once the section has rendered, and it lights up for a moment
  useEffect(() => {
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(target);
      if (!el) return;
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el.classList.remove('settings-found');
      void el.offsetWidth;
      el.classList.add('settings-found');
      el.addEventListener('animationend', () => el.classList.remove('settings-found'), { once: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [section, target]);

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {/* a header row above the scroller, so ✕ never sits on the scrollbar or a card: the page's title and line on the
          content's left edge (the same gutter as the scroller below, so they line up), ✕ level with the title */}
      <div className="relative me-1.5 shrink-0 overflow-clip pt-8 [scrollbar-gutter:stable]">
        <header className="mx-auto flex w-full max-w-4xl flex-col pe-14 ps-[45px]">
          {/* the title alone (each page's line stays its tooltip and the search's) */}
          <h1 key={section} title={section === 'general' && onCloud ? t('settings.page.general.desc.cloud') : page.description} className="ab-fade-in text-[18px] leading-6 font-medium text-fg">{title}</h1>
        </header>
      </div>
      {/* inset from the window's bottom edge and rounded corners: the scrollbar floats inside, like the chat's */}
      <div ref={scroller} tabIndex={-1} className="me-1.5 mb-3 min-h-0 flex-1 overflow-y-auto outline-none [scrollbar-gutter:stable]">
        <div className="settings-page mx-auto flex w-full max-w-4xl flex-col gap-7 pt-[27px] pe-4 pb-9 ps-8">
          {/* a section that changes comes in from just below (index.css .ab-fade-up) */}
          <div key={section} className="ab-fade-up flex flex-col gap-7"><Page /></div>
        </div>
      </div>
    </div>
  );
}

/**
 * Settings as a page of its own (2026-12-05, the owner's call; from 2026-11-27 it was an overlay): it takes the whole
 * window beside the activity bar, with what it covers kept as it was underneath. Escape (once a field has let go),
 * ✕ or another page on the bar closes it.
 */
export function SettingsPage() {
  const t = useT();
  const open = useStore((s) => s.settingsSection !== null);
  const input = useRef<HTMLInputElement>(null);
  const shown = useShownPages();
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const results = searchSettings(settingRows().filter((r) => shown(r.section)), query);
  const searching = query.trim().length > 0;
  const current = results[Math.min(at, results.length - 1)];
  useEffect(() => { setAt(0); }, [query]);

  // Escape closes, unless a dialog or menu owns it; inside a field it only lets go of the field (the search field's
  // own Escape clears it, then closes: `onSearchKey`)
  useHotkey((e) => e.key === 'Escape' && !isDialogOpen(), () => {
    const el = document.activeElement;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) el.blur();
    else ui.closeSettings();
  }, open);
  // the search field takes the keyboard as Settings opens, and on ⌘F or "/" while it is open
  useEffect(() => { if (open) input.current?.focus({ preventScroll: true }); else setQuery(''); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const find = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f';
      const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
      if (!(find || (e.key === '/' && !typing)) || isDialogOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const pick = (r: SettingResult) => {
    setQuery('');
    ui.openSettings(r.section, r.anchor);
  };
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && searching) {
      e.preventDefault();
      // round the ends, as the palette's list does
      if (results.length) setAt((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
    } else if (e.key === 'Enter' && searching) {
      e.preventDefault();
      if (current) pick(current);
    } else if (e.key === 'Escape') {
      // a query clears first; an empty field closes Settings
      e.preventDefault();
      e.stopPropagation();
      if (query) setQuery('');
      else ui.closeSettings();
    }
  };

  if (!open) return null;
  return (
    <div className="app-settings absolute inset-0 flex py-[3px] pr-[3px]">
      <div aria-label={t('common.settings')} role="region" className="settings-sheet ab-fade-in relative flex min-h-0 min-w-0 flex-1 overflow-clip bg-[var(--ab-content)] text-fg">
        {/* the window is dragged by the page's top, as by a header */}
        <div aria-hidden className="drag absolute inset-x-0 top-0 h-7" />
        <SettingsNav query={query} setQuery={setQuery} input={input} onSearchKey={onSearchKey} />
        {searching ? <SettingsResults results={results} at={Math.min(at, Math.max(0, results.length - 1))} setAt={setAt} onPick={pick} /> : <SettingsContent />}
        <Button variant="ghost" size="icon-sm" icon={SettingsX} aria-label={t('common.close')} onClick={ui.closeSettings} className="no-drag absolute top-2.5" style={{ insetInlineEnd: 'calc(10px + var(--wco-right))' }} />
      </div>
    </div>
  );
}
