/**
 * How much a bot may do on its own (its approval level), the few things no level lets it do, and the presses that
 * wait for the person's "Confirm purchase".
 *
 * Levels, from the most careful: Ask (asks before it changes anything or runs anything), Edits (file edits go
 * through, commands and sends are asked), Auto (the agent's own judgement, asking when unsure) and Full (nothing is
 * asked). Bots, threads and Settings' default store a level as Claude Code's mode id (`LEVEL_MODE_ID`); Codex has
 * modes of its own for each, and every other agent is on AppuBot's own approvals, which apply the level themselves.
 */

export type ApprovalLevel = 'ask' | 'edits' | 'auto' | 'full';

/** From the most careful to the least. */
export const APPROVAL_LEVELS: readonly ApprovalLevel[] = ['ask', 'edits', 'auto', 'full'];

/** Each level as Claude Code's mode id: how a bot's, a thread's and Settings' level is stored on any agent. */
export const LEVEL_MODE_ID: Readonly<Record<ApprovalLevel, string>> = { ask: 'default', edits: 'acceptEdits', auto: 'auto', full: 'bypassPermissions' };

/** Claude Code's and Codex's own mode ids as levels. */
const MODE_LEVEL: Readonly<Record<string, ApprovalLevel>> = {
  default: 'ask', acceptEdits: 'edits', auto: 'auto', bypassPermissions: 'full',
  'read-only': 'ask', 'workspace-write': 'edits', agent: 'auto', 'agent-full-access': 'full',
};

/** The level a mode id stands for, or undefined for an id that is none (a plan mode, another agent's own). */
export const approvalLevel = (modeId: string | undefined): ApprovalLevel | undefined => (modeId ? MODE_LEVEL[modeId] : undefined);

/** Whether `level` lets through at least what `than` does. */
export const levelAtLeast = (level: ApprovalLevel, than: ApprovalLevel): boolean => APPROVAL_LEVELS.indexOf(level) >= APPROVAL_LEVELS.indexOf(than);

/* ---------- the floor ---------- */

/** What a command no level allows would do, in a few words a bot and a person both read ("deletes your home folder"). */
export type FloorReason = 'deletes-disk' | 'deletes-home' | 'deletes-system' | 'wipes-disk' | 'fork-bomb' | 'kills-all' | 'locks-system';

export const FLOOR_TEXT: Readonly<Record<FloorReason, string>> = {
  'deletes-disk': 'deletes everything on the disk',
  'deletes-home': 'deletes your home folder',
  'deletes-system': 'deletes system folders',
  'wipes-disk': 'erases or formats a disk',
  'fork-bomb': 'floods the computer with processes until it freezes',
  'kills-all': 'ends every program on the computer',
  'locks-system': 'takes away access to system or home folders',
};

const SYSTEM_DIRS = ['/bin', '/boot', '/etc', '/lib', '/lib64', '/sbin', '/usr', '/var', '/system', '/library', '/applications', '/private', '/opt', '/dev', '/proc', '/sys'];
const HOMES_DIRS = ['/users', '/home', '/root'];
const OPTION_ARG = new Set(['-u', '-g', '-n', '-C', '-p']);
const WRAPPERS = new Set(['sudo', 'doas', 'nohup', 'time', 'command', 'exec', 'builtin', 'nice', 'ionice', 'xargs', 'busybox']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'eval']);
const DISK = /^\/dev\/(r?disk\d|sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|mmcblk\d|md\d|dm-\d|mapper\/)/i;

/** Shell words of one script: quotes taken off, split into commands at ; && || | & and new lines. Good enough to read intent, not a shell. */
function commandsOf(script: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word = '';
  let has = false;
  let quote: '"' | "'" | undefined;
  const endWord = () => { if (has) words.push(word); word = ''; has = false; };
  const endCommand = () => { endWord(); if (words.length) out.push(words); words = []; };
  for (let i = 0; i < script.length; i++) {
    const c = script[i]!;
    if (quote) {
      if (c === quote) quote = undefined;
      else if (c === '\\' && quote === '"' && i + 1 < script.length) word += script[++i];
      else word += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; has = true; continue; }
    // a backslash escapes what a shell would read, else it is a Windows path's (C:\\Users)
    if (c === '\\' && i + 1 < script.length && !/[A-Za-z0-9_.]/.test(script[i + 1]!)) { word += script[++i]; has = true; continue; }
    if ((c === '{' || c === '}') && script[i - 1] === '$') { word += c; has = true; continue; }
    if (c === '}' && word.startsWith('${')) { word += c; continue; }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')' || c === '{' || c === '}' || c === '`') { endCommand(); continue; }
    if (/\s/.test(c)) { endWord(); continue; }
    word += c;
    has = true;
  }
  endCommand();
  return out;
}

/** A path as compared here: lower case, forward slashes, no trailing `/`, `/*` or `/.`; `~`, `$HOME` and `%USERPROFILE%` as `~`. */
function normPath(p: string, home?: string): string {
  let s = p.trim().replace(/\\/g, '/').replace(/^(\$\{?home\}?|%userprofile%|\$env:userprofile)(?=\/|$)/i, '~');
  if (home) {
    const h = home.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (h && (s.toLowerCase() === h || s.toLowerCase().startsWith(`${h}/`))) s = `~${s.slice(h.length)}`;
  }
  s = s.toLowerCase();
  for (;;) {
    const next = s.replace(/\/(\*|\.)?$/, '').replace(/\/+$/, '');
    if (next === s) break;
    s = next;
  }
  if (s === '' && p.trim().startsWith('/')) return '/';
  if (/^[a-z]:$/.test(s)) return `${s}/`;
  return s;
}

/** What deleting (or locking) `path` takes away, if it is one no level allows: the disk, a home, system folders. */
function criticalPath(path: string, home?: string): FloorReason | undefined {
  const p = normPath(path, home);
  if (p === '/' || p === '/*' || /^[a-z]:\/?$/.test(p)) return 'deletes-disk';
  if (p === '~' || p === '~/*' || HOMES_DIRS.includes(p) || (/^\/(users|home)\/[^/]+$/.test(p) && p !== '/users/shared') || /^[a-z]:\/users(\/[^/]+)?$/.test(p)) return 'deletes-home';
  if (SYSTEM_DIRS.includes(p) || /^[a-z]:\/(windows|program files( \(x86\))?)$/.test(p)) return 'deletes-system';
  return undefined;
}

const flagsOf = (args: string[]) => args.filter((a) => /^-[^-]/.test(a) || a.startsWith('--'));
const pathsOf = (args: string[]) => {
  const end = args.indexOf('--');
  return end < 0 ? args.filter((a) => !a.startsWith('-')) : [...args.slice(0, end).filter((a) => !a.startsWith('-')), ...args.slice(end + 1)];
};
const firstCritical = (paths: string[], home: string | undefined) => paths.map((t) => criticalPath(t, home)).find(Boolean);
const hasShort = (args: string[], letters: string) => flagsOf(args).some((f) => /^-[^-]/.test(f) && [...letters].some((l) => f.includes(l)));
const hasLong = (args: string[], ...names: string[]) => args.some((a) => names.includes(a.toLowerCase()));

/** One command's words, its wrappers (sudo, env X=1, nohup…) taken off. */
function unwrap(words: string[]): string[] {
  let w = words;
  for (;;) {
    const head = w[0]?.split(/[\\/]/).pop()?.toLowerCase();
    if (!head) return w;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]!)) { w = w.slice(1); continue; }
    if (head !== 'env' && !WRAPPERS.has(head)) return w;
    w = w.slice(1);
    // the wrapper's own options (sudo -u root, nice -n 5, env -i A=1)
    while (w[0] && (w[0].startsWith('-') || (head === 'env' && w[0].includes('=')))) w = w.slice(OPTION_ARG.has(w[0]) ? 2 : 1);
  }
}

function checkCommand(raw: string[], home: string | undefined, depth: number): FloorReason | undefined {
  const words = unwrap(raw);
  const name = words[0]?.split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, '');
  if (!name) return undefined;
  const args = words.slice(1);
  const lower = args.map((a) => a.toLowerCase());
  // a script handed to a shell: read it too
  if (SHELLS.has(name) && depth < 3) {
    const at = name === 'eval' ? 0 : lower.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a)) + 1;
    if (at > 0 || name === 'eval') {
      const script = name === 'eval' ? args.join(' ') : args[at];
      if (script) return check(script, home, depth + 1);
    }
  }
  if (['powershell', 'pwsh', 'cmd'].includes(name) && depth < 3) {
    const at = lower.findIndex((a) => ['-command', '-c', '/c', '/k'].includes(a));
    if (at >= 0 && args[at + 1] !== undefined) return check(args.slice(at + 1).join(' '), home, depth + 1);
  }
  switch (name) {
    case 'rm':
      if (hasLong(args, '--no-preserve-root')) return 'deletes-disk';
      return hasShort(args, 'rR') || hasLong(args, '--recursive') ? firstCritical(pathsOf(args), home) : undefined;
    case 'remove-item': case 'ri': case 'del': case 'erase': case 'rd': case 'rmdir':
      // PowerShell's -Recurse, cmd's /s; cmd's switches are one letter (/s /q), so /usr stays a path
      if (!lower.some((a) => a === '-recurse' || a === '-r' || a === '/s')) return undefined;
      return firstCritical(args.filter((a) => !/^-[a-z]+$/i.test(a) && !/^\/[a-z]$/i.test(a)), home);
    case 'mv': case 'move-item':
      return firstCritical(pathsOf(args).slice(0, -1), home);
    case 'chmod': case 'chown': case 'chgrp': case 'chflags':
      if (!hasShort(args, 'R') && !hasLong(args, '--recursive')) return undefined;
      return firstCritical(pathsOf(args).slice(1), home) ? 'locks-system' : undefined;
    case 'find': {
      const root = args.find((a) => !a.startsWith('-'));
      const deletes = lower.includes('-delete') || lower.some((a, i) => (a === '-exec' || a === '-execdir') && /^(\/bin\/)?rm$/.test(lower[i + 1] ?? ''));
      return deletes && root ? criticalPath(root, home) : undefined;
    }
    case 'dd':
      return args.some((a) => /^of=/i.test(a) && DISK.test(a.slice(3))) ? 'wipes-disk' : undefined;
    case 'shred': case 'srm': case 'wipe':
      return args.some((a) => DISK.test(a)) ? 'wipes-disk' : (args.some((a) => criticalPath(a, home)) ? 'deletes-home' : undefined);
    case 'wipefs': case 'sgdisk': case 'blkdiscard':
      return args.some((a) => DISK.test(a)) && (name !== 'sgdisk' || hasLong(lower, '--zap-all', '-z', '--zap')) ? 'wipes-disk' : undefined;
    case 'diskutil': {
      const verb = lower.find((a) => !a.startsWith('-')) ?? '';
      const next = lower[lower.indexOf(verb) + 1] ?? '';
      if (/^(erase(disk|volume)?|zerodisk|randomdisk|secureerase|partitiondisk|reformat)$/.test(verb)) return 'wipes-disk';
      if ((verb === 'apfs' || verb === 'cs') && /^(deletecontainer|deletevolume|erasevolume|delete)$/.test(next)) return 'wipes-disk';
      return undefined;
    }
    case 'format': case 'format-volume': case 'clear-disk': case 'initialize-disk':
      return name === 'format' ? (args.some((a) => /^[a-z]:$/i.test(a)) ? 'wipes-disk' : undefined) : 'wipes-disk';
    case 'kill': case 'pkill': case 'killall':
      return name === 'kill' && args.includes('-1') && (hasShort(args.filter((a) => a !== '-1'), '9') || lower.some((a) => /^-(kill|sigkill|s)$/.test(a))) ? 'kills-all' : undefined;
  }
  if (/^mkfs(\.|$)|^mke2fs$|^newfs(_|$)|^mkntfs$/.test(name)) return args.some((a) => DISK.test(a)) ? 'wipes-disk' : undefined;
  return undefined;
}

function check(script: string, home: string | undefined, depth: number): FloorReason | undefined {
  // a fork bomb: a function that pipes itself into itself in the background, then runs ( :(){ :|:& };: and its renamings )
  if (/([^\s(){}|;&]+)\s*\(\s*\)\s*\{\s*\1\s*\|\s*\1\s*&\s*\}\s*;?\s*\1/.test(script) || /%0\s*\|\s*%0/.test(script)) return 'fork-bomb';
  // writing straight onto a disk device
  if (/>\s*\/dev\/(r?disk\d|sd[a-z]|hd[a-z]|vd[a-z]|xvd[a-z]|nvme\d|mmcblk\d)/i.test(script)) return 'wipes-disk';
  for (const words of commandsOf(script)) {
    const r = checkCommand(words, home, depth);
    if (r) return r;
  }
  return undefined;
}

/**
 * Why AppuBot refuses `command` at every approval level, Full included, or undefined when it may run (as far as this
 * floor goes: the level decides the rest). The floor is only the unrecoverable: wiping or formatting a disk, deleting
 * the disk, a home or system folders recursively (`rm -rf ~`, `rm -rf /`, `find / -delete`, moving them away),
 * locking them with a recursive chmod or chown, fork bombs and killing every process. `home` is the user's home
 * folder, so `rm -rf /Users/me` counts as `rm -rf ~`.
 */
export function neverAllowed(command: string, home?: string): FloorReason | undefined {
  if (!command.trim()) return undefined;
  return check(command, home, 0);
}

/** The shell command in a tool call's input, if it has one (`command`, `cmd`, `script`; a list of words joined). */
export function commandOfInput(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return typeof input === 'string' ? input : undefined;
  const o = input as Record<string, unknown>;
  for (const k of ['command', 'cmd', 'script', 'commandLine', 'command_line']) {
    const v = o[k];
    if (typeof v === 'string' && v.trim()) return v;
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return (v as string[]).join(' ');
  }
  return undefined;
}

/* ---------- sudo and simple commands ---------- */

/** Programs that run a command as another user (root): what a bot's `sudo` access decides. */
const ROOT_RUNNERS = /(?:^|[\s;&|(`'"]|\$\()(?:\/[\w./-]*\/)?(?:sudo|doas|pkexec|run0|su)(?=$|[\s;&|)`'"])/;

/**
 * Whether `command` runs something as root (sudo, doas, pkexec, run0, su), anywhere in it: in a pipe, after `&&`, in
 * `bash -c "…"`. Read from the text, so a quoted mention counts too (it errs on asking).
 */
export function usesSudo(command: string | undefined): boolean {
  return !!command && ROOT_RUNNERS.test(command);
}

/** Commands that only look: Auto runs them without asking (`isSimpleCommand`). */
const LOOKING = new Set([
  'ls', 'll', 'la', 'dir', 'pwd', 'cd', 'echo', 'printf', 'cat', 'bat', 'head', 'tail', 'less', 'more', 'wc', 'nl', 'grep', 'egrep', 'fgrep', 'rg', 'ag',
  'fd', 'tree', 'file', 'stat', 'du', 'df', 'free', 'uptime', 'uname', 'hostname', 'whoami', 'id', 'groups', 'date', 'cal', 'which', 'whereis', 'type',
  'realpath', 'readlink', 'basename', 'dirname', 'sort', 'uniq', 'cut', 'tr', 'column', 'diff', 'cmp', 'comm', 'jq', 'yq', 'md5sum',
  'sha1sum', 'sha256sum', 'shasum', 'ps', 'pgrep', 'top', 'lsof', 'env', 'printenv', 'true', 'false', 'test', '[', 'sleep', 'seq', 'expr', 'bc',
  'nproc', 'lscpu', 'lsblk', 'ss', 'netstat', 'ping', 'dig', 'nslookup', 'host', 'journalctl', 'tldr', 'man',
]);
/** of those, the options that act: `fd -x` runs a program, `yq -i` rewrites a file, `hostname x` renames the computer */
const ACTING_OPTIONS: Record<string, RegExp> = {
  fd: /^(-[a-zA-Z]*[xX]|--exec)/, rg: /^(--pre(=|$)|--hostname-bin)/, ag: /^--pager/, bat: /^--pager/, man: /^(-[a-zA-Z]*[PH]|--pager|--html)/,
  yq: /^(-[a-zA-Z]*[is]|--inplace|--in-place|--split-exp)/, sort: /^--compress-program/, tree: /^-[a-zA-Z]*o/, date: /^(-[a-zA-Z]*s|--set)/,
  ss: /^(-[a-zA-Z]*K|--kill)/, file: /^(-[a-zA-Z]*C|--compile)/, less: /^(-[a-zA-Z]*[oO]|--log-file|\+)/, hostname: /^[^-]/, tldr: /^(-u|--update|--clear)/,
};
/** a file or folder that holds keys or passwords */
const SECRET_PLACE = /(^|[/\\=:])(\.ssh|\.aws|\.gnupg|\.netrc|\.env(\.[\w-]+)?|\.appubot-server|vault-keys|secretbox\.key|id_(rsa|ed25519|ecdsa)|\.credentials\.json|shadow)($|[/\\*])/i;
/** `git` verbs that only look. */
const GIT_LOOKING = new Set(['status', 'log', 'diff', 'show', 'branch', 'remote', 'rev-parse', 'ls-files', 'blame', 'describe', 'shortlog', 'tag', 'grep', 'reflog']);
/** `git` verbs that make something when given a name (`git branch new`): looking only bare */
const GIT_BARE = new Set(['branch', 'remote', 'tag']);
/** a program's version or help: looking too (`node -v`, `python3 --version`) */
const ASKS_VERSION = /^(?:-v|-V|--version|version|-h|--help|help)$/;

/**
 * Whether `command` only looks (lists, reads, searches, shows git's state, a version): what Auto runs without asking.
 * Anything else (installing, writing, deleting, moving, sending, running a script, sudo, writing to a file with `>`)
 * asks. A word this doesn't know asks.
 */
export function isSimpleCommand(command: string | undefined): boolean {
  if (!command?.trim() || usesSudo(command)) return false;
  // writing into a file (`> out`, `>> log`, `tee`); `2>&1` and `> /dev/null` write nothing
  if (/(?:^|[^0-9&>])>{1,2}\s*(?!&|\/dev\/null)\S/.test(command.replace(/\d?>{1,2}\s*\/dev\/null|\d?>&\d/g, ''))) return false;
  if (/\$\(|`/.test(command)) return false;
  const all = commandsOf(command);
  if (!all.length) return false;
  return all.every((words) => {
    const w = words.filter((x, i) => i > 0 || !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x));
    const name = (w[0] ?? '').split('/').pop()!.toLowerCase();
    if (!name) return true;
    if (name === 'git') {
      const args = w.slice(1).filter((x) => !x.startsWith('-'));
      const verb = args[0] ?? '';
      if (w.some((x) => /^(--output(=|$)|-O|--open-files-in-pager|--ext-diff)/.test(x) || SECRET_PLACE.test(x))) return false;
      return GIT_LOOKING.has(verb) && (!GIT_BARE.has(verb) || args.length === 1) && !w.some((x) => /^(-d|-D|--delete|-m|-M|-c|-C|--force)$/.test(x));
    }
    // keys and passwords are not for looking at unasked
    if (w.slice(1).some((x) => SECRET_PLACE.test(x))) return false;
    // options that make a looking command write, delete or run a program
    if (w.slice(1).some((x) => ACTING_OPTIONS[name]?.test(x))) return false;
    if (name === 'find') return !w.some((x) => /^-(delete|exec|execdir|ok|okdir|fprint|fprintf|fls)$/.test(x));
    if (name === 'sed') return !w.some((x) => /^(-i|--in-place)/.test(x));
    if (name === 'sort') return !w.some((x) => /^(-o|--output)/.test(x));
    if (name === 'journalctl') return !w.some((x) => /^--(vacuum|rotate|flush|sync)/.test(x));
    // `env` alone lists; `env X=1 cmd` runs cmd. `command -v x` looks; `command x` runs x
    if (name === 'env') return w.length === 1;
    if (name === 'command') return w[1] === '-v' || w[1] === '-V';
    if (w.length === 2 && ASKS_VERSION.test(w[1]!)) return true;
    return LOOKING.has(name);
  });
}

/* ---------- the purchase gate ---------- */

const PURCHASE = [
  // English
  /^(pay|buy|purchase|order|book|reserve|subscribe|donate|checkout and pay|rent)\b/,
  /^(proceed|continue|go) to pay(ment)?\b/,
  /^(place|submit|complete|confirm|finish|finali[sz]e|review and pay|proceed to pay(ment)?|continue to pay(ment)?)\b.*\b(order|purchase|payment|pay|booking|reservation|subscription|checkout)\b/,
  /^(confirm|complete|start|activate|upgrade|renew|join|get)\b.*\b(and pay|subscription|membership|plan|premium|pro)\b/,
  /^(send|transfer)\b.*\b(money|payment|funds|\$|€|£|₹|¥)/,
  /\b(buy now|pay now|book now|order now|reserve now|1-click|one-click|place (your )?order|pay with|pay \S*[\d$€£₹¥])/,
  // other languages people shop in
  /^(jetzt )?(kaufen|bezahlen|zahlungspflichtig bestellen|buchen)\b/, /^(payer|acheter|commander|réserver|valider (la|ma) commande)\b/,
  /^(pagar|comprar|reservar|finalizar (compra|pedido)|realizar pedido)\b/, /^(paga|acquista|prenota|ordina)\b/,
  /^(betalen|kopen|bestellen|boeken)\b/, /^(zapłać|kup|zamów)/, /^(оплатить|купить|заказать|забронировать)/, /^(сплатити|купити|замовити)/,
  /^(öde|satın al|sipariş ver)/, /^(bayar|beli|pesan)\b/, /^(thanh toán|mua|đặt)/,
  /^(支付|付款|购买|購買|立即购买|立即支付|下单|提交订单|预订)/, /^(購入|支払|注文を確定|予約する|今すぐ購入)/, /^(결제|구매|주문|예약)/,
  /^(ชำระ|ซื้อ|สั่งซื้อ|จอง)/, /^(भुगतान|खरीद|ऑर्डर करें|बुक करें)/, /^(পেমেন্ট|কিনুন|অর্ডার)/, /^(ادفع|شراء|اشتر|اطلب|احجز)/,
];

/**
 * Whether pressing a control labelled `label` spends the person's money (Pay, Place order, Buy now, Book, Subscribe…),
 * so a bot's press of it waits for their "Confirm purchase" at every level. Short labels only: a paragraph that
 * mentions paying is no button.
 */
export function isPurchaseLabel(label: string | undefined): boolean {
  const s = (label ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!s || s.length > 48) return false;
  if (/^(add to (cart|bag|basket)|view (cart|order)|order (history|status|details)|books$|bookmarks?$|pay(ment)? (methods?|options?|history|settings)|subscriptions?$|buy (it )?again later)/.test(s)) return false;
  return PURCHASE.some((r) => r.test(s));
}
