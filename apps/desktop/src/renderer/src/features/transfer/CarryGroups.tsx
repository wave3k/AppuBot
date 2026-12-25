/**
 * Settings › Transfer, beside the bots: what else this Mac hands the AppuBot computer on screen (protocol `carry.ts`).
 *
 *  - `VaultCarryGroup`: this Mac's Vault items, saved there (`vaultCarryPlan.ts`). This Mac opens each picked secret
 *    (`vault.reveal`, its own window only) and the other computer seals it with its own key; a computer whose Vault
 *    can't seal yet gets nothing.
 *  - `GitCarryGroup`: the name and email git signs commits with and the GitHub sign-in (`github.*`); the other
 *    computer makes an SSH key of its own rather than getting this Mac's.
 *  - `MacFilesGroup`: the folders on this Mac that the bots there may read while it is on (`macLink.*` here,
 *    `macFiles.*` there), and, per folder, a switch letting them save changes there (`macLink.setWritable`, off by
 *    default). A person's own AppuBot computer only, never a team's.
 *
 * Each group reads both computers itself: this Mac through `localGateway()`, the other through its own client.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { VAULT_SECRETS, type GitLocal, type GitSetup, type MacFilesStatus, type MacLinkStatus, type MethodResult, type VaultItem, type VaultSecretField } from '@appubot/protocol';
import { AlertTriangle, CircleCheck, Copy, FolderOpen, X } from '../../components/ui/icons';
import { Button, Checkbox, Icon, Spinner, Switch, cn } from '../../components/ui';
import { errorMessage, localGateway, type GatewayLike } from '../../lib/gateway';
import { useMacName } from '../../lib/macName';
import { native } from '../../lib/native';
import { pushToast } from '../../lib/store';
import { cloudClientReady, useCloudLink } from '../cloud/cloudClient';
import { useCloudUpToDate, useThisComputer } from '../cloud/thisComputer';
import { useCloudLacks } from '../cloud/useCloudLacks';
import { unsealedVaultText } from '../vault/unsealedText';
import { saveVaultItems } from '../vault/vaultCarry';
import { TRANSFER_FILES_TITLE, TRANSFER_GIT_TITLE, TRANSFER_VAULT_TITLE } from '../settings/nav';
import { SETTINGS_ROW, SETTINGS_ROW_DESCRIPTION, SETTINGS_ROW_TITLE, SettingRow, SettingsGroup } from '../settings/sections/shared';
import { carryLine, carrySave, defaultCarryPicks, itemsCount, planVaultCarry } from './vaultCarryPlan';
import { t, tn, useT } from '../../lib/i18n';
import { getLocale } from '@appubot/chat-core';

const isOld = (e: unknown): boolean => /unknown[_ ]method/i.test(errorMessage(e));
const needsUpdateHere = (): string => t('transfer.needsRestart');
const needsUpdateThere = (): string => t('transfer.needsUpdate');

function Note({ children, tone = 'muted' }: { children: React.ReactNode; tone?: 'muted' | 'warn' | 'ok' }) {
  return (
    <div className={cn(SETTINGS_ROW, 'flex gap-2 text-copy leading-snug', tone === 'warn' ? 'text-fg' : 'text-muted')}>
      {tone === 'warn' ? <Icon icon={AlertTriangle} size={14} className="mt-0.5 shrink-0 text-attention" /> : null}
      {tone === 'ok' ? <Icon icon={CircleCheck} size={14} className="mt-0.5 shrink-0 text-success" /> : null}
      <span>{children}</span>
    </div>
  );
}

/** the other computer's client (the one on screen), by the team it belongs to */
function useThere(): () => Promise<GatewayLike> {
  const team = useCloudLink((s) => s.team);
  return useCallback(() => cloudClientReady(team ?? undefined), [team]);
}

/* ------------------------------------------------------------------ Vault */

export function VaultCarryGroup() {
  const tr = useT();
  const macName = useMacName();
  const target = useThisComputer();
  const upToDate = useCloudUpToDate();
  const there = useThere();
  const cards = !useCloudLacks().vaultCards;
  const [mac, setMac] = useState<VaultItem[] | null>(null);
  const [dst, setDst] = useState<MethodResult<'vault.list'> | null>(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [brought, setBrought] = useState(0);

  const load = useCallback(async () => {
    setError('');
    try {
      const [m, d] = await Promise.all([localGateway().call('vault.list', {}), there().then((g) => g.call('vault.list', {}))]);
      setMac(m.items);
      setDst(d);
    } catch (e) {
      setError(tr('transfer.vault.readFailed', { error: errorMessage(e) }));
    }
  }, [there]);
  useEffect(() => { void load(); }, [load]);

  const rows = useMemo(() => (mac && dst ? planVaultCarry(mac, dst.items, { cards }) : []), [mac, dst, cards]);
  const ticks = picked ?? defaultCarryPicks(rows);
  const going = rows.filter((r) => !r.blocked && ticks.has(r.item.id));
  const toggle = (id: string) => setPicked(() => { const n = new Set(ticks); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const run = async () => {
    if (!going.length) return;
    setError('');
    setBusy({ done: 0, total: going.length });
    try {
      const src = localGateway();
      const saves = [];
      for (const row of going) {
        const secrets: Partial<Record<VaultSecretField, string>> = {};
        for (const f of VAULT_SECRETS[row.item.kind]) {
          if (row.item.secrets.includes(f)) secrets[f] = (await src.call('vault.reveal', { id: row.item.id, field: f })).value;
        }
        saves.push(carrySave(row, secrets));
      }
      await saveVaultItems(await there(), saves, (done, total) => setBusy({ done, total }));
      setBrought(going.length);
      setPicked(null);
      await load();
    } catch (e) {
      setError(isOld(e) ? needsUpdateHere() : tr('transfer.vault.bringFailed', { error: errorMessage(e) }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsGroup
      title={TRANSFER_VAULT_TITLE}
      description={tr('transfer.vault.desc', { mac: macName, computer: target.name })}
    >
      {error ? <Note tone="warn">{error}</Note> : null}
      {!mac || !dst ? (error ? null : <div className={cn(SETTINGS_ROW, 'flex items-center gap-2 text-copy text-muted')}><Spinner size={13} />{tr('transfer.vault.reading')}</div>) : !dst.encrypted ? (
        <Note tone="warn">{unsealedVaultText(target.cap, upToDate, 'carry')}</Note>
      ) : !rows.length ? (
        <Note>{tr('transfer.vault.empty', { mac: macName })}</Note>
      ) : (
        <>
          <div className="max-h-[300px] overflow-y-auto">
            {rows.map((r) => {
              const locked = !!r.blocked || !!busy;
              return (
                <label key={r.item.id} className={cn(SETTINGS_ROW, 'flex items-center gap-3', locked ? 'cursor-default' : 'cursor-pointer')}>
                  <Checkbox disabled={locked} checked={!r.blocked && ticks.has(r.item.id)} onChange={() => toggle(r.item.id)} aria-label={tr('transfer.vault.bringItem', { name: r.item.name })} />
                  <div className={cn('min-w-0 flex-1', r.blocked && 'opacity-55')}>
                    <div className={cn(SETTINGS_ROW_TITLE, 'truncate')}>{r.item.name}</div>
                    <p className={cn(SETTINGS_ROW_DESCRIPTION, 'truncate')}>{carryLine(r.item)}</p>
                  </div>
                  <span className="shrink-0 text-note text-muted">
                    {r.blocked ? tr(r.blocked) : r.existing ? (ticks.has(r.item.id) ? tr('transfer.vault.replaces', { name: r.existing.name }) : tr('transfer.vault.already')) : ''}
                  </span>
                </label>
              );
            })}
          </div>
          <div className={cn(SETTINGS_ROW, 'flex items-center justify-between gap-3')}>
            <span className="text-ui text-muted">
              {busy ? <span className="flex items-center gap-2"><Spinner size={13} />{tr('transfer.vault.sealing', { done: busy.done, total: busy.total })}</span>
                : brought ? <span className="flex items-center gap-2 text-fg"><Icon icon={CircleCheck} size={14} className="text-success" />{tr('transfer.vault.broughtNow', { items: itemsCount(brought), computer: target.name })}</span>
                : tr('transfer.vault.picked', { items: itemsCount(going.length) })}
            </span>
            <Button size="sm" variant="primary" loading={!!busy} disabled={!going.length} onClick={() => void run()}>{tr('transfer.vault.bring', { items: itemsCount(going.length) })}</Button>
          </div>
        </>
      )}
    </SettingsGroup>
  );
}

/* ------------------------------------------------------------------ git and GitHub */

export function GitCarryGroup() {
  const tr = useT();
  const macName = useMacName();
  const target = useThisComputer();
  const there = useThere();
  const [mac, setMac] = useState<GitLocal | null>(null);
  const [dst, setDst] = useState<GitSetup | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'carry' | 'key' | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const m = await localGateway().call('github.local', {}).catch((e: unknown) => { throw new Error(isOld(e) ? needsUpdateHere() : errorMessage(e)); });
      const d = await there().then((g) => g.call('github.status', {})).catch((e: unknown) => { throw new Error(isOld(e) ? needsUpdateThere() : errorMessage(e)); });
      setMac(m);
      setDst(d);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [there]);
  useEffect(() => { void load(); }, [load]);

  const carry = async () => {
    if (!mac) return;
    setBusy('carry');
    setError('');
    try {
      const token = mac.hasToken ? (await localGateway().call('github.localToken', {})).token : undefined;
      const g = await there();
      setDst(await g.call('github.setup', { ...(mac.name ? { name: mac.name } : {}), ...(mac.email ? { email: mac.email } : {}), ...(token ? { token } : {}) }, { timeoutMs: 60_000 }));
      pushToast({ title: token ? tr('transfer.git.setUpGh') : tr('transfer.git.setUp'), level: 'success' });
    } catch (e) {
      setError(tr('transfer.git.setupFailed', { error: errorMessage(e) }));
    } finally {
      setBusy(null);
    }
  };
  const makeKey = async () => {
    setBusy('key');
    setError('');
    try {
      setDst(await (await there()).call('github.setup', { sshKey: true }, { timeoutMs: 60_000 }));
    } catch (e) {
      setError(tr('transfer.git.keyFailed', { error: errorMessage(e) }));
    } finally {
      setBusy(null);
    }
  };
  const copyKey = async () => {
    if (!dst?.sshKey) return;
    try { await navigator.clipboard.writeText(dst.sshKey); pushToast({ title: tr('transfer.git.copied'), level: 'success' }); } catch { /* the key is on screen to copy by hand */ }
  };

  const who = (g: { name?: string; email?: string } | null) => (g?.name || g?.email ? [g.name, g.email && `<${g.email}>`].filter(Boolean).join(' ') : tr('transfer.git.notSet'));
  const nothing = mac && !mac.name && !mac.email && !mac.hasToken;

  return (
    <SettingsGroup
      title={TRANSFER_GIT_TITLE}
      description={tr('transfer.git.desc', { computer: target.name, mac: macName })}
    >
      {error ? <Note tone="warn">{error}</Note> : null}
      {!mac || !dst ? (error ? null : <div className={cn(SETTINGS_ROW, 'flex items-center gap-2 text-copy text-muted')}><Spinner size={13} />{tr('transfer.git.looking')}</div>) : !dst.git ? (
        <Note tone="warn">{tr('transfer.git.notInstalledOn', { computer: target.name })}</Note>
      ) : (
        <>
          <SettingRow title={tr('transfer.git.identity')} description={tr('transfer.git.onBoth', { mac: macName, here: mac.git ? who(mac) : tr('transfer.git.notInstalled'), computer: target.name, there: who(dst) })} />
          <SettingRow
            title={tr('transfer.git.signIn')}
            description={tr('transfer.git.onBoth', { mac: macName, here: mac.hasToken ? tr('transfer.git.found', { via: mac.via === 'gh' ? tr('transfer.git.viaGh') : tr('transfer.git.viaGit') }) : tr('transfer.git.noneFound'), computer: target.name, there: dst.login ? tr('transfer.git.signedInAs', { login: dst.login }) : tr('transfer.git.notSignedIn') })}
          >
            <Button size="sm" variant="primary" loading={busy === 'carry'} disabled={!!busy || !!nothing} onClick={() => void carry()}>
              {dst.login || dst.name ? tr('transfer.git.bringAgain') : tr('transfer.git.bringOver')}
            </Button>
          </SettingRow>
          <SettingRow
            title={tr('transfer.git.sshTitle')}
            description={dst.sshKey
              ? tr('transfer.git.sshHave')
              : tr('transfer.git.sshNone', { mac: macName, computer: target.name })}
          >
            {dst.sshKey ? <Button size="sm" variant="ghost" icon={Copy} onClick={() => void copyKey()}>{tr('transfer.git.copy')}</Button> : <Button size="sm" variant="ghost" loading={busy === 'key'} disabled={!!busy} onClick={() => void makeKey()}>{tr('transfer.git.makeKey')}</Button>}
          </SettingRow>
          {dst.sshKey ? <div className={cn(SETTINGS_ROW, 'selectable break-all font-mono text-note leading-snug text-muted')}>{dst.sshKey}</div> : null}
        </>
      )}
    </SettingsGroup>
  );
}

/* ------------------------------------------------------------------ files on this Mac */

const tilde = (path: string): string => path.replace(/^\/Users\/[^/]+(?=\/|$)/, '~').replace(/^\/home\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~');

export function MacFilesGroup() {
  const tr = useT();
  const macName = useMacName();
  const target = useThisComputer();
  const there = useThere();
  const team = useCloudLink((s) => s.team);
  const [mac, setMac] = useState<MacLinkStatus | null>(null);
  const [dst, setDst] = useState<MacFilesStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const m = await localGateway().call('macLink.status', {}).catch((e: unknown) => { throw new Error(isOld(e) ? needsUpdateHere() : errorMessage(e)); });
      const d = await there().then((g) => g.call('macFiles.status', {})).catch((e: unknown) => { throw new Error(isOld(e) ? needsUpdateThere() : errorMessage(e)); });
      setMac(m);
      setDst(d);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [there]);
  useEffect(() => { if (!team) void load(); }, [load, team]);

  // one person's files for a whole team's bots is nobody's intent
  if (team) return null;

  const link = mac && dst?.linked ? mac.links.find((l) => l.id === dst.linked!.linkId) : undefined;
  const on = !!link;
  // links this Mac gave that the computer on screen doesn't hold (given before, or to another computer)
  const others = mac?.links.filter((l) => l.id !== link?.id) ?? [];

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setChecked(null);
    try { await fn(); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); void load(); }
  };
  const turnOn = () => act(async () => {
    const src = localGateway();
    const grant = await src.call('macLink.create', { name: target.cap });
    try {
      await (await there()).call('macFiles.link', { linkId: grant.id, token: grant.token, connectId: grant.connectId, connectKey: grant.connectKey, name: macName });
    } catch (e) {
      // the other computer didn't take it: nothing is left holding a token here
      await src.call('macLink.revoke', { id: grant.id }).catch(() => undefined);
      throw new Error(tr('transfer.files.linkFailed', { computer: target.cap, error: errorMessage(e) }));
    }
  });
  const turnOff = () => act(async () => {
    await (await there()).call('macFiles.unlink', {}).catch(() => undefined);
    if (link) await localGateway().call('macLink.revoke', { id: link.id });
  });
  const setFolders = (folders: string[]) => act(async () => { setMac(await localGateway().call('macLink.setFolders', { folders })); });
  const setWritable = (folder: string, v: boolean) => act(async () => { setMac(await localGateway().call('macLink.setWritable', { folder, on: v })); });
  const addFolders = async () => {
    const picked = await native().pickFiles({ directories: true, multiple: true }).catch(() => [] as string[]);
    if (picked.length && mac) await setFolders([...mac.folders, ...picked]);
  };
  const check = async () => {
    setBusy(true);
    setChecked(null);
    try {
      const r = await (await there()).call('macFiles.check', {}, { timeoutMs: 45_000 });
      const saves = r.folders?.filter((f) => f.writable).length ?? 0;
      const folders = tn('transfer.files.n.folders', r.folders?.length ?? 0);
      setChecked(r.ok ? { ok: true, text: saves ? tr('transfer.files.reachedSaves', { computer: target.cap, mac: macName, folders, saves }) : tr('transfer.files.reached', { computer: target.cap, mac: macName, folders }) } : { ok: false, text: r.error ?? tr('transfer.files.cantReach') });
    } catch (e) {
      setChecked({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsGroup
      title={TRANSFER_FILES_TITLE}
      description={tr('transfer.files.desc', { computer: target.name, mac: macName })}
    >
      {error ? <Note tone="warn">{error}</Note> : null}
      {!mac || !dst ? (error ? null : <div className={cn(SETTINGS_ROW, 'flex items-center gap-2 text-copy text-muted')}><Spinner size={13} />{tr('transfer.files.checking')}</div>) : (
        <>
          <SettingRow title={tr('transfer.files.allow', { mac: macName })} description={on ? tr('transfer.files.on', { read: link?.lastUsedAt ? tr('transfer.files.lastRead', { when: new Date(link.lastUsedAt).toLocaleString(getLocale()) }) : tr('transfer.files.nothingRead'), saved: link?.lastSavedAt ? ` ${tr('transfer.files.lastSaved', { name: link.lastSavedName ?? tr('transfer.files.aFile'), when: new Date(link.lastSavedAt).toLocaleString(getLocale()) })}` : '' }) : tr('transfer.files.off')}>
            <Switch checked={on} disabled={busy} onChange={(v) => void (v ? turnOn() : turnOff())} label={tr('transfer.files.allow', { mac: macName })} />
          </SettingRow>
          {mac.folders.length ? mac.folders.map((f) => (
            <div key={f} className={cn(SETTINGS_ROW, 'flex items-center gap-3')}>
              <Icon icon={FolderOpen} size={15} className="shrink-0 text-muted" />
              <span className="selectable min-w-0 flex-1 truncate text-copy text-fg" title={f}>{tilde(f)}</span>
              {mac.writable ? (
                <span className="flex shrink-0 items-center gap-2 text-ui text-muted">
                  {tr('transfer.files.canSave')}
                  <Switch checked={mac.writable.includes(f)} disabled={busy} onChange={(v) => void setWritable(f, v)} label={tr('transfer.files.canSaveIn', { folder: tilde(f) })} />
                </span>
              ) : null}
              <Button size="icon-sm" variant="ghost" icon={X} aria-label={tr('transfer.files.stopLending', { folder: tilde(f) })} disabled={busy} onClick={() => void setFolders(mac.folders.filter((x) => x !== f))} />
            </div>
          )) : <Note>{on ? tr('transfer.files.noneOn') : tr('transfer.files.none')}</Note>}
          <div className={cn(SETTINGS_ROW, 'flex flex-wrap items-center justify-between gap-3')}>
            <span className="text-note leading-snug text-muted">{tr('transfer.files.neverLent')}</span>
            <span className="flex shrink-0 gap-2">
              {on ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void check()}>{tr('transfer.files.checkNow')}</Button> : null}
              <Button size="sm" variant="ghost" icon={FolderOpen} disabled={busy} onClick={() => void addFolders()}>{tr('transfer.files.addFolder')}</Button>
            </span>
          </div>
          {on && mac.blocked ? <Note tone="warn">{mac.blocked}</Note> : null}
          {checked ? <Note tone={checked.ok ? 'ok' : 'warn'}>{checked.text}</Note> : null}
          {others.map((l) => (
            <div key={l.id} className={cn(SETTINGS_ROW, 'flex items-center justify-between gap-3')}>
              <span className="min-w-0 text-ui text-muted">{tr('transfer.files.alsoLent', { name: l.name, date: new Date(l.createdAt).toLocaleDateString(getLocale()) })}</span>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => void act(async () => { await localGateway().call('macLink.revoke', { id: l.id }); })}>{tr('transfer.files.remove')}</Button>
            </div>
          ))}
        </>
      )}
    </SettingsGroup>
  );
}
