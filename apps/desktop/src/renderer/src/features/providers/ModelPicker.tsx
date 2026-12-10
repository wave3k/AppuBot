/**
 * The model picker: agent, model and the model's options in one popover, used by the composer (the running chat), the
 * bot editor (that bot's), groups and Settings › General (new bots'). Three columns: a rail of the agents, the
 * favourites at its top (a profile is an agent of its own, marked with its initial; an agent that can't run yet is
 * greyed and says why), the models with a search across every agent (⌘1…⌘9 pick the first nine, ☆ keeps one in the
 * favourites, ⌘⇧↑/↓ move between agents, ⟳ reads the agent's models again; an agent's older models fold under "Show
 * more") and the chosen model's options: its effort levels with the default marked, then its other choices and its
 * switches (Thinking); its speed and Ultracode sit in a footer under the three. The options are always the chosen
 * model's: pointing at another model or opening another agent changes nothing until a model is picked. Models and
 * options are each agent's own, from its catalog (useChoices.ts); which rows show, their order, the search, what the
 * trigger says and what a change of an option writes are chat-core's `model/`.
 *
 * A pick never closes the panel (Esc or a click outside does): a picked model's levels take the focus when it has
 * any, and a model with none says so. Each model keeps its own options: the level, speed, switches and context window
 * last picked for it come back when the model is picked again, and a model nothing was picked for starts on its
 * defaults.
 *
 * The keys: the search has the focus as the panel opens, with the chosen model highlighted where the list shows it.
 * ↑/↓ move the highlight round the list, Home/End take it to an end and Enter picks the highlighted row (a fold opens
 * or closes). → at the end of the search goes to the options, picking a highlighted model first; ← in an empty search
 * goes to the rail, where ↑/↓ move along the agents, Enter or Space opens one and → comes back. The pointer moves the
 * highlight to the row it is over. Tab goes through the rail, the search, each model's ☆ and the options, and past
 * either end of the panel to the trigger or to what follows it; the panel closes once the focus is on another part of
 * the page.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AgentCatalog, CatalogModel, Provider, ProviderOptionDescriptor, ProviderOptionSelection, ServerProviderModel } from '@appubot/protocol';
import { AGENT_DEFAULT_EFFORT, DEFAULT_VARIANT_CHOICE_ID, FAST_MODE_OPTION_IDS, ProviderInstanceId, catalogCapabilities, catalogProviderModels, claudeCatalogHasModel, fastModeSwitch, findProviderModel, modelDisplayName, offeredModels, optionRowId, pickSelections, providerBase, reasoningSelect, rowSelections, startRowId, withModelOption } from '@appubot/protocol';
import {
  DEFAULT_MODEL_PICKER_SETTINGS, adjacentModelPickerProvider, agentInstanceEntries, buildModelPickerList, columnControls, describeComposerEffort, describeModelPickerSidebarItem,
  effortText, getAppModelOptionsForInstance, getDisplayModelName, getTraitsSelection, getTriggerDisplayModelName, giftModelName, resolveModelPickerInitialState,
  selectableProviderOptionChoices, splitSpeed, toggleModelPickerSection, modelRowLimits, planLine, limitsForModel, modelLimitText, providerInitials, providerLogin, providerMark, formatTokens,
  type MessageResolver, type ModelLimits, type ModelPickerInput, type ModelPickerRow, type ModelPickerTab, type ModelPickerViewState, type TraitsSelectionInput,
} from '@appubot/chat-core';
import { Check, ChevronDown, ChevronRight, RefreshCw, Search, Star, Workflow, Zap } from '../../components/ui/icons';
import { FIELD_CLASS, Icon, Popover, ROW_ON, ROW_PRESS, Skeleton, Spinner, cn } from '../../components/ui';
import { shortcut } from '../../lib/platform';
import { useStore } from '../../lib/store';
import { ProviderLogo, RegistryIcon } from './providerLogos';
import { refreshCatalog } from './useChoices';
import { t, useT } from '../../lib/i18n';
import { ModelLimitBadge, ModelLimitsCard, PlanLineRow, TONE_TEXT } from './LimitMeter';
import { refreshLimits, useNow } from './useLimits';
import { rememberPick, rememberedPick, type KeptPick } from './modelPicks';

type Option = { id: string; name: string; description?: string };
type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: 'select' }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: 'boolean' }>;
export interface ModelPick {
  providerId?: string; modelId?: string; effort?: string; fast?: boolean;
  /** one of the model's other options (a switch such as Thinking, a choice of its own) */
  option?: { id: string; value: string | boolean };
  /** with a model: its other options as kept for it, all of them (none: the model's defaults) */
  modelOptions?: ProviderOptionSelection[];
}

/* ---------- agents ---------- */

type Agent = Pick<Provider, 'id' | 'name'> & Partial<Provider>;

/** An agent's mark: its logo, a registry agent's icon, else its initials. */
export function AgentGlyph({ agent, size = 15, className }: { agent: Agent; size?: number; className?: string }) {
  if (providerMark(agent.id)) return <ProviderLogo id={agent.id} size={size} className={cn('text-fg', className)} />;
  if (agent.iconSvg) return <RegistryIcon svg={agent.iconSvg} size={size} className={cn('text-fg', className)} />;
  return <span className={cn('inline-flex shrink-0 items-center justify-center text-[9px] font-semibold text-fg-2', className)} style={{ width: size, height: size }}>{providerInitials(agent.name)}</span>;
}

/** Whether an agent shows a profile name: it is a profile, or a built-in that has some. */
function hasProfiles(a: Agent, all: readonly Provider[]): boolean {
  return !!a.profile || all.some((p) => p.profile?.of === a.id);
}

/** The profile's name ("sarthakfour", "Main") for an agent with profiles, else ''. */
export function profileLabel(a: Agent, all: readonly Provider[]): string {
  if (!hasProfiles(a, all)) return '';
  return a.profile?.name ?? a.profileName ?? t('agents.model.mainProfile');
}

/** "Claude Code · sarthakfour", "Codex". */
function agentName(a: Agent, all: readonly Provider[]): string {
  const base = a.profile ? all.find((p) => p.id === a.profile!.of)?.name ?? a.name.split(' · ')[0] : a.name;
  const prof = profileLabel(a, all);
  return prof ? `${base} · ${prof}` : a.name;
}

/** Why an agent can't run a chat yet ("Not logged in", "Not installed", "Off"), else ''. */
function unavailableWhy(a: Agent): string {
  if (a.installed === undefined) return '';
  if (a.enabled === false) return t('agents.model.off');
  const v = providerLogin(a as Provider);
  return v.kind === 'not_installed' || v.kind === 'logged_out' ? v.label : '';
}

/** "Codex (Not logged in)" */
function agentTitle(a: Agent, all: readonly Provider[]): string {
  const why = unavailableWhy(a);
  return why ? `${agentName(a, all)} (${why})` : agentName(a, all);
}

/** An agent's mark with its profile's initial at the corner, so two profiles of one agent tell apart. */
function AgentMark({ agent, all, size = 15, inRow, className }: { agent: Agent; all: readonly Provider[]; size?: number; inRow?: boolean; className?: string }) {
  const prof = profileLabel(agent, all);
  return (
    <span className={cn('relative inline-flex shrink-0', inRow && prof && 'me-1.5', className)}>
      <AgentGlyph agent={agent} size={size} />
      {prof ? (
        <span aria-hidden className="absolute -end-1.5 -bottom-1 flex h-3 min-w-3 items-center justify-center rounded-[4px] bg-[var(--ab-popover)] px-[2px] text-[8px] leading-none font-semibold text-fg-2 shadow-[0_0_0_1px_color-mix(in_srgb,var(--ab-fg)_12%,transparent)]">
          {[...prof][0]?.toUpperCase()}
        </span>
      ) : null}
    </span>
  );
}

/** The agents to pick from: installed and switched on, plus the current one. */
function useAgents(current: string, all: boolean): Agent[] {
  const providers = useStore((s) => s.providers);
  return useMemo(() => {
    const list: Agent[] = all ? providers.filter((p) => (p.installed && p.enabled) || p.id === current) : providers.filter((p) => p.id === current);
    if (current && !list.some((p) => p.id === current)) list.unshift({ id: current, name: current });
    return list;
  }, [providers, current, all]);
}

/* ---------- favourites ---------- */

const FAV_KEY = 'appubot.modelFavorites';
const favKey = (providerId: string, modelId: string) => `${providerId}::${modelId}`;
const readFavs = (): string[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(FAV_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.includes('::')) : [];
  } catch { return []; }
};
let favs = readFavs();
const favSubs = new Set<() => void>();
/** Star or unstar a model; `same`: the keys that keep the same model under another of its ids. */
function toggleFav(key: string, same: readonly string[] = []): void {
  favs = favs.includes(key) || same.length ? favs.filter((k) => k !== key && !same.includes(k)) : [...favs, key];
  try { localStorage.setItem(FAV_KEY, JSON.stringify(favs)); } catch { /* private mode: this session only */ }
  favSubs.forEach((f) => f());
}
function useFavorites(): string[] {
  return useSyncExternalStore((f) => { favSubs.add(f); return () => favSubs.delete(f); }, () => favs);
}

/* ---------- the options column ---------- */

const COLUMN_ROW = cn(
  'squircle flex h-8 w-full shrink-0 cursor-default items-center gap-2 rounded-control px-2.5 text-start text-copy text-fg outline-none',
  'hover:bg-[color-mix(in_srgb,var(--ab-fg)_5%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--ab-fg)_10%,transparent)]',
  ROW_PRESS, 'disabled:pointer-events-none disabled:opacity-50',
);

/** Up and Down move between the column's rows, and a typed letter finds a level by its name. */
function moveBetweenRows(e: KeyboardEvent<HTMLElement>) {
  const arrow = e.key === 'ArrowDown' || e.key === 'ArrowUp';
  if (!arrow && (e.key.length !== 1 || !e.key.trim() || e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing)) return;
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-effort-row]:not(:disabled)'));
  const i = rows.findIndex((r) => r === document.activeElement);
  const next = arrow
    ? rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))]
    : [...rows.slice(i + 1), ...rows.slice(0, i + 1)].find((r) => r.dataset.effortLevel?.toLowerCase().startsWith(e.key.toLowerCase()));
  if (!next) return;
  e.preventDefault();
  e.stopPropagation();
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
}

/** The picker logic's own English in the app's language: the words it puts after an option's name. */
function useMessages(): MessageResolver {
  const tr = useT();
  return (message) => {
    switch (message) {
      case '{option} On': return `{option} ${tr('shared.form.on')}`;
      case '{option} Off': return `{option} ${tr('shared.form.off')}`;
      case '{label} On': return `{label} ${tr('shared.form.on')}`;
      case '{label} Off': return `{label} ${tr('shared.form.off')}`;
      default: return message;
    }
  };
}

/** One choice of an option: the one in use checked, the default marked. */
function ChoiceRow({ label, description, selected, tabStop, isDefault, onPick }: {
  label: string; description?: string | undefined; selected: boolean;
  /** the column's one tab stop: the choice in use, else the first */
  tabStop: boolean;
  isDefault?: boolean | undefined; onPick: () => void;
}) {
  const tr = useT();
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-effort-row
      // the focus lands on a level after a model is picked, and a typed letter finds one by its name
      data-effort-level={label}
      tabIndex={tabStop ? 0 : -1}
      title={description}
      onClick={onPick}
      className={cn(COLUMN_ROW, selected && 'font-medium')}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {selected ? (
        <>
          {isDefault ? <span className="sr-only">{tr('agents.model.default')}</span> : null}
          <Icon icon={Check} size={14} className="text-accent" />
        </>
      ) : isDefault ? <span className="shrink-0 text-note text-muted">{tr('agents.model.default')}</span> : null}
    </button>
  );
}

/** A two-state option, switched in place: its name over On or Off. */
function SwitchRow({ label, on, onToggle, tabStop, title }: { label: string; on: boolean; onToggle: (next: boolean) => void; tabStop: boolean; title?: string | undefined }) {
  const tr = useT();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      data-effort-row
      data-effort-option={label}
      tabIndex={tabStop ? 0 : -1}
      title={title}
      onClick={() => onToggle(!on)}
      className={cn(COLUMN_ROW, 'h-auto py-1')}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-note text-muted">{label}</span>
        <span className="truncate">{on ? tr('shared.form.on') : tr('shared.form.off')}</span>
      </span>
      <span aria-hidden className={cn('relative inline-flex h-4 w-7 shrink-0 rounded-full transition-colors', on ? 'bg-accent' : 'bg-[color-mix(in_srgb,var(--ab-fg)_18%,transparent)]')}>
        <span className={cn('absolute top-0.5 size-3 rounded-full bg-white shadow-sm transition-[inset-inline-start]', on ? 'start-[14px]' : 'start-0.5')} />
      </span>
    </button>
  );
}

/**
 * A choice besides the effort (a context window, an agent's own option): its name over the one in use, the rest
 * unfolding under it, so any number of them leaves the levels where they are. A pick folds it again; → opens it from
 * the keyboard and ← closes it.
 */
function ChoiceGroupRow({ descriptor, value, tabStop, onPick }: { descriptor: SelectDescriptor; value: string; tabStop: boolean; onPick: (id: string) => void }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const group = useRef<HTMLDivElement>(null);
  /** opened from the keyboard: the choice in use takes the focus */
  const focusChoice = useRef(false);
  useEffect(() => {
    if (!open || !focusChoice.current) return;
    focusChoice.current = false;
    (group.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? group.current?.querySelector<HTMLElement>('[role="radio"]'))?.focus();
  }, [open]);
  const fold = () => { setOpen(false); row.current?.focus(); };
  const choices = selectableProviderOptionChoices(descriptor);
  const current = choices.find((c) => c.id === value)?.label ?? '';
  return (
    <>
      <button
        ref={row}
        type="button"
        aria-expanded={open}
        aria-label={`${descriptor.label}: ${current}`}
        data-effort-row
        data-effort-option={descriptor.label}
        tabIndex={tabStop ? 0 : -1}
        title={descriptor.description}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowRight' || e.altKey || e.ctrlKey || e.metaKey) return;
          e.preventDefault();
          e.stopPropagation();
          focusChoice.current = true;
          setOpen(true);
        }}
        className={cn(COLUMN_ROW, 'h-auto py-1')}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-note text-muted">{descriptor.label}</span>
          <span className="truncate">{current}</span>
        </span>
        <Icon icon={open ? ChevronDown : ChevronRight} size={13} className="-me-0.5 shrink-0 text-muted" />
      </button>
      {open ? (
        <div
          ref={group}
          role="radiogroup"
          aria-label={descriptor.label}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' || e.altKey || e.ctrlKey || e.metaKey) return;
            e.preventDefault();
            e.stopPropagation();
            fold();
          }}
          className="ms-2 flex shrink-0 flex-col gap-0.5 border-s border-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] ps-1"
        >
          {choices.map((c) => (
            <button key={c.id} type="button" role="radio" aria-checked={c.id === value} data-effort-row data-effort-choice={c.label} tabIndex={-1} title={c.description} onClick={() => { if (c.id !== value) onPick(c.id); fold(); }} className={cn(COLUMN_ROW, c.id === value && 'font-medium')}>
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              {c.id === value ? <Icon icon={Check} size={14} className="text-accent" /> : c.isDefault ? <span className="shrink-0 text-note text-muted">{tr('agents.model.default')}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

/**
 * The chosen model's options. Its effort first, under the heading that names it: one row per level in the model's own
 * order, the one picked checked and the model's default marked. Where a model can't say what it runs at until a level
 * is picked for it (OpenCode's), none is checked until then. A model whose only say over its reasoning is Thinking
 * gets On and Off there. Then its other options, one row each. A model with nothing to choose says so in one line,
 * and one whose options are still being read says that instead. What a pick writes is worked out by
 * `getTraitsSelection`; `onSelect` and `onToggle` get the picks that apply. Its speed and Ultracode are the
 * footer's (`OptionsFooter`).
 */
export function OptionsColumn({ traits, onSelect, onToggle, modelName, onLeave, reading }: {
  /** the chosen model's options and what is picked of them; null: no model is chosen (a group's "no pick"), and the column stays empty */
  traits: TraitsSelectionInput | null;
  onSelect: (descriptor: SelectDescriptor, value: string) => void;
  onToggle: (descriptor: BooleanDescriptor, value: boolean) => void;
  /** the model the options are for, beside the heading */
  modelName?: string;
  /** ← from the column (back to the models) */
  onLeave?: () => void;
  /** the model's options are being read from its agent, and nothing is known of them yet */
  reading?: boolean;
}) {
  const tr = useT();
  const resolve = useMessages();
  const selection = traits ? getTraitsSelection(traits, resolve) : null;
  const controls = selection ? columnControls(selection.selectDescriptors, selection.booleanDescriptors) : null;
  const effort = controls?.effort ?? null;
  const others = controls?.others ?? [];
  // the option's own name ("Reasoning", an agent's own), "Options" over a model that has only other choices
  const heading = !effort ? (others.length ? tr('onboarding.mac.options') : tr('agents.model.effort'))
    : effort.descriptor.id === 'thinking' ? tr('shared.tool.thinking')
      : effort.descriptor.label === 'Reasoning' ? tr('agents.model.reasoning') : effort.descriptor.label;
  const pickSelect = (descriptor: SelectDescriptor, value: string) => { if (selection?.changeSelect(descriptor, value)) onSelect(descriptor, value); };
  const pickToggle = (descriptor: BooleanDescriptor, value: boolean) => { if (selection) onToggle(descriptor, value); };
  // the column's one tab stop goes to the effort when there is one, else to the first row under it
  let stop = !effort;
  const takeStop = () => { const mine = stop; stop = false; return mine; };
  return (
    <div
      data-model-picker-effort
      className="flex min-h-0 w-44 shrink-0 flex-col border-s border-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] bg-[color-mix(in_srgb,var(--ab-fg)_2.5%,transparent)]"
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' || e.altKey || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        e.stopPropagation();
        onLeave?.();
      }}
    >
      <div className="shrink-0 px-3 pt-2">
        <div className="flex h-8 items-center gap-2 border-b border-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] text-ui">
          <span data-effort-heading className="shrink-0 text-muted">{heading}</span>
          {modelName ? <span className="ms-auto min-w-0 truncate text-note text-muted">{modelName}</span> : null}
        </div>
      </div>
      <div onKeyDownCapture={moveBetweenRows} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-1.5 pt-2 pb-1.5">
        {!selection ? null : selection.modelIsUnavailable ? selection.descriptors.map((descriptor) => {
          // a model its agent no longer lists: what was picked for it, to read
          const value = selection.currentLabel(descriptor);
          return value ? (
            <div key={descriptor.id} className="shrink-0 px-2.5 py-1">
              <div className="truncate text-note text-muted">{descriptor.label}</div>
              <div className="truncate text-ui text-fg-2">{value}</div>
            </div>
          ) : null;
        }) : (
          <>
            {effort?.kind === 'select' ? (() => {
              const descriptor = effort.descriptor;
              const value = selection.selectValue(descriptor);
              const choices = selectableProviderOptionChoices(descriptor);
              // no level is checked (none picked yet, or one typed into the prompt): the first row then holds the tab stop
              const shown = choices.some((c) => c.id === value);
              return (
                <div role="radiogroup" aria-label={heading} className="flex shrink-0 flex-col gap-0.5">
                  {choices.map((c, i) => (
                    <ChoiceRow key={c.id} label={c.label} description={c.description} selected={c.id === value} tabStop={shown ? c.id === value : i === 0} isDefault={c.isDefault} onPick={() => pickSelect(descriptor, c.id)} />
                  ))}
                </div>
              );
            })() : effort ? (
              <div role="radiogroup" aria-label={heading} className="flex shrink-0 flex-col gap-0.5">
                {([true, false] as const).map((value) => {
                  const on = (effort.descriptor.currentValue === true) === value;
                  return <ChoiceRow key={String(value)} label={value ? tr('shared.form.on') : tr('shared.form.off')} selected={on} tabStop={on} onPick={() => pickToggle(effort.descriptor, value)} />;
                })}
              </div>
            ) : others.length ? null : reading ? (
              <div data-effort-reading className="shrink-0"><Skeleton rows={[34, 46, 30]} icon={false} className="px-0.5" /></div>
            ) : (
              <div data-effort-none className="flex h-8 shrink-0 items-center px-2.5 text-ui text-muted">{tr('agents.model.noLevels')}</div>
            )}
            {others.length ? (
              <div className={cn('flex shrink-0 flex-col gap-0.5', effort && 'mt-1 border-t border-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] pt-1')}>
                {others.map((control) => (control.kind === 'boolean' ? (
                  <SwitchRow
                    key={control.descriptor.id}
                    label={control.descriptor.id === 'thinking' ? tr('shared.tool.thinking') : control.descriptor.label}
                    on={control.descriptor.currentValue === true}
                    onToggle={(next) => pickToggle(control.descriptor, next)}
                    tabStop={takeStop()}
                    title={control.descriptor.description}
                  />
                ) : (
                  <ChoiceGroupRow key={control.descriptor.id} descriptor={control.descriptor} value={selection.selectValue(control.descriptor)} tabStop={takeStop()} onPick={(id) => pickSelect(control.descriptor, id)} />
                )))}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

const FOOT_GROUP = 'flex shrink-0 rounded-control-sm bg-[color-mix(in_srgb,var(--ab-fg)_6%,transparent)] p-0.5';
const FOOT_SEGMENT = 'ab-pill flex h-6 min-w-0 items-center justify-center gap-1 rounded-[6px] px-2 text-note outline-none focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]';
const FOOT_ON = 'bg-[var(--ab-popover)] font-medium text-fg shadow-[0_0_0_1px_color-mix(in_srgb,var(--ab-fg)_10%,transparent)]';
const FOOT_OFF = 'text-muted hover:text-fg';

/**
 * The picker's footer, under its three columns: the chosen model's speed (its tiers, or Standard and Fast) and
 * Ultracode, each one click away. A model with neither has no footer.
 */
export function OptionsFooter({ traits, onSelect, onToggle }: {
  traits: TraitsSelectionInput | null;
  onSelect: (descriptor: SelectDescriptor, value: string) => void;
  onToggle: (descriptor: BooleanDescriptor, value: boolean) => void;
}) {
  const tr = useT();
  const resolve = useMessages();
  const selection = traits ? getTraitsSelection(traits, resolve) : null;
  if (!selection || selection.modelIsUnavailable) return null;
  const { speedSelect, fastToggle, ultracodeToggle } = splitSpeed(selection.selectDescriptors, selection.booleanDescriptors);
  if (!speedSelect && !fastToggle && !ultracodeToggle) return null;
  const fastOn = fastToggle?.currentValue === true;
  const ultraOn = ultracodeToggle?.currentValue === true;
  const bolt = <Icon icon={Zap} size={12} className="shrink-0 [&_path]:fill-current" />;
  return (
    <div data-model-picker-footer className="hairline-t flex shrink-0 flex-wrap items-center gap-2 bg-[color-mix(in_srgb,var(--ab-fg)_2.5%,transparent)] px-3 py-1.5">
      {speedSelect ? (
        <div role="radiogroup" aria-label={speedSelect.label} className={FOOT_GROUP}>
          {selectableProviderOptionChoices(speedSelect).map((c) => {
            const on = c.id === selection.selectValue(speedSelect);
            return (
              <button key={c.id} type="button" role="radio" aria-checked={on} data-speed={c.label} title={c.description} onClick={() => { if (!on && selection.changeSelect(speedSelect, c.id)) onSelect(speedSelect, c.id); }} className={cn(FOOT_SEGMENT, on ? FOOT_ON : FOOT_OFF)}>
                {c.label === 'Fast' || c.label === 'Ultrafast' ? bolt : null}
                <span className="truncate">{c.label}</span>
              </button>
            );
          })}
        </div>
      ) : fastToggle ? (
        <div role="radiogroup" aria-label={tr('agents.model.fast')} className={FOOT_GROUP}>
          {([false, true] as const).map((value) => (
            <button key={String(value)} type="button" role="radio" aria-checked={fastOn === value} data-speed={value ? 'Fast' : 'Standard'} onClick={() => { if (fastOn !== value) onToggle(fastToggle, value); }} className={cn(FOOT_SEGMENT, fastOn === value ? FOOT_ON : FOOT_OFF)}>
              {value ? bolt : null}
              <span className="truncate">{value ? tr('agents.model.fastShort') : tr('agents.model.standard')}</span>
            </button>
          ))}
        </div>
      ) : null}
      {ultracodeToggle ? (
        <div className={FOOT_GROUP}>
          <button type="button" aria-pressed={ultraOn} data-ultracode title={ultracodeToggle.description} onClick={() => onToggle(ultracodeToggle, !ultraOn)} className={cn(FOOT_SEGMENT, ultraOn ? FOOT_ON : FOOT_OFF)}>
            <Icon icon={Workflow} size={12} className="shrink-0" />
            <span className="truncate">{ultracodeToggle.label}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

/* ---------- the agents' rail ---------- */

const FAVS = 'favorites';

/** An agent's name beside its rail button on hover or focus (always: the rail shows only marks). */
function RailTip({ label, el }: { label: string; el: HTMLElement }) {
  const r = el.getBoundingClientRect();
  const panel = el.closest('[role="dialog"]')?.getBoundingClientRect() ?? r;
  const left = panel.left > 220;
  return createPortal(
    <div
      role="tooltip"
      style={{ top: r.top + r.height / 2, ...(left ? { left: panel.left - 8, transform: 'translate(-100%, -50%)' } : { left: panel.right + 8, transform: 'translateY(-50%)' }) }}
      className="glass-popover ab-tip pointer-events-none fixed z-[80] max-w-[260px] rounded-control-sm px-2.5 py-1.5 text-note leading-snug font-medium break-words text-fg"
    >
      {label}
    </div>,
    document.body,
  );
}

function Rail({ items, selected, onSelect, onRight }: {
  items: { id: string; label: string; mark: ReactNode; disabled: boolean }[];
  selected: string;
  /** a click, or Enter or Space on the focused one: the agent's models, the search focused */
  onSelect: (id: string) => void;
  /** → from the rail (to the search) */
  onRight: () => void;
}) {
  const tr = useT();
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ label: string; el: HTMLElement } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [mark, setMark] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`[data-rail="${CSS.escape(selected)}"]`);
    setMark(el ? el.offsetTop + el.offsetHeight / 2 - 10 : null);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selected, items.length]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const show = (label: string, el: HTMLElement) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setTip({ label, el }), 250);
  };
  const hide = () => { if (timer.current) clearTimeout(timer.current); setTip(null); };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); hide(); onRight(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    // ↑/↓ move the focus along the rail; the list is another agent's once that one is picked
    const open = items.filter((i) => !i.disabled);
    const at = open.findIndex((i) => i.id === ((e.target as HTMLElement).closest<HTMLElement>('[data-rail]')?.dataset.rail ?? selected));
    const next = open[(at + (e.key === 'ArrowDown' ? 1 : -1) + open.length) % open.length];
    if (next) box.current?.querySelector<HTMLElement>(`[data-rail="${CSS.escape(next.id)}"]`)?.focus();
  };
  return (
    <div role="toolbar" aria-orientation="vertical" aria-label={tr('agents.custom.agents')} data-model-picker-rail onKeyDown={onKey} className="w-11 shrink-0 overflow-hidden bg-[color-mix(in_srgb,var(--ab-fg)_3%,transparent)]">
      <div className="h-full overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div ref={box} className="relative flex min-h-full flex-col gap-1 p-1">
          {mark !== null ? <span aria-hidden className="pointer-events-none absolute end-0.5 z-10 h-5 w-[3px] rounded-full bg-accent transition-[top] duration-200 ease-out" style={{ top: mark }} /> : null}
          {items.map((it, i) => (
            <div key={it.id} className="contents">
              <button
                type="button"
                data-rail={it.id}
                aria-pressed={it.id === selected}
                aria-label={it.label}
                aria-disabled={it.disabled || undefined}
                tabIndex={it.id === selected ? 0 : -1}
                onClick={() => { if (!it.disabled) onSelect(it.id); }}
                onMouseEnter={(e) => show(it.label, e.currentTarget)}
                onMouseLeave={hide}
                onFocus={(e) => show(it.label, e.currentTarget)}
                onBlur={hide}
                className={cn(
                  'squircle relative flex aspect-square w-full items-center justify-center rounded-control-sm outline-none transition-colors',
                  it.disabled ? 'cursor-not-allowed opacity-40' : 'hover:bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)]',
                  it.id === selected && 'bg-[color-mix(in_srgb,var(--ab-fg)_10%,transparent)]',
                )}
              >
                {it.mark}
              </button>
              {i === 0 && it.id === FAVS && items.length > 1 ? <span aria-hidden className="mx-1 border-b border-[color-mix(in_srgb,var(--ab-fg)_10%,transparent)]" /> : null}
            </div>
          ))}
        </div>
      </div>
      {tip ? <RailTip label={tip.label} el={tip.el} /> : null}
    </div>
  );
}

/* ---------- the picker ---------- */

/** the `unset` row's key */
const UNSET_KEY = '__unset__';
/** the key of an agent's "Default" row (no model picked: the one its agent starts on) */
const defaultRowKey = (providerId: string) => `__default__::${providerId}`;

/**
 * A row of the list: ours on top ("Each bot's own", "Default": no model picked), then the list's own (a model, or the
 * fold over an agent's older models or over one of its backends).
 */
type Row =
  | { kind: 'unset'; key: string; name: string }
  | { kind: 'default'; key: string; providerId: string; name: string }
  | ModelPickerRow;

/** how long the pointer rests on a row before its limits card shows */
const HOVER_CARD_MS = 300;

/** A model's options with its level names in the app's language. */
function shownCapabilities(capabilities: ServerProviderModel['capabilities']): ServerProviderModel['capabilities'] {
  const select = reasoningSelect(capabilities?.optionDescriptors);
  if (!capabilities?.optionDescriptors || !select) return capabilities;
  return {
    ...capabilities,
    optionDescriptors: capabilities.optionDescriptors.map((d) => (d.type === 'select' && d.id === select.id ? { ...d, options: d.options.map((o) => ({ ...o, label: o.id === DEFAULT_VARIANT_CHOICE_ID ? t('agents.model.default') : effortText({ id: o.id, name: o.label }).name })) } : d)),
  };
}

/**
 * An agent's models as the picker's logic reads them: its catalog's (AppuBot AI's narrowed to what its credit pays
 * for). A chat's own lists stand in while its agent's catalog has nothing, and give the model it runs its levels
 * where the catalog has none for it yet.
 */
function agentServerModels(providerId: string, catalog: AgentCatalog | undefined, own?: { models?: Option[] | undefined; efforts?: Option[] | undefined; modelId: string }): ServerProviderModel[] {
  const listed = offeredModels(providerId, catalog?.models ?? []);
  const ownLevels = (id: string) => (own?.efforts?.length && id === own.modelId ? own.efforts : undefined);
  const models = listed.length
    ? catalogProviderModels(providerId, { models: listed.map((m) => { const levels = m.capabilities === undefined && m.efforts === undefined ? ownLevels(m.id) : undefined; return levels ? { ...m, efforts: levels } : m; }) })
    : (own?.models ?? []).map((m): ServerProviderModel => { const levels = ownLevels(m.id); return { slug: m.id, name: m.name, isCustom: false, capabilities: catalogCapabilities(providerId, { id: m.id, name: m.name, ...(levels ? { efforts: levels } : {}) }) }; });
  return models.map((m) => ({ ...m, capabilities: shownCapabilities(m.capabilities) }));
}

/**
 * The options of a model this picker keeps: its effort always, an option that is a row of the agent's session (a
 * context window: the model's id says it), fast mode and the rest where the picker has somewhere to keep them. An
 * agent's own mode is the permission picker's.
 */
function keptOptions(descriptors: ReadonlyArray<ProviderOptionDescriptor>, keep: { fast: boolean; fastToo: boolean; others: boolean }, rows?: CatalogModel['optionModelIds']): ProviderOptionDescriptor[] {
  const reasoning = reasoningSelect(descriptors);
  const out = descriptors.filter((d) => {
    if (d.id === reasoning?.id || rows?.[d.id]) return true;
    if (d.type === 'boolean' && FAST_MODE_OPTION_IDS.includes(d.id)) return keep.fast;
    return keep.others && d.role !== 'mode';
  });
  // the running agent offers fast mode for this model though its catalog names none
  if (keep.fast && keep.fastToo && !fastModeSwitch(out)) out.push({ id: 'fastMode', label: 'Fast mode', type: 'boolean' });
  return out;
}

/**
 * Whether a model gets a fast switch though its options name none: its agent's catalog doesn't say what the model
 * offers (a computer from before 2026-12-02), or the chat's running session offers one. Never the latter for a model
 * of Claude Code's own catalog: the catalog says whether the model has a fast speed, and what a chat reports is of
 * the model its session last ran.
 */
export function fastBesideOptions(providerId: string, modelId: string, said: { offered: boolean; told: boolean; running: boolean }): boolean {
  if (!said.offered) return false;
  if (!said.told) return true;
  return said.running && !(providerBase(providerId) === 'claude-code' && claudeCatalogHasModel(modelId));
}

/**
 * Where a key takes the list's highlight among `count` rows: one row on, wrapping at either end, or straight to an
 * end. From no row (-1) the next is the first row and the previous the last.
 */
export function movedHighlight(at: number, to: 'next' | 'previous' | 'first' | 'last', count: number): number {
  if (count <= 0) return -1;
  if (to === 'first') return 0;
  if (to === 'last') return count - 1;
  if (to === 'next') return (at + 1) % count;
  return at < 0 ? count - 1 : (at - 1 + count) % count;
}

/** a small text action inside the list (try again, refresh models) */
const NOTE_BUTTON = 'ab-pill rounded-md px-2 py-0.5 text-note text-accent outline-none hover:bg-surface-2 focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]';

/** The chrome trigger (the composer's footer, beside send): 28px with 12px labels that brighten on hover. */
export const CHROME_TRIGGER = cn(
  'ab-pill squircle inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-control-sm px-2.5 text-note whitespace-nowrap text-muted',
  'hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:outline-none aria-expanded:bg-surface-2 aria-expanded:text-fg',
);
/**
 * The field trigger (bot editor, Settings): the app's input as a pill, its choice from the left, the chevron at the
 * end. It fills its wrapper; a wrapper of auto width (Settings' rows) makes it hug what it says.
 */
export const FIELD_TRIGGER = cn(FIELD_CLASS, 'field-trigger ab-pill flex h-9 w-full min-w-0 items-center gap-2 overflow-hidden rounded-control ps-3 pe-2.5 text-start whitespace-nowrap');

export function ModelPicker({
  context, providerId, modelId, effort, onChange, models: ownModels, efforts: ownEfforts, fast, fastAvailable = false, modelOptions, contextSize,
  allowAgentSwitch = true, variant = context === 'thread' ? 'chrome' : 'field', side = context === 'thread' ? 'top' : 'bottom',
  align = context === 'thread' ? 'end' : 'start', label = t('agents.model.label'), className, unset,
}: {
  /**
   * A choice of "no pick here" above every agent's models (a group's "Each bot's own"): `on` while nothing is picked,
   * when the trigger reads `label`; choosing it calls `onReset`.
   */
  unset?: { label: string; on: boolean; onReset: () => void };
  /** the running thread (composer), a bot's defaults (editor) or new bots' (Settings): only the latter two offer "Default" (no model picked) */
  context: 'thread' | 'bot' | 'defaults';
  providerId: string;
  /** '' is the agent's own default */
  modelId: string;
  /** '' is none of its own: the model runs at its default */
  effort: string;
  /**
   * A pick. A model comes with its level (the one kept for that model, else ''). A pick that has to ask first (a chat
   * moving to another agent) answers once it went through, and the panel comes back on the picked model's options.
   */
  onChange: (next: ModelPick) => void | Promise<boolean>;
  /** the thread's own lists for its agent (the composer): they stand in where its agent's catalog has nothing yet */
  models?: Option[];
  efforts?: Option[];
  /** fast mode is on; absent: this picker keeps no fast mode (a group), and shows no switch for it */
  fast?: boolean;
  /**
   * Fast mode applies though the model's options name none: the chat's running model offers it (the composer), or a
   * computer from before 2026-12-02 lists the model without its options and the agent has a fast mode (editor, Settings).
   * See `fastBesideOptions`.
   */
  fastAvailable?: boolean;
  /** the model's other options as picked (Thinking off, …); absent: this picker keeps none (a group, new bots'), and shows none */
  modelOptions?: readonly ProviderOptionSelection[];
  /** the chat's context window in tokens (the composer's "(1M)"), when its agent said */
  contextSize?: number;
  allowAgentSwitch?: boolean;
  variant?: 'chrome' | 'field';
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  label?: string;
  className?: string;
}) {
  const tr = useT();
  const resolve = useMessages();
  const providers = useStore((s) => s.providers);
  const catalogs = useStore((s) => s.catalogs);
  const allLimits = useStore((s) => s.limits);
  const agents = useAgents(providerId, allowAgentSwitch);
  const agent = agents.find((a) => a.id === providerId) ?? { id: providerId, name: providerId };
  const withDefault = context !== 'thread';
  const active = ProviderInstanceId.make(providerId);

  /* the chosen model, as its agent's catalog has it */
  const ownKey = `${(ownModels ?? []).map((m) => m.id).join('\n')}\n\n${(ownEfforts ?? []).map((e) => e.id).join('\n')}`;
  const activeCatalog = catalogs[providerId];
  const activeModels = useMemo(
    () => agentServerModels(providerId, activeCatalog, { models: ownModels, efforts: ownEfforts, modelId }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the chat's own lists by their ids (they are new arrays on every render)
    [providerId, activeCatalog, modelId, ownKey],
  );
  /** '' on a chat: the model its agent starts on */
  const chosen = unset?.on ? undefined : findProviderModel(activeModels, modelId) ?? (modelId ? undefined : activeModels[0]);
  /** the model whose row is checked: none while "Default" or "no pick" is */
  const listModel = unset?.on || (withDefault && !modelId) ? '' : chosen?.slug ?? modelId;

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<Omit<ModelPickerViewState, 'searchQuery'>>({ selectedInstanceId: active, expandedLegacyInstances: new Set(), expandedSubProviderKeys: new Set() });
  const [query, setQuery] = useState('');
  /** the row the search's keys act on, -1 for none */
  const [activeRow, setActiveRow] = useState(-1);
  /** the highlight is where the picker put it (the chosen model, a search's first match), not where a key or the pointer moved it */
  const autoRow = useRef(true);
  /** the row the pointer is over, -1 for none */
  const hoveredRow = useRef(-1);
  /** bumped to bring the highlighted row into view once it is drawn */
  const [reveal, setReveal] = useState(0);
  const anchor = useRef<HTMLSpanElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const listBox = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  /** the model just picked: its levels take the focus once the column shows them */
  const focusLevels = useRef<{ providerId: string; modelId: string } | null>(null);
  /** the search lost the focus to another window, not to another part of the panel */
  const leftWindow = useRef(false);
  /** the last press was the pointer's, not a key's: a level it hands the focus to shows no focus mark */
  const byPointer = useRef(false);
  const listId = useId();
  const favorites = useFavorites();
  const tab = view.selectedInstanceId;

  /* every agent with its models, and the rows the open tab or the search shows (chat-core `model/ModelPickerContent`) */
  const pickerInput = (): ModelPickerInput => {
    const modelsOf = new Map(agents.map((a) => [a.id, a.id === providerId ? activeModels : agentServerModels(a.id, catalogs[a.id])]));
    const instanceEntries = agentInstanceEntries(agents.map((a) => ({ builtin: false, enabled: true, installed: true, authStatus: 'unknown' as const, ...a })), (id) => modelsOf.get(id) ?? []);
    return {
      activeInstanceId: active,
      model: listModel,
      lockedProvider: null,
      instanceEntries,
      modelOptionsByInstance: new Map(instanceEntries.map((e) => [e.instanceId, getAppModelOptionsForInstance(DEFAULT_MODEL_PICKER_SETTINGS, e, e.instanceId === active ? listModel : null)])),
      // a favourite kept under another of the model's ids (the one its session lists) is the same model
      favorites: favorites.flatMap((k) => {
        const i = k.indexOf('::');
        const models = modelsOf.get(k.slice(0, i));
        return models ? [{ provider: ProviderInstanceId.make(k.slice(0, i)), model: findProviderModel(models, k.slice(i + 2))?.slug ?? k.slice(i + 2) }] : [];
      }),
      // an agent that can't run yet is greyed in the rail and says why; setting it up is Settings' job
      canOpenProviderSetup: false,
    };
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `pickerInput` reads exactly these
  const input = useMemo(() => (open ? pickerInput() : null), [open, agents, catalogs, providerId, activeModels, listModel, favorites]);
  const list = useMemo(() => (input ? buildModelPickerList({ ...input, ...view, searchQuery: query }) : null), [input, view, query]);
  const searching = !!list?.isSearching;
  const entryOf = (id: string) => input?.instanceEntries.find((e) => e.instanceId === id);
  const rows = useMemo<Row[]>(() => {
    if (!list) return [];
    if (list.isSearching || tab === 'favorites') return list.rows;
    // ours on top: "no pick here" (a group), then "Default" (no model picked: the one the agent starts on)
    const own: Row[] = [];
    if (unset) own.push({ kind: 'unset', key: UNSET_KEY, name: unset.label });
    if (withDefault) own.push({ kind: 'default', key: defaultRowKey(tab), providerId: tab, name: tr('agents.model.default') });
    return [...own, ...list.rows];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, tab, withDefault, unset?.label]);

  const tabCatalog = tab === 'favorites' ? undefined : catalogs[tab];
  const tabAgent = agents.find((a) => a.id === tab);
  const loading = !searching && tab !== 'favorites' && !list?.rows.length && (!tabCatalog || (tabCatalog.refreshing && !tabCatalog.models.length));

  const isCurrent = (r: Row) => (
    r.kind === 'unset' ? !!unset?.on
      : r.kind === 'default' ? !unset?.on && r.providerId === providerId && !modelId
        : r.kind === 'model' && r.isSelected
  );
  /** a row's name as the list shows it */
  const rowName = (r: Row): string => (r.kind === 'model' ? getDisplayModelName(r.model) : r.kind === 'legacy' ? '' : r.name);

  /* plan limits: what's left of each agent's subscription, per model (features/providers/useLimits.ts) */
  const now = useNow(30_000);
  // usage only for an agent that can run: a logged-out one shows none
  const limitsOf = (pid: string) => {
    const a = agents.find((x) => x.id === pid);
    return a && unavailableWhy(a) ? undefined : allLimits.find((l) => l.providerId === pid);
  };
  const rowLimits = (r: Row): ModelLimits | undefined => (
    r.kind === 'model' ? limitsForModel(limitsOf(r.model.instanceId), { id: r.model.slug, name: r.model.name, description: catalogs[r.model.instanceId]?.models.find((m) => m.id === r.model.slug)?.description }, now) : undefined
  );
  const [hoverCard, setHoverCard] = useState<{ key: string; top: number; left: number; right: boolean } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHover = () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); hoverTimer.current = null; };
  const armHover = (r: Row, el: HTMLElement) => {
    cancelHover();
    if (!rowLimits(r)) { setHoverCard(null); return; }
    hoverTimer.current = setTimeout(() => {
      const rect = el.getBoundingClientRect();
      const panel = el.closest('[role="dialog"]')?.getBoundingClientRect() ?? rect;
      // the card sits beside the panel, on the side with room
      const right = panel.left < 320;
      setHoverCard({ key: r.key, top: rect.top, left: right ? panel.right + 8 : panel.left - 8, right });
    }, HOVER_CARD_MS);
  };
  useEffect(() => { if (!open) { cancelHover(); setHoverCard(null); } }, [open]);
  useEffect(() => { setHoverCard(null); }, [tab, query]);

  const focusSearch = () => window.requestAnimationFrame(() => search.current?.focus({ preventScroll: true }));
  /** focus the checked level, else the first; `any`: else the column's first row. False when nothing took the focus. */
  const focusEffort = (rows: 'levels' | 'any'): boolean => {
    const col = body.current?.querySelector('[data-model-picker-effort]');
    const row = col?.querySelector<HTMLElement>('[data-effort-level][aria-checked="true"]') ?? col?.querySelector<HTMLElement>('[data-effort-level]') ?? (rows === 'any' ? col?.querySelector<HTMLElement>('[data-effort-row]') : null);
    row?.focus({ preventScroll: true, ...(byPointer.current ? { focusVisible: false } : {}) });
    row?.scrollIntoView({ block: 'nearest' });
    return !!row;
  };
  const focusRail = () => body.current?.querySelector<HTMLElement>('[data-model-picker-rail] [aria-pressed="true"]')?.focus();
  /*
   * Tab: the panel is drawn at the end of the page, and a stop right after the trigger stands for it. Tab from the
   * trigger comes into the panel, and Tab past either end of the panel goes on to what follows the trigger (the panel
   * closes then), or back to the trigger.
   */
  const guard = useRef<HTMLSpanElement>(null);
  /** the stop is only a step on the focus's way out of the panel */
  const passing = useRef(false);
  const panelStops = (): HTMLElement[] => [...(body.current?.querySelectorAll<HTMLElement>('button, input, [tabindex]') ?? [])].filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0);
  const onPanelKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
    const stops = panelStops();
    const end = e.shiftKey ? stops[0] : stops[stops.length - 1];
    const at = document.activeElement;
    if (!end || !at || (at !== end && !(end.compareDocumentPosition(at) & (e.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING)))) return;
    // the key's own move then starts from the stop beside the trigger
    passing.current = true;
    guard.current?.focus();
  };

  // it opens on the favourites when one can be picked, else on the current agent's models, the fold that holds the
  // current model open and the current model active
  const toggle = (e: { detail: number; screenX: number; screenY: number }) => {
    focusLevels.current = null;
    if (open) return setOpen(false);
    // where the pointer is (a click; the keyboard's has no place), so that its first move over the list counts as one
    pointerAt.current = e.detail > 0 ? { x: e.screenX, y: e.screenY } : null;
    byPointer.current = e.detail > 0;
    hoveredRow.current = -1;
    leftWindow.current = false;
    const first = resolveModelPickerInitialState(pickerInput());
    setView(unset?.on ? { ...first, selectedInstanceId: active } : first);
    setQuery('');
    // every agent's catalog, now (read again where it's over five minutes old), and the plans' limits likewise
    void refreshCatalog('stale');
    void refreshLimits('stale');
    setOpen(true);
  };
  const selectTab = (id: ModelPickerTab) => {
    setView((v) => ({ ...v, selectedInstanceId: id }));
    setQuery('');
    // a tap on a touch screen would raise its keyboard
    if (!window.matchMedia('(pointer: coarse)').matches) focusSearch();
  };
  /*
   * The highlight: the row the search's keys act on. With the search focused it starts on the chosen model (a search's
   * first match), on no row where the list doesn't show that model. The pointer moves it to the row it is over and takes
   * it away as it leaves that row for outside the list; the focus leaving the search takes it away too. From no row, ↓ is
   * the first row and ↑ the last.
   */
  const placeHighlight = () => {
    const i = document.activeElement !== search.current ? -1 : searching ? (rows.length ? 0 : -1) : rows.findIndex(isCurrent);
    autoRow.current = true;
    setActiveRow(i);
    setReveal((n) => n + 1);
  };
  const dropHighlight = () => { autoRow.current = false; setActiveRow(-1); };
  useEffect(() => {
    if (open) placeHighlight();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- another list: another agent's, or a search's
  }, [open, tab, query]);
  useEffect(() => {
    if (!open) return;
    hoveredRow.current = -1;
    // models arriving (an agent's list being read) move the rows under a highlight nobody moved: it goes back to its row
    if (autoRow.current) placeHighlight();
    // a fold closing can leave the highlight past the end: it stays on the fold, the last row
    else setActiveRow((a) => Math.min(a, rows.length - 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length]);
  useLayoutEffect(() => {
    const box = listBox.current;
    if (!open || !box) return;
    // with no highlight the chosen model's row is the one to see, else the top of the list
    const at = activeRow >= 0 ? activeRow : searching ? -1 : rows.findIndex(isCurrent);
    if (at <= 0) box.scrollTop = 0;
    else if (at === rows.length - 1) box.scrollTop = box.scrollHeight;
    else box.querySelector<HTMLElement>(`[data-row="${at}"]`)?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when asked: a highlight the pointer makes scrolls nothing
  }, [reveal]);
  const moveActive = (to: 'next' | 'previous' | 'first' | 'last') => {
    if (!rows.length) return;
    autoRow.current = false;
    setActiveRow((a) => movedHighlight(a, to, rows.length));
    setReveal((x) => x + 1);
  };
  /** where the pointer last was: the list scrolling under a resting pointer (the arrow keys do that) is no move of it */
  const pointerAt = useRef<{ x: number; y: number } | null>(null);
  const pointerMoved = (e: { screenX: number; screenY: number }): boolean => {
    const was = pointerAt.current;
    if (was?.x === e.screenX && was.y === e.screenY) return false;
    pointerAt.current = { x: e.screenX, y: e.screenY };
    return !!was;
  };
  const hoverRow = (i: number) => { hoveredRow.current = i; autoRow.current = false; setActiveRow(i); };
  /** the pointer out of the list: the highlight goes with it, unless a key has moved it off the pointer's row since */
  const leaveRows = () => {
    const was = hoveredRow.current;
    hoveredRow.current = -1;
    if (was >= 0) setActiveRow((a) => (a === was ? -1 : a));
  };

  /* the chosen model's options and what is picked of them */
  const driver = entryOf(providerId)?.driverKind ?? agentInstanceEntries([{ builtin: false, enabled: true, installed: true, authStatus: 'unknown' as const, ...agent }], () => [])[0]!.driverKind;
  /** the options of one of the chosen agent's models as this picker keeps them, with a pick laid over them */
  const traitsOf = (model: ServerProviderModel, pick: { modelId?: string; effort?: string; fast?: boolean | undefined; modelOptions?: readonly ProviderOptionSelection[] | undefined }, running: boolean): TraitsSelectionInput => {
    const listed = catalogs[providerId]?.models.find((m) => m.id === model.slug);
    const told = listed?.capabilities !== undefined;
    const descriptors = keptOptions(model.capabilities?.optionDescriptors ?? [], { fast: fast !== undefined, fastToo: fastBesideOptions(providerId, model.slug, { offered: fastAvailable, told, running: context === 'thread' && running }), others: modelOptions !== undefined }, listed?.optionModelIds);
    // a running chat on a model that can't say what it runs at, with no level picked, reports its agent's own default:
    // that is what the chat runs at, and no level to check
    const reasoning = reasoningSelect(descriptors);
    const reports = context === 'thread' && running && reasoning?.id === 'variant' && pick.effort === AGENT_DEFAULT_EFFORT && !reasoning.options.some((o) => o.id === AGENT_DEFAULT_EFFORT || o.id === DEFAULT_VARIANT_CHOICE_ID);
    return {
      provider: driver,
      instanceId: active,
      models: [{ ...model, capabilities: { ...model.capabilities, optionDescriptors: descriptors } }],
      model: model.slug,
      // an option that is a row of the agent's session stands at the choice whose row the chat is on
      modelOptions: pickSelections(descriptors, { ...pick, modelOptions: [...(pick.modelOptions ?? []), ...rowSelections(listed, pick.modelId)] }),
      ...(reports ? { reportedModelSelection: { instanceId: active, model: model.slug, options: [{ id: 'variant', value: AGENT_DEFAULT_EFFORT }] } } : {}),
    };
  };
  const traits = chosen ? traitsOf(chosen, { modelId, effort, fast, modelOptions }, true) : null;
  /** the chosen model as its agent's catalog lists it */
  const chosenListed = chosen ? catalogs[providerId]?.models.find((m) => m.id === chosen.slug) : undefined;
  /** what is picked for the chosen model is the model's own from then on */
  const keepForChosen = (pick: KeptPick) => { if (chosen) rememberPick(providerId, chosen.slug, pick); };
  const display = traits ? describeComposerEffort(traits, 'label', resolve) : null;
  /** A pick among the chosen model's options: its level, a row of its agent's session (a context window), else one of its other options. */
  const pickOption = (descriptor: SelectDescriptor, value: string) => {
    const row = optionRowId(chosenListed, descriptor.id, value);
    if (row) { keepForChosen({ row }); return void onChange({ modelId: row }); }
    if (descriptor.id !== reasoningSelect(traits?.models[0]?.capabilities?.optionDescriptors)?.id) {
      keepForChosen({ options: withModelOption(modelOptions, descriptor.id, value) });
      return void onChange({ option: { id: descriptor.id, value } });
    }
    // the choice that sends no level is none of the model's own
    const level = value === DEFAULT_VARIANT_CHOICE_ID ? '' : value;
    keepForChosen({ effort: level });
    void onChange({ effort: level });
  };
  const toggleOption = (descriptor: BooleanDescriptor, value: boolean) => {
    if (FAST_MODE_OPTION_IDS.includes(descriptor.id)) { keepForChosen({ fast: value }); return void onChange({ fast: value }); }
    keepForChosen({ options: withModelOption(modelOptions, descriptor.id, value) });
    void onChange({ option: { id: descriptor.id, value } });
  };

  /**
   * Pick a row: a fold opens or closes, a model becomes the chosen one. A pick never closes the panel: the picked
   * model's levels take the focus when it has any, else the search keeps it. The model comes with its own options
   * (the level, speed, switches and context window kept for it, else its defaults), and the model it replaces keeps
   * the ones it had.
   */
  const choose = (r: Row) => {
    if (r.kind === 'unset') { setOpen(false); if (!unset?.on) unset?.onReset(); return; }
    if (r.kind === 'legacy') { setView((v) => ({ ...v, expandedLegacyInstances: toggleModelPickerSection(v.expandedLegacyInstances, r.instanceId) })); return; }
    if (r.kind === 'subProvider') { setView((v) => ({ ...v, expandedSubProviderKeys: toggleModelPickerSection(v.expandedSubProviderKeys, r.key) })); return; }
    if (r.kind === 'model' && r.disabledReason) return;
    const pid: string = r.kind === 'model' ? r.model.instanceId : r.providerId;
    const mid = r.kind === 'model' ? r.model.slug : '';
    const otherAgent = pid !== providerId;
    // from "no pick" to a pick: the agent and model both, even on the agent shown
    const both = !!unset?.on || otherAgent;
    if (both || (r.kind === 'model' ? mid !== listModel : !!modelId)) {
      const models = otherAgent ? agentServerModels(pid, catalogs[pid]) : activeModels;
      const model = findProviderModel(models, mid) ?? (mid ? undefined : models[0]);
      const listed = catalogs[pid]?.models.find((m) => m.id === model?.slug);
      const kept = rememberedPick(pid, model, listed?.optionModelIds);
      // the model being left keeps what it has
      if (chosen && !unset?.on) {
        const row = Object.values(chosenListed?.optionModelIds ?? {}).flatMap((byChoice) => Object.values(byChoice)).find((id) => id.toLowerCase() === modelId.toLowerCase());
        keepForChosen({
          effort: reasoningSelect(chosen.capabilities?.optionDescriptors)?.options.some((o) => o.id === effort) ? effort : '',
          ...(fast !== undefined ? { fast } : {}), ...(modelOptions !== undefined ? { options: [...modelOptions] } : {}), ...(row ? { row } : {}),
        });
      }
      const next: ModelPick = {
        // the row the model runs by: the one kept for it, else the one its defaults name (its own id for most)
        modelId: mid && listed ? kept.row ?? startRowId(listed) : mid,
        effort: kept.effort,
        ...(fast !== undefined ? { fast: kept.fast } : {}),
        ...(modelOptions !== undefined ? { modelOptions: kept.options } : {}),
      };
      const asked = onChange(both ? { providerId: pid, ...next } : next);
      // a pick that asks first gives way to its question, and the panel comes back once it went through
      if (asked) {
        setOpen(false);
        void asked.then((went) => {
          if (!went) return;
          focusLevels.current = { providerId: pid, modelId: mid };
          setOpen(true);
        });
        return;
      }
    }
    // the column shows the picked model's options once it is the chosen one: its levels take the focus then
    if (isCurrent(r)) window.requestAnimationFrame(() => { if (!focusEffort('levels')) focusSearch(); });
    else focusLevels.current = { providerId: pid, modelId: mid };
  };
  useEffect(() => {
    const want = focusLevels.current;
    if (!open || !want || want.providerId !== providerId) return;
    // the picked model is the chosen one now, by whichever of its ids
    if (want.modelId ? (findProviderModel(activeModels, want.modelId)?.slug ?? want.modelId) !== (chosen?.slug ?? modelId) : !!modelId) return;
    focusLevels.current = null;
    window.requestAnimationFrame(() => { if (!focusEffort('levels')) focusSearch(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the chosen model is these two
  }, [open, providerId, modelId, unset?.on]);

  /* the rail: the favourites, then every agent; one that can't run is greyed (the chat's own stays open) */
  const railEntries = input?.instanceEntries ?? [];
  const railDisabled = (id: string): boolean => {
    const entry = entryOf(id);
    return id !== providerId && (!entry || describeModelPickerSidebarItem({ entry, instanceEntries: railEntries, disabledInstanceIds: list?.lockedDisabledInstanceIds, selectableUnavailableInstanceIds: list?.selectableUnavailableInstanceIds }).isDisabled);
  };
  const stepTab = (by: 1 | -1) => {
    selectTab(adjacentModelPickerProvider({
      entries: railEntries, selectedInstanceId: tab, direction: by, disabledInstanceIds: list?.lockedDisabledInstanceIds,
      selectableUnavailableInstanceIds: new Set([...(list?.selectableUnavailableInstanceIds ?? []), active]),
    }));
  };

  useEffect(() => {
    if (!open) return;
    const pointer = () => { byPointer.current = true; };
    const key = () => { byPointer.current = false; };
    // the focus gone on to another part of the page (Tab past either end of the panel): the panel closes behind it
    const focusIn = (e: FocusEvent) => { const to = e.target as Node; if (!body.current?.contains(to) && !anchor.current?.contains(to)) setOpen(false); };
    window.addEventListener('mousedown', pointer, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('focusin', focusIn);
    return () => { window.removeEventListener('mousedown', pointer, true); window.removeEventListener('keydown', key, true); window.removeEventListener('focusin', focusIn); };
  }, [open]);

  // ⌘1…⌘9 pick a model and ⌘⇧↑/↓ move between agents while the panel is open (ahead of the app's ⌘n bot shortcuts)
  const latest = useRef({ rows, choose, stepTab });
  latest.current = { rows, choose, stepTab };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return;
      if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault(); e.stopPropagation();
        latest.current.stepTab(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (e.shiftKey || !/^[1-9]$/.test(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      const r = latest.current.rows.find((x) => x.kind === 'model' && x.jumpIndex === Number(e.key) - 1);
      if (r) latest.current.choose(r);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    if (e.key === 'ArrowDown') { e.preventDefault(); moveActive('next'); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveActive('previous'); }
    else if (plain && (e.key === 'Home' || e.key === 'End')) { e.preventDefault(); moveActive(e.key === 'Home' ? 'first' : 'last'); }
    else if (e.key === 'Enter') { e.preventDefault(); const r = rows[activeRow]; if (r) choose(r); }
    else if (plain && e.key === 'ArrowLeft' && !query) { e.preventDefault(); focusRail(); }
    else if (plain && e.key === 'ArrowRight' && e.currentTarget.selectionStart === query.length) {
      // → at the end of the search goes to the options. They are the chosen model's, so a highlighted model is picked first.
      const r = rows[activeRow];
      if (r && (r.kind === 'model' || r.kind === 'default') && !isCurrent(r)) { e.preventDefault(); choose(r); }
      else if (focusEffort('any')) e.preventDefault();
    }
  };

  /** Read the agent's models and every model's options again, now. */
  const refreshModels = (id: string) => { void refreshCatalog('force', [id]); };

  /** Star or unstar a model, under whichever of its ids it was kept. */
  const toggleFavorite = (pid: string, slug: string) => {
    const models = pid === providerId ? activeModels : agentServerModels(pid, catalogs[pid]);
    toggleFav(favKey(pid, slug), favorites.filter((k) => { const i = k.indexOf('::'); return k.slice(0, i) === pid && findProviderModel(models, k.slice(i + 2))?.slug === slug; }));
  };

  /* trigger */
  // the model's short name as its agent's catalog has it, else a Claude id read as a name ("claude-haiku-5-5" → "Haiku 5.5"), never the raw id
  const chosenName = chosen ? getTriggerDisplayModelName(chosen, driver) : '';
  const modelName = modelId || !withDefault ? chosenName || giftModelName(agent) || (modelId ? modelDisplayName(modelId) : '') : tr('agents.model.default');
  const suffix = display?.suffix;
  // the level in a word: a chat no level was picked for says "Default" once its agent reports that, and a model whose own level can't be told says so until one is picked
  // ("Default", no model picked, names no model to say that of)
  const levelWord = suffix?.word === AGENT_DEFAULT_EFFORT ? tr('agents.model.default') : suffix?.word === 'Unknown' ? (modelId || !withDefault ? tr('agents.model.unknown') : '') : suffix?.word ?? '';
  const ultracodeName = suffix?.ultracode ? traits?.models[0]?.capabilities?.optionDescriptors?.find((d) => d.id === 'ultracode')?.label ?? 'Ultracode' : '';
  const prof = profileLabel(agent, providers);
  // what's left for this model, only when it matters: "· 18% left" in amber at 20% or under, "· back in 47m" in red
  const curLimits = modelId || context === 'thread' ? limitsForModel(limitsOf(providerId), { id: chosen?.slug || modelId || 'default', name: chosen?.name ?? modelName, description: catalogs[providerId]?.models.find((m) => m.id === chosen?.slug)?.description }, now) : undefined;
  const limitSuffix = curLimits && curLimits.tone !== 'ok' ? (curLimits.tone === 'out' ? modelLimitText(curLimits, now).replace(/^Back/, 'back').replace(/^Used/, 'used') : curLimits.tone === 'extra' ? tr('agents.model.extraUsage') : tr('agents.model.left', { percent: curLimits.left })) : '';
  // When room runs short the profile's name gives way first (it truncates, and a narrow chat hides it), then the
  // context size. The model's name and its level stay: they are what the trigger is for (the side panel's row lets the
  // name truncate before the level goes). A very long custom model id is capped so it can't push everything else out.
  const content: ReactNode = unset?.on ? (
    <>
      <span className="shrink-0 text-fg">{unset.label}</span>
      <Icon icon={ChevronDown} size={variant === 'chrome' ? 12 : 14} className={cn('shrink-0 text-muted', variant === 'chrome' ? 'ms-0.5 opacity-70' : 'ms-auto')} />
    </>
  ) : (
    <>
      <AgentGlyph agent={agent} size={variant === 'chrome' ? 14 : 15} className="shrink-0" />
      {prof ? <span className={cn('max-w-[10rem] min-w-0 truncate text-muted', variant === 'chrome' && '@max-[34rem]:hidden')}>{prof}</span> : null}
      {modelName ? <span className={cn('max-w-[16rem] shrink-0 truncate', variant === 'chrome' ? 'text-fg' : modelId ? 'text-fg' : 'text-fg-2')}>{modelName}</span> : null}
      {levelWord || suffix?.fast || ultracodeName || suffix?.contextWindow ? (
        // the level in a word, then a bolt for the fast speed, a mark for Ultracode, and the context window where the model has a choice of it
        <span data-model-trigger-level className={cn('flex shrink-0 items-center gap-1.5 text-muted', variant === 'chrome' && '@max-[12rem]:hidden')}>
          {levelWord ? <span>{levelWord}</span> : null}
          {suffix?.fast ? <span role="img" aria-label={tr('agents.model.fastShort')} title={tr('agents.model.fastShort')} data-model-trigger-fast className="inline-flex"><Icon icon={Zap} size={12} className="[&_path]:fill-current" /></span> : null}
          {ultracodeName ? <span role="img" aria-label={ultracodeName} title={ultracodeName} data-model-trigger-ultracode className="inline-flex"><Icon icon={Workflow} size={12} /></span> : null}
          {suffix?.contextWindow ? <span data-model-trigger-window>{suffix.contextWindow}</span> : null}
        </span>
      ) : null}
      {/* a model with a choice of context window says the one picked; the chat's own report would only repeat it */}
      {contextSize && !suffix?.contextWindow ? <span className={cn('shrink-0 text-muted opacity-80', variant === 'chrome' && '@max-[30rem]:hidden')}>({formatTokens(contextSize)})</span> : null}
      {limitSuffix && curLimits ? <span className={cn('shrink-0', TONE_TEXT[curLimits.tone])}>· {limitSuffix}</span> : null}
      <Icon icon={ChevronDown} size={variant === 'chrome' ? 12 : 14} className={cn('shrink-0 text-muted', variant === 'chrome' ? 'ms-0.5 opacity-70' : 'ms-auto')} />
    </>
  );
  const fullTitle = [agentTitle(agent, providers), chosen && (modelId || !withDefault) ? getDisplayModelName(chosen) : modelName, [levelWord, suffix?.fast ? tr('agents.model.fastShort') : '', ultracodeName, suffix?.contextWindow ?? ''].filter(Boolean).join(' · '), contextSize ? `(${formatTokens(contextSize)})` : '', curLimits ? modelLimitText(curLimits, now).replace(/^(\d+)%$/, (_, n: string) => tr('agents.model.left', { percent: n })) : ''].filter(Boolean).join(' · ');

  const railItems = [
    { id: 'favorites', label: tr('agents.model.favourites'), disabled: false, mark: <Icon icon={Star} size={17} className={cn(tab === 'favorites' ? 'text-accent' : 'text-fg-2', '[&_path]:fill-current')} /> },
    ...agents.map((a) => ({ id: a.id, label: agentTitle(a, providers), disabled: railDisabled(a.id), mark: <AgentMark agent={a} all={providers} size={18} /> })),
  ];
  const showRail = !searching && agents.length > 0;
  const why = tabAgent ? unavailableWhy(tabAgent) : '';
  // what's left of a plan shows only for an agent that can run (a logged-out one has no usage to speak of)
  const hasPlanLine = !searching && tab !== 'favorites' && !!planLine(limitsOf(tab), now);
  // the rail names the agent; rows show its mark only where they mix agents (Favourites, a search)
  const mixed = searching || tab === 'favorites';
  const readError = !searching && tabCatalog?.error && !tabCatalog.models.length ? tabCatalog.error : '';
  // an agent's models can be read again from its own tab, while it can run
  const canRefresh = !searching && tab !== 'favorites' && !!tabAgent && !unavailableWhy(tabAgent);
  const refreshing = !!tabCatalog?.refreshing;

  return (
    <>
      <span ref={anchor} className={cn('inline-flex min-w-0', variant === 'field' && 'w-full', className)}>
        <button
          type="button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={fullTitle}
          onClick={toggle}
          className={variant === 'chrome' ? CHROME_TRIGGER : FIELD_TRIGGER}
        >
          {content}
        </button>
        {open ? (
          <span
            ref={guard}
            tabIndex={0}
            data-model-picker-guard
            className="sr-only"
            onFocus={(e) => {
              if (passing.current) { passing.current = false; return; }
              const stops = panelStops();
              // from the trigger into the panel's start; from what follows the trigger (⇧Tab) into its end
              (e.relatedTarget === e.currentTarget.previousElementSibling ? stops[0] : stops[stops.length - 1])?.focus();
            }}
          />
        ) : null}
      </span>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} side={side} align={align} label={label} className="squircle rounded-card">
        {/* one fixed height, whatever the agent, the search or the options: the panel never jumps under the pointer */}
        <div ref={body} data-model-picker onKeyDown={onPanelKey} className="flex h-[346px] max-h-[calc(100vh-16px)] w-[520px] max-w-[calc(100vw-16px)] min-w-0 flex-col">
         <div className="flex min-h-0 min-w-0 flex-1">
          {showRail ? <Rail items={railItems} selected={tab} onSelect={(id) => selectTab(id as ModelPickerTab)} onRight={focusSearch} /> : null}

          <div className={cn('flex min-w-0 flex-1 flex-col', showRail && 'border-s border-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)]')}>
            <div className="shrink-0 px-3 pt-2">
              <div className="flex h-8 items-center gap-2 border-b border-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)]">
                <Icon icon={Search} size={14} className="shrink-0 text-muted" />
                <input
                  ref={search}
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onSearchKey}
                  onFocus={() => { if (leftWindow.current) leftWindow.current = false; else placeHighlight(); }}
                  onBlur={() => { if (document.hasFocus()) dropHighlight(); else leftWindow.current = true; }}
                  placeholder={tr('agents.model.search')}
                  aria-label={tr('agents.custom.searchModels')}
                  role="combobox"
                  aria-expanded
                  aria-controls={listId}
                  aria-activedescendant={rows[activeRow] ? `${listId}-${activeRow}` : undefined}
                  className="h-7 min-w-0 flex-1 bg-transparent text-copy text-fg outline-none placeholder:text-muted"
                />
                {canRefresh ? (
                  <button
                    type="button"
                    data-model-picker-refresh
                    aria-label={tr('agents.model.refresh')}
                    title={tr('agents.model.refresh')}
                    aria-busy={refreshing || undefined}
                    // never disabled: a disabled button would drop the keyboard's focus out of the panel
                    onClick={() => { if (!refreshing) refreshModels(tab); }}
                    className="ab-pill squircle -me-1 flex size-6 shrink-0 items-center justify-center rounded-control-sm text-muted outline-none hover:bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] hover:text-fg focus-visible:bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] focus-visible:text-fg"
                  >
                    {refreshing ? <Spinner size={12} /> : <Icon icon={RefreshCw} size={13} />}
                  </button>
                ) : null}
              </div>
            </div>

            <div ref={listBox} id={listId} role="listbox" aria-label={tr('agents.custom.models')} onMouseLeave={leaveRows} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-1.5 pt-2 pb-1.5">
              {rows.map((r, i) => {
                const rowProps = {
                  id: `${listId}-${i}`,
                  'data-row': i,
                  role: 'option',
                  // a press on a row moves no focus: the search keeps it, or the picked model's levels take it
                  onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault(),
                  onClick: () => {
                    // the pressed row is the highlighted one, whether the pointer moved onto it or the list moved under it
                    hoverRow(i);
                    choose(r);
                    // a fold: the rows under the pointer are others now, and it has not moved onto one
                    if (r.kind === 'legacy' || r.kind === 'subProvider') { hoveredRow.current = -1; dropHighlight(); }
                  },
                } as const;
                const rowClass = cn('group/row squircle flex h-8 shrink-0 cursor-default items-center gap-2 rounded-control pe-1 ps-2 text-copy', ROW_PRESS, i === activeRow && ROW_ON);
                // a fold: an agent's older models ("Show more"), or one of its backends
                if (r.kind === 'legacy' || r.kind === 'subProvider') {
                  const name = r.kind === 'legacy' ? (r.isExpanded ? tr('chat.turn.showLess') : tr('apps.view.more')) : r.name;
                  return (
                    <div key={r.key} {...rowProps} aria-selected={false} aria-expanded={r.isExpanded} data-model-picker-fold={r.kind} title={r.kind === 'subProvider' ? r.unavailableReason : undefined} onMouseMove={(e) => { if (pointerMoved(e)) hoverRow(i); }} className={rowClass}>
                      <Icon icon={r.isExpanded ? ChevronDown : ChevronRight} size={13} className="shrink-0 text-muted" />
                      <span className={cn('min-w-0 flex-1 truncate text-fg-2', r.kind === 'subProvider' && r.unavailableReason && 'opacity-60')}>{name}</span>
                      {r.kind === 'subProvider' ? <span className="shrink-0 pe-1.5 text-note text-muted">{r.modelCount}</span> : null}
                    </div>
                  );
                }
                const cur = isCurrent(r);
                const name = rowName(r);
                const model = r.kind === 'model' ? r.model : undefined;
                const rowAgent = model ? agents.find((a) => a.id === model.instanceId) : undefined;
                const lim = rowLimits(r);
                // the plan line says what every model shares: a row's meter only where its own window says more
                const badge = model && !mixed ? modelRowLimits(limitsOf(model.instanceId), lim, now) : lim;
                const fav = r.kind === 'model' && r.isFavorite;
                return (
                  <div
                    key={r.key}
                    {...rowProps}
                    aria-selected={cur}
                    aria-disabled={(r.kind === 'model' && !!r.disabledReason) || undefined}
                    title={r.kind === 'model' ? r.disabledReason ?? undefined : undefined}
                    onMouseEnter={(e) => armHover(r, e.currentTarget)}
                    onMouseMove={(e) => { if (pointerMoved(e)) hoverRow(i); }}
                    onMouseLeave={() => { cancelHover(); setHoverCard((h) => (h?.key === r.key ? null : h)); }}
                    className={rowClass}
                  >
                    {mixed && rowAgent ? <AgentMark agent={rowAgent} all={providers} size={15} inRow /> : null}
                    <span
                      className={cn('min-w-0 truncate', model ? 'text-fg' : 'flex-1 text-fg-2', cur && 'font-medium', (lim?.tone === 'out' || (r.kind === 'model' && r.unavailable)) && 'opacity-60')}
                      onPointerEnter={(e) => { const el = e.currentTarget; el.title = el.scrollWidth > el.clientWidth ? name : ''; }}
                    >
                      {name}
                      {mixed && rowAgent ? <span className="sr-only">, {agentName(rowAgent, providers)}</span> : null}
                    </span>
                    {model ? (
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        {model.subProvider ? <span className="min-w-0 shrink truncate text-note text-muted">{model.subProvider}</span> : null}
                        {r.kind === 'model' && r.showNewBadge ? <span className="shrink-0 rounded-[4px] bg-[color-mix(in_srgb,var(--ab-accent)_16%,transparent)] px-1 text-[10px] leading-[14px] font-semibold tracking-wide text-accent uppercase">{tr('chat.transcript.new')}</span> : null}
                        {r.kind === 'model' && r.unavailable ? <span className="shrink-0 rounded-[4px] px-1 text-[10px] leading-[14px] text-muted shadow-[0_0_0_1px_color-mix(in_srgb,var(--ab-fg)_14%,transparent)]">{tr('prefs.computer.unavailable')}</span> : null}
                      </span>
                    ) : null}
                    {cur ? <Icon icon={Check} size={14} className="shrink-0 text-accent" /> : null}
                    {badge ? <ModelLimitBadge limits={badge} now={now} /> : null}
                    {r.kind === 'model' ? (
                      <button
                        type="button"
                        aria-label={fav ? tr('agents.model.unfav', { name }) : tr('agents.model.fav', { name })}
                        aria-pressed={fav}
                        onClick={(e) => { e.stopPropagation(); toggleFavorite(r.model.instanceId, r.model.slug); }}
                        className={cn(
                          'ab-pill flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:text-fg focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]',
                          // a favourite's star stays (filled), others show on the row's hover or under the keyboard's focus; in Favourites every star is hover-only
                          fav ? 'text-attention' : 'text-muted',
                          (!fav || r.favoriteStarOnHover) && (i === activeRow ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100'),
                        )}
                      >
                        <Icon icon={Star} size={13} className={fav ? '[&_path]:fill-current' : undefined} />
                      </button>
                    ) : null}
                    {r.kind === 'model' && r.jumpIndex !== null ? <kbd className="shrink-0 rounded-[5px] bg-[color-mix(in_srgb,var(--ab-fg)_6%,transparent)] px-1 font-sans text-[11px] leading-[16px] text-muted">{shortcut(String(r.jumpIndex + 1))}</kbd> : null}
                  </div>
                );
              })}
              {loading ? (
                <Skeleton rows={[56, 42, 50, 36]} icon={false} className="px-0.5 pt-0.5" />
              ) : !rows.length || readError || (why && tabAgent?.id === providerId) ? (
                <div className={cn('flex flex-col items-center justify-center gap-2 px-3 text-center text-ui text-muted', rows.length ? 'py-3' : 'flex-1')}>
                  {readError ? (
                      <>
                        <span className="line-clamp-3">{readError}</span>
                        <button type="button" onClick={() => refreshModels(tab)} className={NOTE_BUTTON}>{tr('agents.model.tryAgain')}</button>
                      </>
                    ) : why && tabAgent ? agentTitle(tabAgent, providers)
                      : searching ? tr('agents.model.noMatch')
                        : tab === 'favorites' ? tr('agents.model.noFavs')
                          : (
                            <>
                              <span>{tr('agents.model.none')}</span>
                              <button type="button" onClick={() => refreshModels(tab)} className={NOTE_BUTTON}>{tr('agents.model.refresh')}</button>
                            </>
                          )}
                </div>
              ) : null}
            </div>
            {/* the plan's shared windows, for agents with limits */}
            {hasPlanLine ? <PlanLineRow limits={limitsOf(tab)} now={now} className="hairline-t" /> : null}
          </div>

          <OptionsColumn
            traits={traits}
            modelName={unset?.on ? '' : modelName}
            reading={!!chosen && chosen.capabilities == null && !!activeCatalog?.refreshing}
            onSelect={pickOption}
            onToggle={toggleOption}
            // at once: the next key is the search's
            onLeave={() => search.current?.focus({ preventScroll: true })}
          />
         </div>
          <OptionsFooter traits={traits} onSelect={pickOption} onToggle={toggleOption} />
        </div>

        {/* the windows that count the hovered model */}
        {hoverCard ? (() => {
          const r = rows.find((x) => x.key === hoverCard.key);
          const lim = r && rowLimits(r);
          const l = r?.kind === 'model' ? limitsOf(r.model.instanceId) : undefined;
          if (!r || r.kind !== 'model' || !lim || !l) return null;
          const a = agents.find((x) => x.id === r.model.instanceId);
          return createPortal(
            <ModelLimitsCard
              title={`${rowName(r)} · ${modelLimitText(lim, now).replace(/^(\d+)%$/, (_, n: string) => tr('agents.model.left', { percent: n }))}`}
              subtitle={[a ? agentName(a, providers) : r.model.instanceId, l.plan].filter(Boolean).join(' · ')}
              limits={l}
              model={lim}
              now={now}
              className="fixed z-[80]"
              style={{ top: Math.max(8, Math.min(hoverCard.top - 12, window.innerHeight - 320)), ...(hoverCard.right ? { left: hoverCard.left } : { left: hoverCard.left, transform: 'translateX(-100%)' }) }}
            />,
            document.body,
          );
        })() : null}
      </Popover>
    </>
  );
}
