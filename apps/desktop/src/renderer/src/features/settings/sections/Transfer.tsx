/**
 * Settings › Transfer (shown while an AppuBot computer is on screen, the person's own or a team's): copy bots, their
 * memory, skills and chats, and this Mac's shared skills from this Mac to it. It opens with every bot ticked and
 * opened, all of its parts with it (a bot whose name is already there starts unticked). One way only, Mac → cloud; the Mac keeps
 * everything it has. The Mac packs each bot (`bots.export` with the parts picked), this window carries the bundle over
 * the Move dialog's path (the Mac's gateway, then the cloud's end-to-end channel) and the cloud unpacks it with the
 * `bots.import` every image has. Beside the bots (`features/transfer/CarryGroups.tsx`): this Mac's Vault, git's name,
 * email and GitHub sign-in, and the folders here its bots may read. Agent sign-ins, apps and Telegram never travel.
 * Groups (2026-11-15): this Mac's groups, made there from the bots that come (or are there already) with their lead,
 * model and, where the computer takes it, their chat history; shown only where the computer has groups.
 * Plan and run: `features/transfer/transferPlan.ts`, held by `useTransfer`.
 */
import { bytes } from '@appubot/chat-core';
import type { Bot, ExportableBot, Group } from '@appubot/protocol';
import { AlertTriangle, CircleCheck, LockKeyhole, RotateCw } from '../../../components/ui/icons';
import { BotAvatar, Button, Checkbox, Icon, Select, Spinner, Switch, cn } from '../../../components/ui';
import { useMacName } from '../../../lib/macName';
import { machineParams, t, tn, useT } from '../../../lib/i18n';
import { useCloudLink } from '../../cloud/cloudClient';
import { useThisComputer } from '../../cloud/thisComputer';
import {
  STEP_WORDS, copyName, estimateBytes, findClash, groupPlanText, listNames, summaryText, trimmedText,
  type BotPick, type ConflictChoice, type Include, type ItemState, type PlanItem,
} from '../../transfer/transferPlan';
import { GroupMembers } from '../../transfer/GroupMembers';
import { useTransfer } from '../../transfer/useTransfer';
import { GitCarryGroup, MacFilesGroup, VaultCarryGroup } from '../../transfer/CarryGroups';
import { TRANSFER_BOTS_TITLE, TRANSFER_GROUPS_TITLE, TRANSFER_SECRETS_TITLE, TRANSFER_SKILLS_TITLE } from '../nav';
import { SETTINGS_ROW, SETTINGS_ROW_DESCRIPTION, SETTINGS_ROW_TITLE, SectionLoading, SettingRow, SettingsEmptyState, SettingsGroup } from './shared';

/** "3 skills": `prefs.transfer.n.<what>` */
const plural = (n: number, what: 'skill' | 'file' | 'routine' | 'chat' | 'message' | 'bot' | 'group' | 'thread'): string => tn(`prefs.transfer.n.${what}`, n);
const size = (n: number) => bytes(n) || '0 B';
/** "3 skills, 2 MB" */
const sized = (what: string, n: number): string => t('prefs.transfer.sized', { what, size: size(n) });

/** each part's words: its checkbox label and what it holds */
function partRows(item: ExportableBot): { part: keyof Include; label: string; detail: string; note?: string }[] {
  return [
    { part: 'memory', label: t('prefs.transfer.part.memory'), detail: size(item.memory.bytes) },
    { part: 'skills', label: t('prefs.transfer.part.skills'), detail: item.skills.names.length ? sized(plural(item.skills.names.length, 'skill'), item.skills.bytes) : t('prefs.transfer.noneYet') },
    { part: 'files', label: t('prefs.transfer.part.files'), detail: item.files.count ? sized(plural(item.files.count, 'file'), item.files.bytes) : t('prefs.transfer.none') },
    { part: 'routines', label: t('prefs.transfer.part.routines'), detail: item.routines.count ? plural(item.routines.count, 'routine') : t('prefs.transfer.none'), note: t('prefs.transfer.part.routines.note') },
    { part: 'chats', label: t('prefs.transfer.part.chats'), detail: item.chats.threads ? t('prefs.transfer.chatsDetail', { chats: plural(item.chats.threads, 'chat'), messages: plural(item.chats.messages, 'message'), size: size(item.chats.bytes) }) : t('prefs.transfer.none') },
  ];
}

/** what to do with a bot whose name is already there: `prefs.transfer.conflict.<choice>` */
const CONFLICT_CHOICES: ConflictChoice[] = ['copy', 'replace', 'skip'];

export function TransferSection() {
  const t = useT();
  const macName = useMacName();
  const target = useThisComputer();
  const onCloud = useCloudLink((s) => s.computer === 'cloud');
  const { mac, all, loadError, reload, refs, plan, pickOf, setPick, setAll, allSelected, shared, setShared, groups, groupRefs, groupPickOf, setGroupPick, rooms, limit, states, running, ran, failed, finished, run, startOver } = useTransfer();

  if (!onCloud) return <SettingsEmptyState>{t('prefs.transfer.switch', { mac: macName })}</SettingsEmptyState>;
  if (loadError) {
    return (
      <SettingsEmptyState>
        <div className="flex flex-col items-center gap-3">
          <span>{loadError}</span>
          <Button size="sm" variant="ghost" icon={RotateCw} onClick={reload}>{t('prefs.transfer.tryAgain')}</Button>
        </div>
      </SettingsEmptyState>
    );
  }
  if (!mac || !plan) return <SectionLoading />;


  return (
    <>
      <SettingsGroup
        title={TRANSFER_BOTS_TITLE}
        description={t('prefs.transfer.bots.desc', { mac: macName, target: target.name })}
        action={mac.bots.length && !ran ? <Button size="xs" variant="ghost" onClick={() => setAll(!allSelected)}>{allSelected ? t('prefs.transfer.selectNone') : t('prefs.transfer.selectAll')}</Button> : undefined}
      >
        {mac.bots.length ? mac.bots.map((item) => {
          const key = `bot:${item.bot.id}`;
          // once it has run, the rows show that run (the bots it brought are "there" now: no clash with themselves)
          const ranItem = ran?.find((i) => i.key === key);
          return (
            <BotRow
              key={item.bot.id} item={item} pick={pickOf(item.bot.id)} locked={running || !!ran}
              clash={ran ? (ranItem?.kind === 'skip' ? ranItem.clashName : ranItem?.kind === 'bot' && ranItem.mode !== 'new' ? item.bot.name : undefined) : findClash(item.bot.name, refs)?.name}
              copyAs={copyName(item.bot.name, refs.map((r) => r.name))}
              planned={ran ? ranItem : plan.items.find((i) => i.key === key)} state={ranItem ? states[key] : undefined}
              trimmed={ran ? null : trimmedText(item, pickOf(item.bot.id), limit, { target: target.name, machine: machineParams().machine })}
              onPick={(patch) => setPick(item.bot.id, patch)}
            />
          );
        }) : <div className={cn(SETTINGS_ROW, 'text-copy text-muted')}>{t('prefs.transfer.noBots', { mac: macName })}</div>}
      </SettingsGroup>

      <SettingsGroup title={TRANSFER_SKILLS_TITLE} description={t('prefs.transfer.skills.desc', { mac: macName, target: target.cap })}>
        {mac.sharedSkills.length ? (
          <>
            {mac.sharedSkills.map((k) => {
              const on = shared.names.includes(k.name);
              return (
                <label key={k.name} className={cn(SETTINGS_ROW, 'flex cursor-pointer items-start gap-3', ran && 'cursor-default')}>
                  <Checkbox className="mt-px" checked={on} disabled={!!ran} onChange={() => setShared((s) => ({ ...s, names: on ? s.names.filter((n) => n !== k.name) : [...s.names, k.name] }))} />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className={SETTINGS_ROW_TITLE}>{k.name}</div>
                    {k.description ? <p className={cn(SETTINGS_ROW_DESCRIPTION, 'line-clamp-2')}>{k.description}</p> : null}
                  </div>
                  <span className="shrink-0 text-note text-muted tabular-nums">{sized(plural(k.files, 'file'), k.bytes)}</span>
                </label>
              );
            })}
            {shared.names.length ? (
              <>
                <SettingRow title={t('prefs.transfer.skills.give')} description={t('prefs.transfer.skills.give.desc')}>
                  <Switch checked={shared.toImported} disabled={!!ran} onChange={(v) => setShared((s) => ({ ...s, toImported: v }))} label={t('prefs.transfer.skills.give')} />
                </SettingRow>
                <SettingRow title={t('prefs.transfer.skills.existing', { target: target.name })} description={refs.length ? tn('prefs.transfer.skills.existing.desc', refs.length) : t('prefs.transfer.skills.existing.none')}>
                  <Switch checked={shared.toExisting} disabled={!!ran || !refs.length} onChange={(v) => setShared((s) => ({ ...s, toExisting: v }))} label={t('prefs.transfer.skills.existing.label')} />
                </SettingRow>
              </>
            ) : null}
          </>
        ) : <div className={cn(SETTINGS_ROW, 'text-copy text-muted')}>{t('prefs.transfer.skills.none', { mac: macName })}</div>}
        {ran?.find((i) => i.kind === 'skills') ? <ItemStatus state={states['shared-skills']} doneText={t('prefs.transfer.skills.done')} /> : null}
      </SettingsGroup>

      {groups.length ? (
        <SettingsGroup
          title={TRANSFER_GROUPS_TITLE}
          description={t(rooms ? 'prefs.transfer.groups.descChats' : 'prefs.transfer.groups.desc', { mac: macName, target: target.name })}
        >
          {groups.map((g) => {
            const key = `group:${g.id}`;
            const ranItem = ran?.find((i) => i.key === key);
            return (
              <GroupRow
                key={g.id} group={g} bots={all.map((b) => b.bot)} selected={groupPickOf(g.id).selected} locked={running || !!ran}
                clash={ran ? undefined : findClash(g.name, groupRefs)?.name}
                planned={(ran ? ranItem : plan.items.find((i) => i.key === key)) as Extract<PlanItem, { kind: 'group' }> | undefined}
                held={ran ? undefined : plan.held[g.id]}
                state={ranItem ? states[key] : undefined} target={target.name}
                onPick={(v) => setGroupPick(g.id, v)}
              />
            );
          })}
        </SettingsGroup>
      ) : null}

      <div className="flex flex-col gap-3">
        {!ran && plan.problems.length ? <ul className="flex flex-col gap-1.5">{plan.problems.map((p) => <li key={p} className="flex gap-2 text-copy text-danger"><Icon icon={AlertTriangle} size={14} className="mt-0.5 shrink-0" /><span>{p}</span></li>)}</ul> : null}
        {finished ? (
          <div className="flex items-center gap-2 text-copy text-fg">
            <Icon icon={failed.length ? AlertTriangle : CircleCheck} size={16} className={failed.length ? 'text-attention' : 'text-success'} />
            <span>{summaryText(ran ?? [], states)}.</span>
          </div>
        ) : null}
        <div className="flex items-center justify-end gap-2">
          {finished ? <Button size="sm" variant="ghost" onClick={startOver}>{t('prefs.transfer.more')}</Button> : null}
          {finished && failed.length ? <Button size="sm" variant="primary" icon={RotateCw} onClick={() => void run(ran ?? [])}>{t('prefs.transfer.tryAgain')}</Button> : null}
          {!ran ? (
            <Button size="sm" variant="primary" disabled={!plan.ready} onClick={() => void run(plan.items)}>
              {transferButtonText(plan.items)}
            </Button>
          ) : null}
          {running ? <span className="flex items-center gap-2 text-copy text-muted"><Spinner size={14} />{t('prefs.transfer.copying', { target: target.name })}</span> : null}
        </div>
      </div>

      <VaultCarryGroup />
      <GitCarryGroup />
      <MacFilesGroup />

      <SettingsGroup title={TRANSFER_SECRETS_TITLE} bare>
        <div className="flex gap-2.5 rounded-card border border-[var(--ab-hairline)] px-4 py-3 text-copy leading-snug text-muted">
          <Icon icon={LockKeyhole} size={15} className="mt-0.5 shrink-0" />
          <span>{t('prefs.transfer.secrets', { target: target.name })}</span>
        </div>
      </SettingsGroup>
    </>
  );
}

function transferButtonText(items: PlanItem[]): string {
  const bots = items.filter((i) => i.kind === 'bot').length;
  const groups = items.filter((i) => i.kind === 'group').length;
  if (bots && groups) return t('prefs.transfer.button.both', { bots: plural(bots, 'bot'), groups: plural(groups, 'group') });
  if (bots) return t('prefs.transfer.button', { what: plural(bots, 'bot') });
  if (groups) return t('prefs.transfer.button', { what: plural(groups, 'group') });
  if (items.some((i) => i.kind === 'skills')) return t('prefs.transfer.button.skills');
  return t('prefs.transfer.button.selected');
}

function GroupRow({ group, bots, selected, locked, clash, planned, held, state, target, onPick }: {
  group: Group; bots: Bot[]; selected: boolean; locked: boolean;
  /** the group of the same name on the cloud computer */
  clash?: string;
  planned?: Extract<PlanItem, { kind: 'group' }>;
  /** why it can't come this run */
  held?: string;
  state?: ItemState; target: string;
  onPick: (selected: boolean) => void;
}) {
  const t = useT();
  const members = group.botIds.map((id) => bots.find((b) => b.id === id)).filter((b): b is Bot => !!b);
  const threads = group.chats.length || 1;
  return (
    <div className={cn(SETTINGS_ROW, 'flex flex-col gap-3')}>
      <label className={cn('flex items-center gap-3', locked ? 'cursor-default' : 'cursor-pointer')}>
        <Checkbox checked={selected} disabled={locked} onChange={() => onPick(!selected)} aria-label={t('prefs.transfer.bring', { name: group.name })} />
        <GroupMembers members={members} size={28} />
        <div className="min-w-0 flex-1">
          <div className={cn(SETTINGS_ROW_TITLE, 'truncate')}>{group.name}</div>
          <p className={cn(SETTINGS_ROW_DESCRIPTION, 'truncate')}>{[listNames(members.map((b) => b.name)), plural(threads, 'thread')].filter(Boolean).join(' · ')}</p>
        </div>
      </label>
      {selected ? (
        <div className="ms-7 flex flex-col gap-2 text-copy">
          {held ? <div className="flex gap-2 text-attention"><Icon icon={AlertTriangle} size={14} className="mt-0.5 shrink-0" /><span>{held}</span></div> : null}
          {planned && !state ? <p className="text-muted">{groupPlanText(planned, target)}</p> : null}
          {clash && planned ? <div className="flex items-center gap-2"><Icon icon={AlertTriangle} size={14} className="text-attention" /><span className="text-fg">{t('prefs.transfer.clash', { name: clash })}</span><span className="text-note text-muted">{t('prefs.transfer.comesAs', { name: planned.name })}</span></div> : null}
          {state ? <ItemStatus state={state} doneText={planned ? t('prefs.transfer.doneAs', { name: planned.name }) : t('prefs.transfer.done')} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function BotRow({ item, pick, locked, clash, copyAs, planned, state, trimmed, onPick }: {
  item: ExportableBot; pick: BotPick; locked: boolean;
  /** the bot of the same name on the cloud computer */
  clash?: string; copyAs: string;
  planned?: PlanItem; state?: ItemState;
  /** what was left out for size, and why (`trimmedText`) */
  trimmed?: string | null;
  onPick: (patch: Partial<BotPick>) => void;
}) {
  const t = useT();
  const parts = partRows(item);
  const figure = item.character ? { body: item.character.body, face: item.character.face } : item.bot.shape;
  const summary = [
    item.memory.bytes ? t('prefs.transfer.summary.memory') : '',
    item.skills.names.length ? plural(item.skills.names.length, 'skill') : '',
    item.chats.threads ? plural(item.chats.threads, 'chat') : '',
  ].filter(Boolean).join(' · ');
  return (
    <div className={cn(SETTINGS_ROW, 'flex flex-col gap-3')}>
      <label className={cn('flex items-center gap-3', locked ? 'cursor-default' : 'cursor-pointer')}>
        <Checkbox checked={pick.selected} disabled={locked} onChange={() => onPick({ selected: !pick.selected })} aria-label={t('prefs.transfer.bring', { name: item.bot.name })} />
        <BotAvatar figure={figure} color={item.bot.color} accessory={item.bot.accessory || null} size={28} still />
        <div className="min-w-0 flex-1">
          <div className={cn(SETTINGS_ROW_TITLE, 'truncate')}>{item.bot.name}</div>
          <p className={cn(SETTINGS_ROW_DESCRIPTION, 'truncate')}>{[item.bot.job, summary].filter(Boolean).join(' · ') || t('prefs.transfer.newBot')}</p>
        </div>
        {pick.selected ? <span className="shrink-0 text-note text-muted tabular-nums">{t('prefs.transfer.about', { size: size(estimateBytes(item, pick.include)) })}</span> : null}
      </label>
      {pick.selected ? (
        <div className="ms-7 flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            {parts.map((p) => (
              <label key={p.part} className={cn('flex items-baseline gap-2 text-copy', locked ? 'cursor-default' : 'cursor-pointer')}>
                <Checkbox size={16} className="self-center" checked={pick.include[p.part]} disabled={locked} onChange={() => onPick({ include: { ...pick.include, [p.part]: !pick.include[p.part] } })} />
                <span className="text-fg">{p.label}</span>
                <span className="text-muted">{p.detail}</span>
                {p.note && pick.include[p.part] ? <span className="text-note text-muted">· {p.note}</span> : null}
              </label>
            ))}
          </div>
          {trimmed ? <div className="flex gap-2 text-copy text-attention"><Icon icon={AlertTriangle} size={14} className="mt-0.5 shrink-0" /><span>{trimmed}</span></div> : null}
          {clash ? (
            <div className="flex flex-wrap items-center gap-2 text-copy">
              <Icon icon={AlertTriangle} size={14} className="text-attention" />
              <span className="text-fg">{t('prefs.transfer.clash', { name: clash })}</span>
              <Select fit value={pick.conflict} disabled={locked} onChange={(e) => onPick({ conflict: e.target.value as ConflictChoice })} aria-label={t('prefs.transfer.whatToDo', { name: item.bot.name })}>
                {CONFLICT_CHOICES.map((c) => <option key={c} value={c}>{t(`prefs.transfer.conflict.${c}`)}</option>)}
              </Select>
              <span className="text-note text-muted">
                {pick.conflict === 'copy' ? t('prefs.transfer.as', { name: planned?.kind === 'bot' ? planned.name : copyAs }) : pick.conflict === 'replace' ? t('prefs.transfer.replaceNote') : t('prefs.transfer.skipNote')}
              </span>
            </div>
          ) : null}
          {state ? <ItemStatus state={state} doneText={state.result ? t('prefs.transfer.doneCounts', { skills: plural(state.result.counts.skills, 'skill'), chats: plural(state.result.counts.threads, 'chat'), routines: plural(state.result.counts.routines, 'routine') }) : t('prefs.transfer.done')} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function ItemStatus({ state, doneText }: { state?: ItemState; doneText: string }) {
  const t = useT();
  if (!state || state.status === 'waiting') return state ? <div className="text-note text-muted">{t('prefs.transfer.waiting')}</div> : null;
  return (
    <div className="flex flex-col gap-1 text-copy">
      {state.status === 'running' ? <div className="flex items-center gap-2 text-muted"><Spinner size={13} />{state.step ? STEP_WORDS[state.step] : t('prefs.transfer.starting')}</div> : null}
      {state.status === 'done' ? <div className="flex items-center gap-2 text-fg"><Icon icon={CircleCheck} size={14} className="text-success" />{doneText}</div> : null}
      {state.status === 'skipped' ? <div className="text-muted">{t('prefs.transfer.skipped')}</div> : null}
      {state.status === 'failed' ? <div className="flex gap-2 text-danger"><Icon icon={AlertTriangle} size={14} className="mt-0.5 shrink-0" /><span>{state.error}</span></div> : null}
      {state.notes.length ? <ul className="flex flex-col gap-1 ps-1">{state.notes.map((n) => <li key={n} className="flex gap-2 text-note text-muted"><Icon icon={AlertTriangle} size={12} className="mt-0.5 shrink-0" /><span>{n}</span></li>)}</ul> : null}
    </div>
  );
}
