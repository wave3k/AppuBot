/**
 * Where one computer call's time goes (a bot's computer_* tool call, a step or a whole batch): each part of it timed
 * on its own, so a slow call says what was slow. Parts nest (a look inside a wait for something to show): each part
 * counts only its own time, never what a part inside it took. The driver's and the native helper's calls are counted
 * beside the parts, by name. What isn't in any part is the call's own work ("other").
 */
export type Hop =
  /** waiting for the screen: the person in control, another bot's turn, the user to pause */
  | 'gate'
  /** sending the input (a click, keys, a scroll) */
  | 'input'
  /** after input, the wait for the window to draw */
  | 'settle'
  /** a read of the window: its picture and its elements */
  | 'look'
  /** a picture alone (the one after a step, a glance to compare) */
  | 'picture'
  /** the picture made into what the bot gets */
  | 'encode'
  /** waiting for something to show, or for a scroll to come to rest */
  | 'wait'
  /** a fixed pause (between a batch's steps, a wait the bot asked for) */
  | 'pause';

export interface CallTiming {
  /** what the call was: a step's type, or "batch" */
  kind: string;
  steps: number;
  totalMs: number;
  /** each part's own time, ms; "other" is the rest of the call */
  hops: Partial<Record<Hop | 'other', number>>;
  /** the driver's and the helper's calls by name: how many, and their time in all (ms) */
  calls: Record<string, { n: number; ms: number }>;
}

export class CallTimer {
  private readonly started = performance.now();
  private readonly hops: Partial<Record<Hop, number>> = {};
  private readonly calls: Record<string, { n: number; ms: number }> = {};
  private readonly open: { child: number }[] = [];

  constructor(readonly kind: string) {}

  async time<T>(hop: Hop, run: () => Promise<T>): Promise<T> {
    const frame = { child: 0 };
    this.open.push(frame);
    const t = performance.now();
    try {
      return await run();
    } finally {
      const took = performance.now() - t;
      this.open.splice(this.open.lastIndexOf(frame), 1);
      this.hops[hop] = (this.hops[hop] ?? 0) + Math.max(0, took - frame.child);
      const parent = this.open[this.open.length - 1];
      if (parent) parent.child += took;
    }
  }

  timeSync<T>(hop: Hop, run: () => T): T {
    const t = performance.now();
    try { return run(); } finally {
      const took = performance.now() - t;
      this.hops[hop] = (this.hops[hop] ?? 0) + took;
      const parent = this.open[this.open.length - 1];
      if (parent) parent.child += took;
    }
  }

  call(name: string, ms: number): void {
    const c = (this.calls[name] ??= { n: 0, ms: 0 });
    c.n++;
    c.ms += ms;
  }

  /** the time spent before the call had the computer (it is not inside the call's own clock) */
  waited(ms: number): void { if (ms > 0) this.hops.gate = (this.hops.gate ?? 0) + ms; }

  done(steps: number): CallTiming {
    const own = performance.now() - this.started;
    const round = (n: number): number => Math.round(n);
    const hops: CallTiming['hops'] = {};
    let inParts = 0;
    for (const [k, v] of Object.entries(this.hops) as [Hop, number][]) {
      hops[k] = round(v);
      if (k !== 'gate') inParts += v;
    }
    hops.other = round(Math.max(0, own - inParts));
    const calls: CallTiming['calls'] = {};
    for (const [k, v] of Object.entries(this.calls)) calls[k] = { n: v.n, ms: round(v.ms) };
    return { kind: this.kind, steps, totalMs: round(own + (this.hops.gate ?? 0)), hops, calls };
  }
}

/** A call's timing in one line, for the log: "batch of 3 in 812 ms: look 380, settle 210, input 120, … · get_window_state 2× 350 ms". */
export function timingLine(t: CallTiming): string {
  const parts = Object.entries(t.hops).filter(([, ms]) => (ms ?? 0) > 0).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0)).map(([k, ms]) => k + ' ' + ms);
  const calls = Object.entries(t.calls).sort((a, b) => b[1].ms - a[1].ms).slice(0, 6).map(([k, c]) => k + ' ' + c.n + '× ' + c.ms + ' ms');
  return (t.kind === 'batch' ? 'batch of ' + t.steps : t.kind) + ' in ' + t.totalMs + ' ms' + (parts.length ? ': ' + parts.join(', ') : '') + (calls.length ? ' · ' + calls.join(', ') : '');
}
