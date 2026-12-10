// A page that throws while drawing (data it didn't expect, from an older computer say) shows a line and Try again in its
// own place, instead of taking the whole window down with it (2026-12-10: the Dashboard on an older VPS left a black app).
import { Component, type ReactNode } from 'react';
import { AlertTriangle } from '../ui/icons';
import { Button, EmptyState } from '../ui';
import { useT } from '../../lib/i18n';

function Crashed({ retry }: { retry: () => void }) {
  const t = useT();
  return (
    <div className="flex min-w-0 flex-1 items-center justify-center">
      <EmptyState icon={AlertTriangle} title={t('app.pageCrashed')} action={<Button size="sm" variant="ghost" onClick={retry}>{t('app.pageRetry')}</Button>} />
    </div>
  );
}

export class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error('[page]', error); }
  render() { return this.state.failed ? <Crashed retry={() => this.setState({ failed: false })} /> : this.props.children; }
}
