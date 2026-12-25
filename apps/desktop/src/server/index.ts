/**
 * AppuBot's headless server: the same core as the desktop app (gateway, bots, agents, routines, channels), run by
 * plain Node with no window, for a VPS or a spare PC. Your desktop app pairs with it (Add a computer, with the link
 * this prints) and switches to it like to any other computer; phones pair with it as with a desktop.
 *
 *   npx tsx apps/desktop/src/server/index.ts          run the server
 *   npx tsx apps/desktop/src/server/index.ts pair     print a new pairing link from the running server
 *
 * Environment:
 *   APPUBOT_DATA_DIR      where its data lives (default ~/.appubot-server)
 *   APPUBOT_BOTS_ROOT     the bots' workspaces (default ~/AppuBot)
 *   APPUBOT_PORT          the gateway's port (default 7890)
 *   APPUBOT_PUBLIC_HOSTS  comma-separated public IPs or DNS names it is reached at from the internet. Set, the gateway
 *                         admits peers from anywhere, and they get nothing in the clear but /api/health and the
 *                         end-to-end channel (/secure): pairing and everything after go through it, sealed with this
 *                         server's key, which the pairing link carries. Unset: Tailscale and the local network only.
 *   APPUBOT_NAME          the name the apps show for it (default the host name)
 *   APPUBOT_DEBUG=1       debug lines in the log
 *   APPUBOT_AUTO_UPDATE=0 don't update itself (by default, run from a git checkout, it follows its branch: autoUpdate.ts)
 *   APPUBOT_UPDATE_EVERY_MIN  how often it looks for updates (default 30)
 *   APPUBOT_COMPUTER_USE=0    no computer use; else it works on $DISPLAY, or a virtual screen it starts (virtualScreen.ts)
 *   APPUBOT_DISPLAY, APPUBOT_SCREEN  the virtual screen's number (:99) and size (1440x900)
 *
 * The first device paired from a link printed here is its `owner`: with no window of its own, the server takes its
 * agents' keys, Vault secrets and settings from that device. Keep the link to yourself, it is good for 10 minutes and
 * for one device.
 */
// only Node's own modules and the update guard here: the server's code is loaded after the guard has run, so a version
// that can't load is still undone (updateGuard.ts)
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { HEALTHY_AFTER_MS, UPDATE_EXIT_CODE, bootGuard, forgiveStart, markHealthy } from './updateGuard';

// this file's folder (`src/server`), from the script Node was given: the same under tsx and as a bundle
const here = dirname(realpathSync(process.argv[1] ?? '.'));
const dataDir = resolve(process.env.APPUBOT_DATA_DIR ?? join(homedir(), '.appubot-server'));

function guard(): void {
  if (bootGuard({ repoRoot: resolve(here, '../../../..'), dataDir, log: (line) => console.log(line) }) === 'restart') process.exit(UPDATE_EXIT_CODE);
  let proven = false;
  setTimeout(() => { proven = true; markHealthy(dataDir); }, HEALTHY_AFTER_MS).unref();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
      if (!proven) forgiveStart(dataDir);
      // still loading: nothing else would stop the process
      if (!process.listenerCount(sig)) process.exit(0);
    });
  }
}

// `pair` only talks to the running server
if (process.argv[2] !== 'pair') guard();
void import('./main').catch((e) => { console.error('AppuBot server failed to start:', e); process.exit(1); });
