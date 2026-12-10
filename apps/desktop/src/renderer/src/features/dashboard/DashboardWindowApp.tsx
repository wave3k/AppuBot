// The Dashboard in a window of its own (`?view=dashboard`, main's `electron/dashboardWindow.ts`): the cards of the
// computer the main window had on screen when it opened it (`&computer=cloud&team=…` for an AppuBot or self-hosted
// computer, else this one), kept current like the main window's page.
import { useEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { useGatewayBoot } from '../../lib/boot';
import { errorMessage, initGateway } from '../../lib/gateway';
import { useThemeSync } from '../../lib/theme';
import { switchComputer, useCloudLink } from '../cloud/cloudClient';
import { useDashboard } from './dashboardData';
import { DashboardView } from './DashboardView';

/** the computer this window is for, from its address */
function target(): { team?: string } | null {
  const q = new URLSearchParams(window.location.search);
  if (q.get('computer') !== 'cloud') return null;
  const team = q.get('team');
  return team ? { team } : {};
}

export function DashboardWindowApp() {
  useGatewayBoot();
  useThemeSync();
  const [hold, setHold] = useState(() => !!target());
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    const to = target();
    if (!to) return;
    // this computer's gateway first (the cloud's channel goes through it), then onto the main window's computer; its
    // cards only (the board read from this computer meanwhile, if any, goes)
    void initGateway()
      .then(() => switchComputer('cloud', to.team))
      .then(() => {
        const l = useCloudLink.getState();
        if (l.computer !== 'cloud') { setFailed(l.connecting?.error ?? l.error ?? '—'); return; }
        useDashboard.setState({ board: null, failed: false, outdated: false });
        setHold(false);
      })
      .catch((e: unknown) => setFailed(errorMessage(e)));
  }, []);
  return (
    <MotionConfig reducedMotion="user">
      <div className="app-shell flex h-full bg-[var(--ab-content)]">
        <DashboardView standalone hold={hold} holdError={failed} />
      </div>
    </MotionConfig>
  );
}
