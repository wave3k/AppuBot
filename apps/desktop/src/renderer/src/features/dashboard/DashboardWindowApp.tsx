// The Dashboard in a window of its own (`?view=dashboard`, main's `electron/dashboardWindow.ts`): the cards of the
// computer the main window had on screen when it opened it (`&computer=cloud&team=…` for an AppuBot or self-hosted
// computer, else this one), kept current like the main window's page.
import { useEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { useGatewayBoot } from '../../lib/boot';
import { errorMessage, initGateway } from '../../lib/gateway';
import { useThemeSync } from '../../lib/theme';
import { useT } from '../../lib/i18n';
import { EmptyState, Spinner } from '../../components/ui';
import { LayoutDashboard } from '../../components/ui/icons';
import { switchComputer, useCloudLink } from '../cloud/cloudClient';
import { DashboardView } from './DashboardView';
import { PageBoundary } from '../../components/layout/PageBoundary';
import { PageHeader } from '../../components/layout/PageHeader';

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
  const t = useT();
  const [hold, setHold] = useState(() => !!target());
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    const to = target();
    if (!to) return;
    // this computer's gateway first (the cloud's channel goes through it), then onto the main window's computer; the
    // board shows only once it is there, so nothing of this computer's shows meanwhile
    void initGateway()
      .then(() => switchComputer('cloud', to.team))
      .then(() => {
        const l = useCloudLink.getState();
        if (l.computer !== 'cloud') { setFailed(l.connecting?.error ?? l.error ?? '—'); return; }
        setHold(false);
      })
      .catch((e: unknown) => setFailed(errorMessage(e)));
  }, []);
  return (
    <MotionConfig reducedMotion="user">
      <div className="app-shell flex h-full bg-[var(--ab-content)]">
        {failed ? (
          <div className="grid flex-1 place-items-center"><EmptyState icon={LayoutDashboard} title={t('dashboard.unreachable')} body={failed} /></div>
        ) : hold ? (
          <div className="grid flex-1 place-items-center"><Spinner size={16} className="text-muted" /></div>
        ) : (
          <div className="flex min-w-0 flex-1 flex-col">
            <PageHeader icon={LayoutDashboard} title={t('dashboard.title')}>
              <PageBoundary><DashboardView standalone /></PageBoundary>
            </PageHeader>
          </div>
        )}
      </div>
    </MotionConfig>
  );
}
