import React, { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
// the app's face, upright and italic (Geist, OFL: latin, latin-ext, cyrillic, vietnamese; other scripts fall back to the system's)
import '@fontsource-variable/geist';
import '@fontsource-variable/geist/wght-italic.css';
import '@fontsource-variable/jetbrains-mono';
import App from './App';
import './index.css';
import { markOnce } from './lib/perfMarks';
import { applyLanguage, i18nReady } from './lib/i18n';
import { watchWithin } from './lib/withinMarks';

markOnce('appubot:bundle-evaluated');
// rows and bars that show while a menu inside is open or a control inside has keyboard focus (lib/withinMarks.ts)
watchWithin();

// the menu bar's call window only: the main window never loads the call bar
const VoiceBarApp = lazy(() => import('./features/voice/bar/VoiceBarApp').then((m) => ({ default: m.VoiceBarApp })));

// the windows over other apps (features/floating): push to talk, the bots at the top of the screen, the dock
const TalkApp = lazy(() => import('./features/floating/TalkApp').then((m) => ({ default: m.TalkApp })));
const GlanceApp = lazy(() => import('./features/floating/GlanceApp').then((m) => ({ default: m.GlanceApp })));
const DashboardWindowApp = lazy(() => import('./features/dashboard/DashboardWindowApp').then((m) => ({ default: m.DashboardWindowApp })));
const DockApp = lazy(() => import('./features/floating/DockApp').then((m) => ({ default: m.DockApp })));

// the menu bar's voice call opens this page in a window of its own: `?view=voicebar&bot=<id>`; the windows over
// other apps: `?view=talk`, `?view=glance`, `?view=dock`
const view = new URLSearchParams(window.location.search);
const bar = view.get('view') === 'voicebar' ? view.get('bot') : null;
const SIDE_VIEWS = { talk: TalkApp, glance: GlanceApp, dock: DockApp, dashboard: DashboardWindowApp } as const;
const Side = SIDE_VIEWS[view.get('view') as keyof typeof SIDE_VIEWS] ?? null;

const render = () => createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {bar ? <Suspense fallback={null}><VoiceBarApp botId={bar} /></Suspense> : Side ? <Suspense fallback={null}><Side /></Suspense> : <App />}
  </React.StrictMode>,
);
// a language other than English: its strings (a chunk of their own) first, so the window never starts in English
const start = () => { applyLanguage(); render(); };
const ready = i18nReady();
if (ready) void ready.then(start); else start();
