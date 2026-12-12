// Settings › API: the bots reached from outside the app (protocol `outside.ts`). A key per bot (made, shown once,
// revoked), the MCP mode's switch and the config an MCP client takes, and whether keys count over Tailscale too.
import { useEffect, useState } from 'react';
import type { ApiStatus, Bot } from '@appubot/protocol';
import { BotAvatar, Button, Dialog, Switch, cn, type ButtonProps, type ButtonVariant } from '../../../components/ui';
import { Check, Copy, ExternalLink, KeyRound } from '../../../components/ui/icons';
import { call, confirm } from '../../../lib/actions';
import { activeComputer, localGateway, rpc } from '../../../lib/gateway';
import { native } from '../../../lib/native';
import { useStore } from '../../../lib/store';
import { useT } from '../../../lib/i18n';
import { API_DOCS_URL, API_KEYS_TITLE, API_MCP_TITLE } from '../nav';
import { SETTINGS_ROW, SETTINGS_ROW_DESCRIPTION, SETTINGS_ROW_TITLE, InfoRow, SectionLoading, SettingRow, SettingsEmptyState, SettingsGroup } from './shared';

/** A button that copies `text`, and says so for a moment. */
function CopyButton({ text, label, size = 'sm', variant = 'outline' }: { text: string; label: string; size?: ButtonProps['size']; variant?: ButtonVariant }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(id);
  }, [copied]);
  return (
    <Button size={size} variant={variant} icon={copied ? Check : Copy} onClick={() => { void navigator.clipboard.writeText(text); setCopied(true); }}>
      {copied ? t('chat.markdown.copied') : label}
    </Button>
  );
}

/**
 * A server of the person's (a VPS) seen from their own computer: its MCP mode for this computer's MCP clients (Claude
 * Code, Claude Desktop, Cursor…), over Tailscale. The server gives its access (`api.mcpAccess`), this computer keeps it
 * in a file of its own (`api.useRemote`) and the config naming it is copied (2026-12-12).
 */
function UseHereButton({ name }: { name: string }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'busy' | 'copied'>('idle');
  useEffect(() => {
    if (state !== 'copied') return;
    const id = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(id);
  }, [state]);
  const go = async () => {
    setState('busy');
    const access = await call('api.mcpAccess', {}, { errorTitle: t('prefs.api.failed') });
    if (!access) { setState('idle'); return; }
    try {
      const { mcpConfig } = await localGateway().call('api.useRemote', { name, ...access });
      await navigator.clipboard.writeText(mcpConfig);
      setState('copied');
    } catch { setState('idle'); }
  };
  return (
    <Button size="sm" variant="outline" icon={state === 'copied' ? Check : Copy} loading={state === 'busy'} onClick={() => void go()}>
      {state === 'copied' ? t('chat.markdown.copied') : t('prefs.api.useHere.copy')}
    </Button>
  );
}

/** One bot: its key's last characters and Revoke, or Create key. */
function BotKeyRow({ bot, hint, onCreate, onRevoke }: { bot: Bot; hint?: string; onCreate: () => void; onRevoke: () => void }) {
  const t = useT();
  return (
    <div className={cn(SETTINGS_ROW, 'flex items-center gap-3')}>
      <BotAvatar bot={bot} size={36} still />
      <div className="min-w-0 flex-1">
        <h3 className={cn(SETTINGS_ROW_TITLE, 'truncate')}>{bot.name}</h3>
        {hint ? <p className={cn('selectable mt-0.5 font-mono text-note', SETTINGS_ROW_DESCRIPTION)}>{hint}</p> : null}
      </div>
      {hint ? (
        <Button size="sm" variant="danger" onClick={onRevoke}>{t('prefs.devices.revoke')}</Button>
      ) : (
        <Button size="sm" variant="outline" icon={KeyRound} onClick={onCreate}>{t('prefs.api.create')}</Button>
      )}
    </div>
  );
}

export function ApiSection() {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const hostName = useStore((s) => s.system?.hostName);
  const [status, setStatus] = useState<ApiStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  /** a key just made: shown once, here */
  const [made, setMade] = useState<{ bot: Bot; key: string } | null>(null);

  useEffect(() => {
    let live = true;
    rpc('api.status', {}).then((s) => { if (live) setStatus(s); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);

  const create = async (bot: Bot) => {
    const grant = await call('api.createKey', { botId: bot.id }, { errorTitle: t('prefs.api.failed') });
    if (!grant) return;
    setStatus(grant.status);
    setMade({ bot, key: grant.key });
  };
  const revoke = (bot: Bot) => confirm({
    title: t('prefs.api.revokeTitle', { name: bot.name }),
    body: t('prefs.api.revokeBody'),
    confirmLabel: t('prefs.devices.revoke'),
    danger: true,
    onConfirm: async () => {
      const s = await call('api.revokeKey', { botId: bot.id }, { errorTitle: t('prefs.api.failed') });
      if (s) setStatus(s);
    },
  });
  const set = async (p: { mcp?: boolean; tailscale?: boolean }) => {
    setBusy(true);
    const s = await call('api.set', p, { errorTitle: t('prefs.api.failed') });
    setBusy(false);
    if (s) setStatus(s);
  };

  if (!status && failed) return <SettingsEmptyState>{t('prefs.api.loadFailed')}</SettingsEmptyState>;
  if (!status) return <SectionLoading />;
  const hints = new Map(status.keys.map((k) => [k.botId, k.hint]));
  const remote = activeComputer() === 'cloud';
  const serverName = hostName || 'server';
  return (
    <div className="space-y-6">
      <SettingsGroup
        title={API_KEYS_TITLE}
        action={<Button size="xs" variant="outline" icon={ExternalLink} onClick={() => void native().openExternal(API_DOCS_URL)}>{t('prefs.api.docs')}</Button>}
      >
        {bots.map((b) => <BotKeyRow key={b.id} bot={b} hint={hints.get(b.id)} onCreate={() => void create(b)} onRevoke={() => revoke(b)} />)}
        <InfoRow label={t('prefs.api.address')} mono>{status.url}</InfoRow>
        {status.tailscaleUrl ? <InfoRow label={t('prefs.api.tailscaleAddress')} mono>{status.tailscaleUrl}</InfoRow> : null}
      </SettingsGroup>
      <SettingsGroup title={API_MCP_TITLE}>
        <SettingRow title={t('prefs.api.mcpServer')}>
          <Switch checked={status.mcp} disabled={busy} onChange={(v) => void set({ mcp: v })} label={t('prefs.api.mcpServer')} />
        </SettingRow>
        {status.mcp && status.mcpConfig && !remote ? (
          <SettingRow title={t('prefs.api.config')}>
            <CopyButton text={status.mcpConfig} label={t('chat.markdown.copy')} />
          </SettingRow>
        ) : null}
        {/* on a server of the person's: its bots in this computer's MCP clients, over Tailscale */}
        {status.mcp && remote ? (
          <SettingRow title={t('prefs.api.useHere')} description={status.tailscaleUrl ? t('prefs.api.useHere.body') : t('prefs.api.useHere.needsTailscale')}>
            {status.tailscaleUrl ? <UseHereButton name={serverName} /> : null}
          </SettingRow>
        ) : null}
      </SettingsGroup>
      <SettingsGroup title={t('prefs.api.access')}>
        <SettingRow title={t('prefs.api.tailscale')}>
          <Switch checked={status.tailscale} disabled={busy} onChange={(v) => void set({ tailscale: v })} label={t('prefs.api.tailscale')} />
        </SettingRow>
      </SettingsGroup>
      <Dialog
        open={!!made}
        onClose={() => setMade(null)}
        size="md"
        title={made ? <span className="flex items-center gap-3"><BotAvatar bot={made.bot} size={32} still />{t('prefs.api.keyTitle', { name: made.bot.name })}</span> : undefined}
        description={t('prefs.api.shownOnce')}
        footer={made ? <><CopyButton text={made.key} label={t('chat.markdown.copy')} size="md" variant="secondary" /><Button variant="primary" onClick={() => setMade(null)}>{t('prefs.common.done')}</Button></> : null}
      >
        {/* the dialog opens with the key in focus, not its close button: no ring on anything */}
        {made ? <code data-autofocus tabIndex={-1} className="selectable ab-pill block rounded-control bg-surface-2 px-3 py-2 font-mono text-ui break-all text-fg outline-none">{made.key}</code> : null}
      </Dialog>
    </div>
  );
}
