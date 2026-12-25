import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { PRIVACY_URL, TERMS_URL } from '../../lib/links';
import { useT } from '../../lib/i18n';
import { native } from '../../lib/native';
import { Trans } from '../../lib/Trans';
import { Playground, heapHeight } from './Playground';
import { useReducedMotion } from './mocks';
import { Cta, Headline, rise } from './ui';

/** the room the still crew takes at the bottom (Reduce motion) */
const STILL_CREW_HEIGHT = 230;

function useWindowSize(): { w: number; h: number } {
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const f = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  return size;
}

function LinkText({ title, url }: { title: string; url: string }) {
  return (
    <button type="button" onClick={() => void native().openExternal(url)} className="no-drag rounded-[6px] px-1 text-note text-muted underline underline-offset-2 hover:text-fg-2">
      {title}
    </button>
  );
}

/**
 * The first screen: what AppuBot does and, right under it, what is free and what is paid ("Free on this Mac · Cloud
 * computer from $19/mo", the price from the catalog: offer.ts). The bots heap at the bottom of the window, to pick up
 * and throw (Playground.tsx). Continue goes on to the three slides and the demo bot, before anything is asked;
 * someone who has an account signs in from the small link instead (the browser's sign-in, then their cloud computer).
 */
export function Welcome({ offer, onNext, onSignIn, signingIn }: {
  /** "Free on this Mac · Cloud computer from $19/mo" */
  offer: string;
  onNext: () => void;
  onSignIn: () => void;
  signingIn?: boolean;
}) {
  const t = useT();
  const reduced = useReducedMotion();
  const { w, h } = useWindowSize();
  const [free, paid] = offer.split(' · ');
  const below = reduced ? STILL_CREW_HEIGHT : heapHeight(w, h);
  // "Go on, pick one up", until one is
  const [grabbed, setGrabbed] = useState(false);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="drag absolute inset-x-0 top-0 h-12" />
      <div className="pointer-events-none relative z-[1] flex flex-col items-center justify-center px-10 text-center *:pointer-events-auto" style={{ height: Math.max(380, h - below) }}>
        <motion.div {...rise(0.05, 14)}>
          <Headline className="max-w-[760px] text-[54px] leading-[1.06] [@media(max-height:760px)]:text-[44px]">{t('onboarding.welcome.headline')}</Headline>
        </motion.div>
        <motion.div {...rise(0.15, 8)} className="mt-4 flex flex-col items-center gap-1" aria-label={offer}>
          <span className="text-[19px] leading-[26px] font-semibold text-fg">{free}</span>
          {paid ? <span className="text-[17px] leading-[24px] text-fg-2">{paid}</span> : null}
        </motion.div>
        <motion.div {...rise(0.25, 8)} className="mt-7 flex flex-col items-center gap-2 [@media(max-height:760px)]:mt-5">
          <Cta title={t('onboarding.continue')} onClick={onNext} />
          <button
            type="button" onClick={onSignIn} disabled={signingIn}
            className="no-drag squircle flex h-9 items-center rounded-[10px] px-3 text-[15px] text-fg-2 hover:bg-surface-2 disabled:opacity-60"
          >
            <Trans k="onboarding.welcome.haveAccount" params={{ action: <span className="font-semibold text-fg">{signingIn ? t('onboarding.signingIn') : t('onboarding.signIn')}</span> }} />
          </button>
          <div className="flex gap-3">
            <LinkText title={t('onboarding.terms')} url={TERMS_URL} />
            <LinkText title={t('onboarding.privacy')} url={PRIVACY_URL} />
          </div>
        </motion.div>
        {reduced ? null : (
          <motion.p initial={{ opacity: 0 }} animate={{ opacity: grabbed ? 0 : 1 }} transition={{ duration: grabbed ? 0.26 : 0.6, delay: grabbed ? 0 : 1.6 }} className="mt-3 text-note text-muted">
            {t('onboarding.welcome.pickUp')}
          </motion.p>
        )}
      </div>
      <Playground onGrab={() => setGrabbed(true)} />
    </div>
  );
}
