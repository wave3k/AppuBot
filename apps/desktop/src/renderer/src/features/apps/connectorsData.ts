import { useEffect } from 'react';
import { create } from 'zustand';
import type { Connector, ConnectorBots, ConnectorSave } from '@appubot/protocol';
import { call, toastCallError } from '../../lib/actions';
import { t } from '../../lib/i18n';
import { GatewayError, activeComputer, cloudGateway, gateway, localGateway, localGatewayUrl, onActiveComputer, rpc, type ComputerId } from '../../lib/gateway';
import { native } from '../../lib/native';

/*
 * Custom connectors (Settings › Apps): read when the page first shows them, kept current by `connectors.updated` while
 * it is open, and changed through `connectors.*`, which the computer's own window alone may call. They are the
 * on-screen computer's: its bots use them and its file keeps them. A computer whose AppuBot predates them, or that
 * keeps them from this window (a team member's), says so in place of the list.
 */

/** why the computer on screen shows no connectors: `older` predates them, `notAllowed` keeps them from this window */
export type ConnectorsUnavailable = 'older' | 'notAllowed';

interface ConnectorsState { list: Connector[]; encrypted: boolean; loaded: boolean; unavailable: ConnectorsUnavailable | null; on: ComputerId }

const empty = (on: ComputerId): ConnectorsState => ({ list: [], encrypted: true, loaded: false, unavailable: null, on });
export const useConnectorStore = create<ConnectorsState>(() => empty('local'));

function unavailableFrom(e: unknown): ConnectorsUnavailable | null {
  if (!(e instanceof GatewayError)) return null;
  if (e.code === 'unknown_method') return 'older';
  if (e.code === 'forbidden') return 'notAllowed';
  return null;
}

export async function reloadConnectors(): Promise<void> {
  const on = activeComputer();
  if (useConnectorStore.getState().on !== on) useConnectorStore.setState(empty(on));
  try {
    const r = await rpc('connectors.list', {});
    if (activeComputer() === on) useConnectorStore.setState({ list: r.connectors, encrypted: r.encrypted, loaded: true, unavailable: null, on });
  } catch (e) {
    const unavailable = unavailableFrom(e);
    if (!unavailable) return toastCallError(e, t('apps.connector.error.read'), on);
    if (activeComputer() === on) useConnectorStore.setState({ ...empty(on), loaded: true, unavailable });
  }
}

const put = (c: Connector | undefined): Connector | undefined => {
  if (c) useConnectorStore.setState((s) => ({ list: s.list.some((x) => x.id === c.id) ? s.list.map((x) => (x.id === c.id ? c : x)) : [...s.list, c] }));
  return c;
};

/** The connectors, read once and kept current while a screen shows them. */
export function useConnectors(): ConnectorsState {
  const state = useConnectorStore();
  useEffect(() => {
    let off = (): void => undefined;
    const watch = () => {
      off();
      const on = activeComputer();
      if (useConnectorStore.getState().on !== on) useConnectorStore.setState(empty(on));
      let g: ReturnType<typeof gateway>;
      try { g = gateway(); } catch { off = () => undefined; return; }
      // read now, or once the computer answers (Settings may open before it does)
      if (g.state === 'connected') void reloadConnectors();
      const offState = g.onState((s) => { if (s === 'connected') void reloadConnectors(); });
      const offAny = g.onAny((event, payload) => {
        if (event === 'connectors.updated') useConnectorStore.setState({ list: (payload as { connectors: Connector[] }).connectors, loaded: true, unavailable: null });
      });
      off = () => { offState(); offAny(); };
    };
    watch();
    const offComputer = onActiveComputer(watch);
    return () => { offComputer(); off(); };
  }, []);
  return state;
}

export function useConnector(id: string | undefined): Connector | undefined {
  return useConnectorStore((s) => s.list.find((c) => c.id === id));
}

export const saveConnector = async (p: ConnectorSave, name = p.name): Promise<Connector | undefined> =>
  put(await call('connectors.save', p, { errorTitle: t('apps.connector.error.save', { name }), timeoutMs: 90_000 }));
export const checkConnector = async (id: string): Promise<Connector | undefined> =>
  put(await call('connectors.check', { id }, { errorTitle: t('apps.connector.error.reach'), timeoutMs: 90_000 }));
export const setConnectorTool = async (id: string, tool: string, on: boolean): Promise<Connector | undefined> =>
  put(await call('connectors.setTool', { id, tool, on }, { errorTitle: t('apps.connector.error.tool') }));
export const setConnectorBots = async (id: string, bots: ConnectorBots): Promise<Connector | undefined> =>
  put(await call('connectors.setBots', { id, bots }, { errorTitle: t('apps.connector.error.bots') }));
/**
 * A connector's sign-in. On a server of the person's (a VPS, an AppuBot Cloud computer: no browser there) the page opens
 * here, on this computer, and comes back to this computer's AppuBot, which says so (`connectors.returned`): the answer is
 * handed on to the server (`connectors.finish`) to finish there (2026-12-12).
 */
export async function signInConnector(id: string): Promise<{ redirectUrl: string } | undefined> {
  const home = activeComputer() === 'cloud' ? localGatewayUrl('/') : null;
  const returnTo = home ? new URL(home).origin : undefined;
  const r = await call('connectors.signIn', { id, ...(returnTo ? { returnTo } : {}) }, { errorTitle: t('apps.connector.error.signIn'), timeoutMs: 30_000 });
  if (r && returnTo) {
    relayReturn();
    void Promise.resolve(native().openExternal(r.redirectUrl)).catch(() => undefined);
  }
  return r;
}

/** the browser's return from a server's sign-in, handed on to that server once (for as long as a sign-in may take) */
let relayOff: (() => void) | null = null;
function relayReturn(): void {
  relayOff?.();
  const offAny = localGateway().onAny((event, payload) => {
    if (event !== 'connectors.returned') return;
    const server = cloudGateway();
    stop();
    if (!server) return;
    void server.call('connectors.finish', payload as { state: string; code?: string; error?: string }).catch((e) => toastCallError(e, t('apps.connector.error.signIn'), 'cloud'));
  });
  const timer = setTimeout(() => stop(), 15 * 60_000);
  const stop = () => { offAny(); clearTimeout(timer); relayOff = null; };
  relayOff = stop;
}
export const signOutConnector = async (id: string): Promise<Connector | undefined> => put(await call('connectors.signOut', { id }, { errorTitle: t('apps.connector.error.signOut') }));
export async function removeConnector(id: string, name: string): Promise<boolean> {
  const r = await call('connectors.remove', { id }, { errorTitle: t('apps.connector.error.remove', { name }) });
  if (r) useConnectorStore.setState((s) => ({ list: s.list.filter((c) => c.id !== id) }));
  return !!r;
}
