/**
 * What is typed and not sent yet, per chat: kept across a restart of the app (its words; pictures and files attached
 * are not). Written a moment after typing stops and as the window goes, only the chats this window changed, so the
 * floating windows don't write over each other's.
 */
const KEY = 'appubot.drafts';
const MAX_DRAFTS = 100;
/** a longer one (a file pasted whole) stays for this run only: localStorage holds a few MB in all */
const MAX_CHARS = 20_000;
const WRITE_AFTER_MS = 400;

function read(): [string, string][] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') : [];
  } catch { return []; }
}

export class KeptDrafts extends Map<string, string> {
  private changed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    for (const [k, v] of read()) super.set(k, v);
    if (typeof window !== 'undefined') window.addEventListener?.('pagehide', () => this.save());
  }

  override set(key: string, value: string): this {
    if (!value) { this.delete(key); return this; }
    if (super.get(key) === value) return this;
    super.set(key, value);
    this.later(key);
    return this;
  }

  override delete(key: string): boolean {
    const had = super.delete(key);
    if (had) this.later(key);
    return had;
  }

  /** Writes what changed now. */
  save(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.changed.size) return;
    const kept = new Map(read());
    for (const key of this.changed) {
      const value = super.get(key);
      // re-inserted, so the newest are the last to go
      kept.delete(key);
      if (value !== undefined && value.length <= MAX_CHARS) kept.set(key, value);
    }
    this.changed.clear();
    try { localStorage.setItem(KEY, JSON.stringify([...kept].slice(-MAX_DRAFTS))); } catch { /* full or none: this run keeps them */ }
  }

  private later(key: string): void {
    // a chat the computer hasn't made yet has no id to come back under
    if (key.includes(':local:')) return;
    this.changed.add(key);
    this.timer ??= setTimeout(() => this.save(), WRITE_AFTER_MS);
  }
}

export const drafts = new KeptDrafts();
