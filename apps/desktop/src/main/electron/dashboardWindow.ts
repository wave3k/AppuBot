/**
 * The Dashboard in a window of its own (2026-12-06, "or open the Dashboard in its own window"): the renderer's page at
 * `?view=dashboard`, this computer's cards, over the rest or beside the main window. One at a time: asking again
 * brings it to the front.
 */
import { join } from 'node:path';
import { BrowserWindow, shell } from 'electron';
import { frameMayNavigate } from './frameGuard';
import { appIconPath, browserMayOpen, themeBackground } from './window';

let win: BrowserWindow | null = null;
/** the computer the open window shows (the main window's, when it asked) */
let shown = '';

/** The computer the main window has on screen: this one, or an AppuBot / self-hosted computer (`team`). */
export interface DashboardTarget { computer?: 'local' | 'cloud'; team?: string }

function query(target: DashboardTarget | undefined): Record<string, string> {
  const q: Record<string, string> = { view: 'dashboard' };
  // a team id or `self:<id>` from the app's own page: kept short and plain, never a path or a URL
  if (target?.computer === 'cloud') {
    q.computer = 'cloud';
    if (typeof target.team === 'string' && /^[\w:.-]{1,120}$/.test(target.team)) q.team = target.team;
  }
  return q;
}

function load(w: BrowserWindow, q: Record<string, string>): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) void w.loadURL(`${devUrl}?${new URLSearchParams(q).toString()}`);
  else void w.loadFile(join(__dirname, '../renderer/index.html'), { query: q });
}

export function openDashboardWindow(target?: DashboardTarget): void {
  const q = query(target);
  const key = JSON.stringify(q);
  if (win && !win.isDestroyed()) {
    // the main window moved to another computer since: the window follows it
    if (key !== shown) { shown = key; load(win, q); }
    if (win.isMinimized()) win.restore();
    win.show(); win.focus(); return;
  }
  shown = key;
  win = new BrowserWindow({
    width: 1100, height: 760, minWidth: 520, minHeight: 360, show: false, title: 'AppuBot · Dashboard',
    backgroundColor: themeBackground(),
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon: appIconPath() } : {}),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => { win = null; });
  // the same lockdown as the main window: this window carries the full preload bridge, so nothing but its own
  // page may ever load in it (a navigated remote page would inherit the bridge), and no link with AppuBot's key
  // in it opens in the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/.test(url) && browserMayOpen(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) {
      e.preventDefault();
      if (/^https?:/.test(url) && browserMayOpen(url)) void shell.openExternal(url);
    }
  });
  // a card's page in a frame can't send itself anywhere else (frameGuard.ts)
  win.webContents.on('will-frame-navigate', (e) => {
    if (!e.isMainFrame && !frameMayNavigate(e.frame?.url, e.url)) e.preventDefault();
  });
  win.webContents.on('will-redirect', (e, url) => { if (url !== win?.webContents.getURL()) e.preventDefault(); });
  load(win, q);
}
