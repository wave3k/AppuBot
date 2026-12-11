// A Dashboard card drawn in a frame of its own (protocol dashboard.ts `page`): an interactive card (`app`, the bot's own
// HTML, CSS and JavaScript) or a picture, video or sound from a link. The frame loads the card's page from the
// computer's gateway (`/dashboard-pages/:id`, its own viewing key, never the app's token) with `sandbox="allow-scripts"`
// alone: the page runs as an opaque origin, with no way into the window (window.api, its storage, the owner's token),
// no popups, forms or navigation of the window, and, by the page's own policy, no network but the origins the person
// allowed for the card. Its clicks and keys stay in it. A link it holds opens in the browser only when the person just
// clicked in it (user activation reaches the window from the frame), one a second at most. The window keeps it
// honest: an interactive card off screen is unloaded, and one that stops saying it is alive, or runs late again and
// again (it keeps the processor busy), is paused until the person reloads it.
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import type { DashboardCard } from '@appubot/protocol';
import { Globe, RotateCw } from '../../components/ui/icons';
import { Button, Icon, cn } from '../../components/ui';
import { activeComputer, localGateway, localGatewayUrl, pageFrameUrl, rpc } from '../../lib/gateway';
import { useCloudLink } from '../cloud/cloudClient';
import { native } from '../../lib/native';
import { useIsDark } from '../../lib/theme';
import { useT } from '../../lib/i18n';

/** how often a card may open a link (only ever after a click in it) */
const OPEN_GAP_MS = 1000;
/** a card that says nothing for this long while on screen is paused */
const SILENT_MS = 5000;
/** a beat this late counts as late; this many late in a row pauses the card */
const LATE_MS = 750;
const LATE_MAX = 5;
/** a card off screen this long is unloaded */
const AWAY_MS = 1500;

/** each card's reloads: the header's Reload starts its page again */
const useReloads = create<Record<string, number>>()(() => ({}));
export const reloadCard = (id: string): void => useReloads.setState((s) => ({ [id]: (s[id] ?? 0) + 1 }));

/** whether a card is a link to draw in a frame (a picture or a video from the internet) rather than one of the computer's files */
export const isLinkCard = (card: DashboardCard): boolean => (card.kind === 'image' || card.kind === 'media') && /^https:/.test(card.data.url);

/** whether the element is on screen (or near it): on at once, off only after a moment away */
function useOnScreen<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let away: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(([e]) => {
      clearTimeout(away);
      if (e!.isIntersecting) setOn(true);
      else away = setTimeout(() => setOn(false), AWAY_MS);
    }, { rootMargin: '120px' });
    io.observe(el);
    return () => { clearTimeout(away); io.disconnect(); };
  }, []);
  return [ref, on];
}

/**
 * The address the card's frame loads: this computer's own page, or, for another computer's card (a self-hosted
 * server's, whose gateway this window can't frame), its page brought over the channel (`dashboard.page`) and served
 * by this computer's gateway (`dashboard.hostPage`) under the same policy. Null while there is nothing to load.
 */
function useFrameSrc(card: DashboardCard, dark: boolean, blocked: boolean): string | null {
  const team = useCloudLink((l) => l.team);
  const remote = activeComputer() !== 'local';
  const [hosted, setHosted] = useState<string | null>(null);
  const want = !!card.page && !blocked;
  useEffect(() => {
    setHosted(null);
    if (!remote || !want) return;
    let alive = true;
    const computer = (team ?? 'cloud').replace(/[^A-Za-z0-9_:-]/g, '_').slice(0, 120);
    void rpc('dashboard.page', { id: card.id })
      .then((p) => localGateway().call('dashboard.hostPage', { computer, id: card.id, ...p }))
      .then((r) => { if (alive) setHosted(r.path); })
      .catch((e: unknown) => console.warn('[dashboard] card page', e));
    return () => { alive = false; };
  }, [remote, want, team, card.id, card.page]);
  if (!want) return null;
  if (!remote) return pageFrameUrl(card.page!, dark);
  const url = hosted ? localGatewayUrl(hosted) : null;
  return url ? `${url}&theme=${dark ? 'dark' : 'light'}&font=app` : null;
}

export function FramedBody({ card }: { card: DashboardCard }) {
  const t = useT();
  const dark = useIsDark();
  const app = card.kind === 'app';
  // a link the person hasn't allowed has nothing to draw: the card asks first (DashboardView's NetworkAsk)
  const blocked = !app && !card.network?.allowed;
  const src = useFrameSrc(card, dark, blocked);
  const run = useReloads((s) => s[card.id] ?? 0);
  const [host, onScreen] = useOnScreen<HTMLDivElement>();
  const [paused, setPaused] = useState(false);
  useEffect(() => setPaused(false), [run, src]);
  const live = !!src && onScreen && !paused;
  return (
    <div ref={host} className={cn(app ? 'dash-bleed' : 'h-full', 'relative')}>
      {live ? (
        <Frame key={`${run}:${src}`} src={src} title={card.title} tag={`dashboard:${card.id}`} watch={app} onPause={() => setPaused(true)} className={app ? 'rounded-b-[20px]' : 'rounded-[12px]'} />
      ) : paused ? (
        <div className="grid h-full place-items-center">
          <Button size="xs" variant="secondary" onClick={() => reloadCard(card.id)}><Icon icon={RotateCw} size={13} />{t('dashboard.paused')}</Button>
        </div>
      ) : blocked ? (
        <div className="grid h-full place-items-center text-muted"><Icon icon={Globe} size={22} /></div>
      ) : null}
    </div>
  );
}

function Frame({ src, title, tag, watch, onPause, className }: { src: string; title: string; tag: string; watch: boolean; onPause: () => void; className?: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const pause = useRef(onPause);
  pause.current = onPause;
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const born = Date.now();
    let lastBeat = born;
    let late = 0;
    let lastOpen = 0;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return;
      const d = e.data as { appubotPage?: string; beat?: number; open?: string } | null;
      if (!d || d.appubotPage !== tag) return;
      if (typeof d.beat === 'number') {
        lastBeat = Date.now();
        late = d.beat > LATE_MS ? late + 1 : 0;
        if (watch && late >= LATE_MAX) pause.current();
      }
      // a link opens only right after the person clicked in the card: a page can't open one by itself
      const clicked = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? false;
      if (typeof d.open === 'string' && /^https?:\/\//i.test(d.open) && clicked && Date.now() - lastOpen > OPEN_GAP_MS) {
        lastOpen = Date.now();
        void native().openExternal(d.open);
      }
    };
    window.addEventListener('message', onMessage);
    const watchdog = watch ? setInterval(() => {
      const now = Date.now();
      if (document.visibilityState === 'visible' && now - born > SILENT_MS && now - lastBeat > SILENT_MS) pause.current();
    }, 1000) : undefined;
    return () => { window.removeEventListener('message', onMessage); clearInterval(watchdog); };
  }, [tag, watch]);
  return (
    <iframe
      ref={ref}
      src={src}
      title={title}
      sandbox="allow-scripts"
      allow=""
      referrerPolicy="no-referrer"
      className={cn('squircle block h-full w-full border-0 bg-transparent', className)}
    />
  );
}
