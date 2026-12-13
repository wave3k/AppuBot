/**
 * A bot's permissions in its panel (2026-12-13): what it does without asking, as choices you read at a glance (each
 * level with what it lets through), and whether it may use sudo (`Bot.sudo`, services/sudo.ts in core). With its chat
 * open, a level applies to that chat at once and stays the bot's own.
 */
import { useEffect, useState } from 'react';
import type { Bot, SudoAccess, Thread } from '@appubot/protocol';
import { modeText, permissionModeKind, shownMode } from '@appubot/chat-core';
import { Check, KeyRound } from '../../components/ui/icons';
import { Button, Icon, Select, SettingsCard, cn } from '../../components/ui';
import { updateBot } from '../../lib/actions';
import { setThreadMode, useThreadChoices } from '../../lib/choices';
import { errorMessage, rpc } from '../../lib/gateway';
import { useT } from '../../lib/i18n';
import { LEVEL_ICON } from '../providers/PermissionPicker';
import { useChoices } from '../providers/useChoices';

const SUDO: SudoAccess[] = ['off', 'ask', 'trust'];

export function PermissionsCard({ bot, chat, onSave }: { bot: Bot; chat: Thread | undefined; onSave: (patch: Parameters<typeof updateBot>[1]) => void }) {
  const t = useT();
  const thread = useThreadChoices(chat);
  const own = thread && thread.modes.length > 1 ? thread : undefined;
  const read = useChoices(bot.providerId, !own);
  const modes = (own?.modes ?? read.modes).map(modeText);
  const value = shownMode(modes, own ? own.modeId ?? '' : bot.modeId ?? '');
  const pick = (id: string) => {
    if (own) void setThreadMode(own, id);
    onSave({ modeId: id });
  };

  return (
    <SettingsCard className="shrink-0">
      <div className="flex items-start gap-3 px-3.5 pt-3 pb-1">
        <span className="min-w-0 flex-1">
          <span className="block text-copy text-fg">{t('bots.panel.permissions')}</span>
          <span className="block text-note text-muted">{t('bots.panel.perm.body', { name: bot.name })}</span>
        </span>
      </div>
      {modes.length ? (
        <div role="radiogroup" aria-label={t('bots.panel.permissions')} className="flex flex-col gap-0.5 px-2 pb-2">
          {modes.map((m) => {
            const on = m.id === value;
            const kind = permissionModeKind(m.id);
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => pick(m.id)}
                className={cn(
                  'squircle flex w-full items-start gap-2.5 rounded-row px-2.5 py-2 text-start outline-none focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]',
                  on ? 'bg-[color-mix(in_srgb,var(--ab-fg)_7%,transparent)]' : 'hover:bg-[color-mix(in_srgb,var(--ab-fg)_4%,transparent)]',
                )}
              >
                <Icon icon={LEVEL_ICON[kind ?? 'auto']} size={16} className={cn('mt-0.5 shrink-0', on ? 'text-fg' : 'text-muted')} />
                <span className="min-w-0 flex-1">
                  <span className={cn('block text-copy', on ? 'font-medium text-fg' : 'text-fg-2')}>{m.name}</span>
                  {m.description ? <span className="block text-note text-muted">{m.description}</span> : null}
                </span>
                {on ? <Icon icon={Check} size={15} className="mt-0.5 shrink-0 text-fg" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
      <SudoRows bot={bot} onSave={onSave} />
    </SettingsCard>
  );
}

/** sudo: off, asked before each command, or as its level says; and the computer's password it needs */
function SudoRows({ bot, onSave }: { bot: Bot; onSave: (patch: Parameters<typeof updateBot>[1]) => void }) {
  const t = useT();
  const [status, setStatus] = useState<{ supported: boolean; saved: boolean; user: string } | null>(null);
  const [typing, setTyping] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    rpc('sudo.status').then((s) => { if (live) setStatus(s); }, () => undefined);
    return () => { live = false; };
  }, []);
  if (!status?.supported) return null;
  const access = bot.sudo ?? 'off';
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await rpc('sudo.setPassword', { password });
      setStatus({ ...status, saved: r.saved });
      setTyping(false);
      setPassword('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const forget = async () => {
    const r = await rpc('sudo.setPassword', { password: null }).catch(() => undefined);
    if (r) setStatus({ ...status, saved: r.saved });
  };
  return (
    <div className="border-t border-[var(--ab-hairline)]">
      <div className="flex min-h-11 items-center gap-3 px-3.5 py-1.5">
        <span className="min-w-0 flex-1">
          <span className="block text-copy text-fg">{t('bots.panel.sudo')}</span>
          <span className="block text-note text-muted">{t(`bots.panel.sudo.${access}.body`)}</span>
        </span>
        <Select fit value={access} onChange={(e) => onSave({ sudo: e.target.value as SudoAccess })} aria-label={t('bots.panel.sudo')}>
          {SUDO.map((s) => <option key={s} value={s}>{t(`bots.panel.sudo.${s}`)}</option>)}
        </Select>
      </div>
      {access !== 'off' ? (
        typing ? (
          <form className="flex flex-col gap-2 px-3.5 pb-3" onSubmit={(e) => { e.preventDefault(); if (password) void save(); }}>
            <span className="text-note text-muted">{t('bots.panel.sudo.passwordFor', { user: status.user })}</span>
            <div className="flex items-center gap-2">
              <input
                type="password"
                autoFocus
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-label={t('bots.panel.sudo.passwordFor', { user: status.user })}
                className="ab-pill squircle h-8 min-w-0 flex-1 rounded-control bg-surface-2 px-3 text-ui text-fg outline-none focus:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_22%,transparent)]"
              />
              <Button size="sm" variant="primary" type="submit" disabled={!password || busy}>{t('bots.panel.sudo.save')}</Button>
              <Button size="sm" variant="ghost" onClick={() => { setTyping(false); setPassword(''); setError(''); }}>{t('common.cancel')}</Button>
            </div>
            {error ? <span className="text-note text-danger">{error}</span> : null}
          </form>
        ) : status.saved ? (
          <div className="flex items-center gap-2 px-3.5 pb-3 text-note text-muted">
            <Icon icon={KeyRound} size={13} className="shrink-0" />
            <span className="min-w-0 flex-1">{t('bots.panel.sudo.saved', { user: status.user })}</span>
            <button type="button" onClick={() => setTyping(true)} className="rounded px-1 hover:text-fg">{t('bots.panel.sudo.change')}</button>
            <button type="button" onClick={() => void forget()} className="rounded px-1 hover:text-fg">{t('bots.panel.sudo.forget')}</button>
          </div>
        ) : (
          <div className="flex items-center gap-2 px-3.5 pb-3 text-note text-warning">
            <Icon icon={KeyRound} size={13} className="shrink-0" />
            <span className="min-w-0 flex-1">{t('bots.panel.sudo.needsPassword')}</span>
            <Button size="sm" variant="outline" onClick={() => setTyping(true)}>{t('bots.panel.sudo.addPassword')}</Button>
          </div>
        )
      ) : null}
    </div>
  );
}
