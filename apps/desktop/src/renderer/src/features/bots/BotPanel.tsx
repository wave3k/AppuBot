/**
 * The side panel's Bot settings pane: everything a bot is set up with, changed here (there is no editor dialog; the
 * avatar, name and job are its top, features/bots/BotHero.tsx). One
 * card of one-line rows, the name at the left and its value or control at the end: the model with its effort, the
 * permission mode, computer use (and the way to allow it on a Mac that hasn't), chief, whose logins it uses on a team's
 * computer, the voice it reads replies in, its apps, its instructions (a row with a right arrow: it opens their editor in the tab, which saves by
 * itself), its backup models (the same, onto their list: BackupModels.tsx) and how full the chat's context is. A model or mode picked here is the chat's at once and becomes the bot's
 * own, so its next threads start on it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CLOUD_VOICE_NAMES, DEFAULT_VOICE_TTS_MODEL, PROACTIVE_LEVELS, ecoActive, type OpenLoop, type ProactiveLevel, findVoiceModel, offersFastMode, withModelOption, type Bot, type CloudReader, type ReadWith } from '@appubot/protocol';
import { botLoginsText, getLocale } from '@appubot/chat-core';
import { AlertCircle, Check, ChevronDown, ChevronLeft, ChevronRight, X } from '../../components/ui/icons';
import { EcoLeaf, Initiative, Radar } from '../../components/ui/icons';
import { BotHero } from './BotHero';
import { EmptyState, Icon, MarkdownEditor, Menu, Select, SettingsCard, Switch, cn, type MenuItem } from '../../components/ui';
import { updateBot } from '../../lib/actions';
import { rpc } from '../../lib/gateway';
import { useAutoSave, useNow } from '../../lib/hooks';
import { COMPUTER_USE } from '../../lib/platform';
import { selectSelectedBot, selectSelectedThread, ui, useStore } from '../../lib/store';
import { ThreadModelPicker } from '../chat/ComposerBar';
import { ContextRing } from '../chat/ContextRing';
import { useCloud } from '../cloud/cloudAccount';
import { useCloudLink } from '../cloud/cloudClient';
import { useComputerAccessMissing } from '../computer/PermissionRows';
import { CHROME_TRIGGER, ModelPicker, type ModelPick } from '../providers/ModelPicker';
import { genericMode } from '../providers/PermissionPicker';
import { PERMISSIONS_TITLE, settingAnchorId } from '../settings/nav';
import { thisMachineName, useT } from '../../lib/i18n';
import { BackupModels } from './BackupModels';
import { PermissionsCard } from './PermissionsCard';
import { useCloudVoices } from '../voice/cloudVoices';
import { VoiceWithMark } from '../voice/voiceServiceLogos';

const ROW = 'flex min-h-11 items-center gap-3 px-3.5 py-1.5';
const ROW_LABEL = 'shrink-0 text-copy text-fg';
/** a picker at a row's end: its value in the row's own type, its chevron on the row's right edge, a long name cut short */
const ROW_PICKER = '-me-2 [&>button]:text-ui [&_.truncate]:min-w-0 [&_.truncate]:shrink';

/** One line of a list: what it is at the left, its value or control at the end. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={ROW}>
      <span className={ROW_LABEL}>{label}</span>
      <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5">{children}</span>
    </div>
  );
}

/**
 * The voice the bot reads its replies in: Settings › Voice's (Default), one of this computer's voice model's, or one
 * of a speech service's whose key the Vault holds.
 */
function BotVoiceRow({ bot, onSave }: { bot: Bot; onSave: (patch: Parameters<typeof updateBot>[1]) => void }) {
  const t = useT();
  const ttsModel = useStore((s) => s.settings?.voice.ttsModel ?? DEFAULT_VOICE_TTS_MODEL);
  const services: Record<CloudReader, ReturnType<typeof useCloudVoices>['voices']> = {
    elevenlabs: useCloudVoices('elevenlabs').voices, cartesia: useCloudVoices('cartesia').voices, deepgram: useCloudVoices('deepgram').voices,
  };
  const own = bot.voice || undefined;
  const groups: { with: ReadWith; label: string; voices: readonly { id: string; name: string }[] }[] = [
    { with: 'device' as const, label: thisMachineName(), voices: findVoiceModel(ttsModel)?.voices ?? [] },
    ...(Object.keys(services) as CloudReader[]).map((p) => ({ with: p, label: CLOUD_VOICE_NAMES[p], voices: services[p] ?? [] })),
  ].filter((g) => g.voices.length);
  const listed = !own || groups.some((g) => g.with === own.with && g.voices.some((x) => x.id === own.voice));
  const pick = (picked: string) => {
    const at = picked.indexOf(':');
    onSave({ voice: at < 0 ? '' : { with: picked.slice(0, at) as ReadWith, voice: picked.slice(at + 1) } });
  };
  const check = (on: boolean) => <Icon icon={Check} size={14} className={cn('shrink-0 text-fg', !on && 'invisible')} />;
  const shown = own && groups.find((g) => g.with === own.with)?.voices.find((x) => x.id === own.voice)?.name;
  const label = t('bots.panel.voice');
  const items: (MenuItem | 'separator')[] = [
    { label: t('bots.panel.voice.default'), current: !own, hint: check(!own), onSelect: () => { if (own) pick(''); } },
    ...(listed ? [] : [{ label: own!.voice, leading: <VoiceWithMark with={own!.with} />, current: true, hint: check(true), onSelect: () => {} }]),
    ...(groups.length ? ['separator' as const] : []),
    ...groups.map((g): MenuItem => ({
      label: g.label,
      leading: <VoiceWithMark with={g.with} />,
      onSelect: () => {},
      items: g.voices.map((x) => {
        const on = own?.with === g.with && own.voice === x.id;
        return { label: x.name, current: on, hint: check(on), onSelect: () => { if (!on) pick(`${g.with}:${x.id}`); } };
      }),
    })),
  ];
  return (
    <Row label={label}>
      <Menu
        align="end"
        anchorClassName={ROW_PICKER}
        items={items}
        trigger={(p) => (
          <button {...p} type="button" aria-label={label} className={CHROME_TRIGGER}>
            {own ? <VoiceWithMark with={own.with} size={14} /> : null}
            <span className="min-w-0 truncate">{own ? (shown ?? own.voice) : t('bots.panel.voice.default')}</span>
            <Icon icon={ChevronDown} size={12} className="shrink-0 text-muted opacity-70" />
          </button>
        )}
      />
    </Row>
  );
}

/**
 * The bot's own agent, model and effort, for a bot with no chat on screen (its chats' picker is `ThreadModelPicker`).
 * Another agent has other models: the one picked there, else its own default (the default agent's default model), and
 * the same permission choice, which the bot keeps as that agent's own.
 */
function BotModel({ bot }: { bot: Bot }) {
  const t = useT();
  const defaultProviderId = useStore((s) => s.settings?.defaultProviderId ?? 'claude-code');
  const defaultModelId = useStore((s) => s.settings?.defaultModelId ?? '');
  const defaultModeId = useStore((s) => s.settings?.defaultModeId ?? 'auto');
  const pick = (n: ModelPick) => {
    const patch: Parameters<typeof updateBot>[1] = {};
    if (n.providerId && n.providerId !== bot.providerId) {
      patch.providerId = n.providerId;
      patch.modelId = n.modelId ?? (n.providerId === defaultProviderId ? defaultModelId : '');
      patch.modeId = genericMode(bot.modeId ?? '') || defaultModeId;
    } else if (n.modelId !== undefined) patch.modelId = n.modelId;
    if (n.effort !== undefined) patch.effort = n.effort;
    if (n.fast !== undefined) patch.fast = n.fast;
    if (n.option) patch.modelOptions = withModelOption(bot.modelOptions, n.option.id, n.option.value);
    // a model comes with the options kept for it
    if (n.modelOptions) patch.modelOptions = n.modelOptions;
    if (Object.keys(patch).length) void updateBot(bot, patch, { errorTitle: t('bots.saveFailed') });
  };
  return (
    <ModelPicker
      context="bot"
      variant="chrome"
      side="bottom"
      align="end"
      className={ROW_PICKER}
      providerId={bot.providerId}
      modelId={bot.modelId ?? ''}
      effort={bot.effort}
      fast={bot.fast}
      fastAvailable={offersFastMode(bot.providerId)}
      modelOptions={bot.modelOptions ?? []}
      onChange={pick}
    />
  );
}

/**
 * A team's cloud computer (§6.11): whose logins the bot uses. On "each person uses their own" it is the person whose
 * device made it, and an admin can hand it to someone else; on "shared" every bot uses the team's.
 */
function LoginsRow({ bot }: { bot: Bot }) {
  const t = useT();
  const cloud = useStore((s) => s.system?.cloud);
  const teamId = useCloudLink((s) => (s.computer === 'cloud' ? s.team : undefined));
  const admin = useCloud((s) => !!s.view?.teams?.find((t) => t.team.id === teamId)?.team.canManage);
  if (!cloud?.logins) return null;
  const members = cloud.members ?? [];
  const value = bot.memberId ?? '';
  const owner = value ? { email: members.find((m) => m.id === value)?.email ?? value } : undefined;
  const canPick = admin && cloud.logins === 'own' && members.length > 0;
  return (
    <Row label={t('bots.panel.logins')}>
      {canPick ? (
        <Select fit value={value} onChange={(e) => void updateBot(bot, { memberId: e.target.value }, { errorTitle: t('bots.saveFailed') })} aria-label={t('bots.panel.whoseLogins')}>
          <option value="">{t('bots.panel.noOne')}</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.email}</option>)}
        </Select>
      ) : <span className="min-w-0 truncate text-ui text-muted">{botLoginsText(cloud.logins, owner)}</span>}
    </Row>
  );
}

/**
 * How the bot should work, in its own words: the view behind Details' Instructions row. The code view's card fills the
 * tab under a way back; edits save by themselves a moment after typing stops (`useAutoSave`; ⌘S and going back save
 * now), so there is no Save button.
 */
function Instructions({ bot, onBack }: { bot: Bot; onBack: () => void }) {
  const t = useT();
  const saved = bot.instructions ?? '';
  const [draft, setDraft] = useState(saved);
  const { queue, flush, busy } = useAutoSave(900);
  // the bot changed them itself (update_bot), or another device did: take it unless an edit is on its way
  const editing = useRef(false);
  editing.current = busy || draft !== saved;
  useEffect(() => { if (!editing.current) setDraft(saved); }, [saved]);
  const edit = (value: string) => {
    setDraft(value);
    // shown at once; a refusal is toasted and put back by updateBot itself
    queue(() => updateBot(bot, { instructions: value }, { errorTitle: t('bots.instructions.saveFailed') }));
  };
  return (
    <div className="flex h-full flex-col px-3.5 pt-1 pb-24">
      <div className="mb-2 flex h-8 shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => { flush(); onBack(); }}
          className="ab-pill squircle -ms-1.5 inline-flex h-8 items-center gap-1 rounded-control-sm pe-3 ps-1.5 text-copy text-fg outline-none hover:bg-fg/5 focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]"
        >
          <Icon icon={ChevronLeft} size={15} className="shrink-0 text-muted" />
          {t('bots.instructions')}
        </button>
        <span className="flex-1" />
        {busy ? <span role="status" className="text-note text-muted">{t('bots.instructions.saving')}</span> : null}
      </div>
      <MarkdownEditor
        value={draft}
        onChange={edit}
        label={t('bots.instructions')}
        ariaLabel={t('bots.instructions.of', { name: bot.name })}
        accent={bot.color}
        lineNumbers={false}
        spellCheck
        placeholder={t('bots.instructions.placeholder')}
        onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) { e.preventDefault(); flush(); } }}
        className="min-h-0 flex-1"
      />
    </div>
  );
}

/** Eco mode's lengths, as the picker offers them (`today`: until the next midnight) */
const ECO_CHOICES = ['off', '30m', '1h', '3h', 'today', 'week', 'always'] as const;
type EcoChoice = typeof ECO_CHOICES[number];

function ecoUntil(choice: EcoChoice, now = Date.now()): number | undefined {
  switch (choice) {
    case '30m': return now + 30 * 60_000;
    case '1h': return now + 3_600_000;
    case '3h': return now + 3 * 3_600_000;
    case 'week': return now + 7 * 24 * 3_600_000;
    case 'today': { const d = new Date(now); d.setHours(24, 0, 0, 0); return d.getTime(); }
    default: return undefined;
  }
}

/**
 * Eco mode (2026-12-07): the bot works with fewer tokens for as long as picked (short replies, a low effort, no
 * background turns); it can also turn on by itself while the agent's plan is nearly used up. The bot can turn it on
 * too (`eco_mode`).
 */
function EcoCard({ bot, onSave }: { bot: Bot; onSave: (patch: Parameters<typeof updateBot>[1]) => void }) {
  const t = useT();
  const now = useNow(30_000);
  const used = useStore((s) => {
    const l = s.limits.find((x) => x.providerId === bot.providerId);
    return l?.windows.length ? Math.max(...l.windows.map((w) => w.usedPercent)) : undefined;
  });
  const state = ecoActive(bot, now, used);
  const auto = !!bot.eco?.auto;
  const pick = (choice: EcoChoice) => {
    const until = ecoUntil(choice);
    onSave({ eco: { on: choice !== 'off', ...(until ? { until } : {}), ...(auto ? { auto } : {}) } });
  };
  const status = state.why === 'limits' ? t('bots.panel.eco.byLimits')
    : state.until ? t('bots.panel.eco.until', { time: new Date(state.until).toLocaleString(getLocale(), new Date(state.until).toDateString() === new Date(now).toDateString() ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' }) })
      : state.on ? t('bots.panel.eco.on') : null;
  return (
    <SettingsCard className="shrink-0">
      <div className={cn(ROW, 'items-start pt-3')}>
        <span aria-hidden className={cn('mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[13px] transition-colors', state.on ? 'bg-[color-mix(in_srgb,var(--ab-success)_22%,transparent)]' : 'bg-fg/[.06] text-muted')}><Icon icon={EcoLeaf} size={14} className={state.on ? 'text-[var(--ab-success)]' : undefined} /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-copy text-fg">{t('bots.panel.eco')}</span>
          <span className={cn('block text-note', state.on ? 'text-[var(--ab-success)]' : 'text-muted')}>{status ?? t('bots.panel.eco.body')}</span>
        </span>
        <Select fit value={state.on && state.why === 'set' ? (bot.eco?.until ? 'custom' : 'always') : 'off'} onChange={(e) => pick(e.target.value as EcoChoice)} aria-label={t('bots.panel.eco')}>
          {state.on && state.why === 'set' && bot.eco?.until ? <option value="custom" disabled>{status}</option> : null}
          {ECO_CHOICES.map((c) => <option key={c} value={c}>{t(`bots.panel.eco.${c}`)}</option>)}
        </Select>
      </div>
      <Row label={t('bots.panel.eco.auto')}>
        <Switch checked={auto} onChange={(v) => onSave({ eco: { on: !!bot.eco?.on, ...(bot.eco?.until ? { until: bot.eco.until } : {}), auto: v } })} label={t('bots.panel.eco.auto')} />
      </Row>
    </SettingsCard>
  );
}

const HOURS = Array.from({ length: 25 }, (_, h) => h);

/**
 * Proactive (2026-12-11, protocol proactive.ts): the bot wakes by itself after a quiet spell, follows up on what was
 * left open with the person, and writes only when it found something worth their time. How eagerly, between which
 * hours, and what it has left open (the person may drop one).
 */
function ProactiveCard({ bot, onSave }: { bot: Bot; onSave: (patch: Parameters<typeof updateBot>[1]) => void }) {
  const t = useT();
  const p = bot.proactive;
  const on = !!p?.on;
  const cur: { on: boolean; level: ProactiveLevel; from: number; to: number; auto: boolean; digest?: number } = { on, level: p?.level ?? 'normal', from: p?.from ?? 9, to: p?.to ?? 22, auto: p?.auto !== false, ...(p?.digest !== undefined ? { digest: p.digest } : {}) };
  const set = (patch: Partial<typeof cur>) => {
    const next = { ...cur, ...patch };
    if (next.digest === undefined) delete next.digest;
    onSave({ proactive: next });
  };
  const [loops, setLoops] = useState<OpenLoop[]>([]);
  const [watching, setWatching] = useState(0);
  const [learned, setLearned] = useState<{ from: number; to: number } | null>(null);
  useEffect(() => {
    if (!on) { setLoops([]); setWatching(0); return; }
    let live = true;
    rpc('proactive.hours', {}).then((r) => { if (live) setLearned(r.hours); }, () => undefined);
    rpc('proactive.loops', { botId: bot.id }).then((r) => { if (live) setLoops(r.loops.filter((l) => l.status === 'open')); }, () => undefined);
    rpc('proactive.watches', { botId: bot.id }).then((r) => { if (live) setWatching(r.watches.filter((w) => w.status === 'on').length); }, () => undefined);
    return () => { live = false; };
  }, [bot.id, on]);
  const drop = (id: string) => { setLoops((l) => l.filter((x) => x.id !== id)); void rpc('proactive.dropLoop', { id }).catch(() => undefined); };
  const hour = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
  return (
    <SettingsCard className="shrink-0">
      <div className={cn(ROW, 'items-start pt-3')}>
        <span aria-hidden className={cn('mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[13px] transition-colors', on ? 'bg-[color-mix(in_srgb,var(--ab-primary)_22%,transparent)]' : 'bg-fg/[.06] text-muted')}><Icon icon={Initiative} size={14} className={on ? 'text-[var(--ab-primary)]' : undefined} /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-copy text-fg">{t('bots.panel.proactive')}</span>
          <span className="block text-note text-muted">{t('bots.panel.proactive.body')}</span>
        </span>
        <Switch checked={on} onChange={(v) => set({ on: v })} label={t('bots.panel.proactive')} />
      </div>
      {on ? (
        <>
          <Row label={t('bots.panel.proactive.level')}>
            <Select fit value={cur.level} onChange={(e) => set({ level: e.target.value as ProactiveLevel })} aria-label={t('bots.panel.proactive.level')}>
              {(Object.keys(PROACTIVE_LEVELS) as ProactiveLevel[]).map((l) => <option key={l} value={l}>{t(`bots.panel.proactive.${l}`)}</option>)}
            </Select>
          </Row>
          <Row label={t('bots.panel.proactive.auto')}>
            <span className="flex items-center gap-2.5">
              <span className="text-note text-muted tabular-nums">
                {cur.auto ? (learned ? t('bots.panel.proactive.autoLearned', { from: hour(learned.from), to: hour(learned.to) }) : t('bots.panel.proactive.autoLearning', { from: hour(cur.from), to: hour(cur.to) })) : null}
              </span>
              <Switch checked={cur.auto} onChange={(v) => set({ auto: v })} label={t('bots.panel.proactive.auto')} />
            </span>
          </Row>
          {cur.auto ? null : <Row label={t('bots.panel.proactive.hours')}>
            <span className="flex items-center gap-1.5">
              <Select fit value={String(cur.from)} onChange={(e) => set({ from: Number(e.target.value) })} aria-label={t('bots.panel.proactive.from')}>
                {HOURS.slice(0, 24).map((h) => <option key={h} value={h}>{hour(h)}</option>)}
              </Select>
              <span className="text-muted">–</span>
              <Select fit value={String(cur.to)} onChange={(e) => set({ to: Number(e.target.value) })} aria-label={t('bots.panel.proactive.to')}>
                {HOURS.slice(1).map((h) => <option key={h} value={h}>{hour(h)}</option>)}
              </Select>
            </span>
          </Row>}
          <Row label={t('bots.panel.proactive.digest')}>
            <Select fit value={cur.digest === undefined ? 'off' : String(cur.digest)} onChange={(e) => set({ digest: e.target.value === 'off' ? undefined : Number(e.target.value) })} aria-label={t('bots.panel.proactive.digest')}>
              <option value="off">{t('bots.panel.proactive.digest.off')}</option>
              {HOURS.slice(0, 24).map((h) => <option key={h} value={h}>{hour(h)}</option>)}
            </Select>
          </Row>
          <div className={cn(ROW, 'flex-col items-stretch gap-1.5 py-2.5')}>
            {watching ? <span className="flex items-center gap-1.5 text-note text-muted"><Icon icon={Radar} size={13} />{t('bots.panel.proactive.watching', { count: watching })}</span> : null}
            <span className="text-note text-muted">{loops.length ? t('bots.panel.proactive.loops', { count: loops.length }) : t('bots.panel.proactive.noLoops')}</span>
            {loops.slice(0, 6).map((l) => (
              <span key={l.id} className="group/loop flex min-w-0 items-center gap-2 text-ui text-fg-2">
                <span className="size-1.5 shrink-0 rounded-full bg-[var(--ab-primary)]" />
                <span className="min-w-0 flex-1 truncate" title={l.why ?? l.what}>{l.what}</span>
                <button type="button" aria-label={t('bots.panel.proactive.drop')} title={t('bots.panel.proactive.drop')} onClick={() => drop(l.id)} className="grid size-5 shrink-0 place-items-center rounded-full text-muted opacity-0 group-hover/loop:opacity-100 hover:bg-fg/10 focus-visible:opacity-100">
                  <Icon icon={X} size={12} />
                </button>
              </span>
            ))}
          </div>
          <button type="button" onClick={() => ui.openPage('journal')} className={cn(ROW, 'w-full text-start text-ui text-fg-2 hover:text-fg')}>
            <span className="min-w-0 flex-1">{t('bots.panel.proactive.journal')}</span>
            <Icon icon={ChevronRight} size={14} className="text-muted" />
          </button>
        </>
      ) : null}
    </SettingsCard>
  );
}


export function BotPanel() {
  const t = useT();
  const bot = useStore(selectSelectedBot);
  const thread = useStore(selectSelectedThread);
  const accessMissing = useComputerAccessMissing();
  /** the bot whose instructions are open (the row's right arrow) */
  const [instructionsFor, setInstructionsFor] = useState<string | null>(null);
  /** the bot whose backup models are open */
  const [backupsFor, setBackupsFor] = useState<string | null>(null);
  const backupModels = useStore((s) => !!s.system?.backupModels);
  const defaultBackups = useStore((s) => s.settings?.defaultBackups?.length ?? 0);
  if (!bot) return <EmptyState title={t('bots.panel.none')} body={t('bots.panel.none.body')} />;
  // the chat on screen, when it is this bot's
  const chat = thread?.botId === bot.id ? thread : undefined;
  const ctx = chat?.context;
  const pct = ctx ? Math.round(Math.min(1, ctx.used / ctx.size) * 100) : 0;
  const save = (patch: Parameters<typeof updateBot>[1]) => void updateBot(bot, patch, { errorTitle: t('bots.saveFailed') });
  // the Instructions row's own view (keyed by the bot, so another bot on screen starts on the list with its own text)
  if (instructionsFor === bot.id) return <Instructions key={bot.id} bot={bot} onBack={() => setInstructionsFor(null)} />;
  if (backupModels && backupsFor === bot.id) return <BackupModels key={bot.id} bot={bot} onBack={() => setBackupsFor(null)} />;

  return (
    // room under the last row for the support bubble in the window's corner
    <div className="flex h-full flex-col gap-3 overflow-y-auto px-3.5 pt-1 pb-24">
      {/* the bot itself, at the top of its settings: its avatar, name and job, each changed where it stands */}
      <div className="flex shrink-0 flex-col items-center pb-1"><BotHero bot={bot} working={chat?.status === 'running'} /></div>
      {/* a container: the model's row drops its effort and context size where the panel is narrow (ModelPicker).
          shrink-0 on every card: a card clips its content, so in a short window it would shrink instead of the tab scrolling */}
      <SettingsCard className="@container shrink-0">
        <Row label={t('bots.panel.model')}>
          {chat
            // the chat's at once, and the bot's own from then on
            ? <ThreadModelPicker thread={chat} side="bottom" align="end" className={ROW_PICKER} onModel={(modelId) => save({ modelId })} />
            : <BotModel bot={bot} />}
        </Row>
        {COMPUTER_USE ? (
          <Row label={t('bots.panel.computerUse')}>
            <Switch checked={bot.computerUse} onChange={(v) => save({ computerUse: v })} label={t('bots.panel.computerUse')} />
          </Row>
        ) : null}
        {/* macOS hasn't let AppuBot see and control the screen yet: a row like the others, its value the way to allow it */}
        {COMPUTER_USE && bot.computerUse && accessMissing ? (
          <Row label={t('bots.panel.macAccess')}>
            <button
              type="button"
              onClick={() => ui.openSettings('permissions', settingAnchorId(PERMISSIONS_TITLE))}
              aria-label={t('bots.panel.macAccess.aria')}
              className="ab-pill squircle -me-2 inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control-sm px-2 text-ui text-warning outline-none hover:bg-fg/5 focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]"
            >
              <Icon icon={AlertCircle} size={14} className="shrink-0" />
              {t('bots.panel.allow')}
              <Icon icon={ChevronRight} size={13} className="shrink-0 opacity-70" />
            </button>
          </Row>
        ) : null}
        {/* a chief may message every bot at once and leads the groups it is in */}
        <Row label={t('bots.panel.chief')}>
          <Switch checked={!!bot.chief} onChange={(v) => save({ chief: v })} label={t('bots.panel.chief.aria')} />
        </Row>
        <LoginsRow bot={bot} />
        <BotVoiceRow bot={bot} onSave={save} />
        <button
          type="button"
          onClick={() => ui.openApps('connected')}
          className={cn(ROW, 'w-full text-start outline-none hover:bg-fg/[.04] focus-visible:bg-fg/[.04]')}
        >
          <span className={ROW_LABEL}>{t('bots.panel.apps')}</span>
          <span className="flex-1" />
          <Icon icon={ChevronRight} size={15} className="shrink-0 text-muted" />
        </button>
        <button
          type="button"
          onClick={() => setInstructionsFor(bot.id)}
          className={cn(ROW, 'w-full text-start outline-none hover:bg-fg/[.04] focus-visible:bg-fg/[.04]')}
        >
          <span className={ROW_LABEL}>{t('bots.instructions')}</span>
          <span className="min-w-0 flex-1 truncate text-end text-ui text-muted">{bot.instructions?.trim() ? '' : t('bots.instructions.none')}</span>
          <Icon icon={ChevronRight} size={15} className="shrink-0 text-muted" />
        </button>
        {/* a computer from before backup models keeps none */}
        {backupModels ? (
          <button
            type="button"
            onClick={() => setBackupsFor(bot.id)}
            className={cn(ROW, 'w-full text-start outline-none hover:bg-fg/[.04] focus-visible:bg-fg/[.04]')}
          >
            <span className={ROW_LABEL}>{t('bots.panel.backups')}</span>
            <span className="min-w-0 flex-1 truncate text-end text-ui tabular-nums text-muted">{bot.backups?.length ? bot.backups.length : defaultBackups ? t('bots.panel.backups.default', { count: defaultBackups }) : t('bots.panel.backups.none')}</span>
            <Icon icon={ChevronRight} size={15} className="shrink-0 text-muted" />
          </button>
        ) : null}
        {ctx ? (
          <Row label={t('bots.panel.context')}>
            <span className="text-ui tabular-nums text-muted">{t('bots.panel.contextFull', { percent: pct })}</span>
            <span className="-me-1.5 inline-flex"><ContextRing thread={chat} bot={bot} /></span>
          </Row>
        ) : null}
      </SettingsCard>
      {/* what it does without asking, and sudo */}
      <PermissionsCard bot={bot} chat={chat} onSave={save} />
      <EcoCard bot={bot} onSave={save} />
      <ProactiveCard bot={bot} onSave={save} />
    </div>
  );
}
