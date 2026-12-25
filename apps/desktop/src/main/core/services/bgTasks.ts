/**
 * A bot's background tasks (2026-12-06: "like Claude and the other harnesses: the agent starts a terminal that tells
 * it when something happens, and it answers at the end"): a command it starts with `run_task` runs here, apart from
 * its turn; AppuBot keeps its last output and wakes the bot in its chat when the command ends, or when a line it
 * watches for (`notify_on`) shows up, so the bot can carry on and tell the user the result without anyone asking.
 * `task_output` reads a task, `stop_task` ends one. Tasks live while the app runs.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { Script } from 'node:vm';
import { getPathString, withPath } from '@appubot/agent-runtime';
import { newId, type Part } from '@appubot/protocol';
import { t } from '../i18n';
import type { CoreCtx } from '../context';
import type { AgentContext } from '../auth';
import { errMsg, RpcError } from '../util';

/** the output kept per task (characters, the newest) */
const OUTPUT_KEEP = 40_000;
/** tasks a bot may have running at once */
const RUNNING_MAX = 6;
/** a watched line wakes the bot at most this often */
const WATCH_EVERY_MS = 30_000;
/** and this many times per task */
const WATCH_WAKES_MAX = 12;
/** the longest a task runs before it is stopped (hours, default) */
const TIMEOUT_DEFAULT_H = 6;

export type BgState = 'running' | 'done' | 'failed' | 'stopped';

interface Task {
  id: string;
  botId: string;
  threadId: string;
  name: string;
  command: string;
  cwd: string;
  proc: ChildProcess | null;
  output: string;
  state: BgState;
  exitCode: number | null;
  startedAt: number;
  endedAt?: number;
  watch?: RegExp;
  wakes: number;
  lastWake: number;
  /** wake the bot when it ends */
  wake: boolean;
  timer?: NodeJS.Timeout;
}

/** ended tasks kept to be read */
const ENDED_KEPT = 50;
/** how long a task asked to stop has before it is killed outright */
const KILL_AFTER_MS = 5_000;
/** the longest line the watched pattern sees */
const LINE_MAX = 4_000;
/** what running the pattern over a chunk may take */
const PATTERN_MS = 100;
const FIND = new Script('lines.findIndex((l) => re.test(l))');

const tail = (s: string, lines: number) => s.split('\n').slice(-lines).join('\n').trim();

export class BackgroundTasksService {
  private tasks = new Map<string, Task>();

  constructor(private ctx: CoreCtx) {}

  /** a command of a bot's is running: a restart would kill it */
  busy(): boolean { return [...this.tasks.values()].some((t) => t.state === 'running'); }

  shutdown(): void {
    for (const t of this.tasks.values()) if (t.state === 'running') this.kill(t);
  }

  async start(a: AgentContext, p: { command: string; name?: string; cwd?: string; notifyOn?: string; wake?: boolean; timeoutMin?: number }): Promise<string> {
    const bot = this.ctx.s.bots.require(a.botId);
    if (!a.threadId) throw new RpcError('invalid_params', 'Background tasks run from a chat');
    const running = [...this.tasks.values()].filter((t) => t.botId === bot.id && t.state === 'running');
    if (running.length >= RUNNING_MAX) throw new RpcError('invalid_params', `You have ${running.length} tasks running already (${running.map((t) => t.id).join(', ')}): stop one with stop_task first.`);
    let watch: RegExp | undefined;
    if (p.notifyOn) {
      try { watch = new RegExp(p.notifyOn, 'i'); } catch (e) { throw new RpcError('invalid_params', `notify_on isn't a valid pattern: ${errMsg(e)}`); }
    }
    const cwd = p.cwd?.trim() || bot.workspace;
    const env = withPath({ ...process.env }, await getPathString()) as NodeJS.ProcessEnv;
    const task: Task = {
      id: newId('task'), botId: bot.id, threadId: a.threadId, name: (p.name?.trim() || p.command).slice(0, 80), command: p.command, cwd,
      proc: null, output: '', state: 'running', exitCode: null, startedAt: Date.now(), ...(watch ? { watch } : {}), wakes: 0, lastWake: 0, wake: p.wake !== false,
    };
    const proc = spawn(p.command, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    task.proc = proc;
    this.tasks.set(task.id, task);
    let pending = '';
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      task.output = (task.output + text).slice(-OUTPUT_KEEP);
      if (!task.watch) return;
      pending += text;
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      // output with no line ends: only its end is looked at
      pending = pending.slice(-LINE_MAX);
      const hit = this.firstHit(task, lines);
      if (hit !== undefined) this.watched(task, hit);
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.on('error', (e) => { task.output += `\n${errMsg(e)}`; this.ended(task, null); });
    proc.on('close', (code) => this.ended(task, code));
    const hours = p.timeoutMin ? p.timeoutMin / 60 : TIMEOUT_DEFAULT_H;
    task.timer = setTimeout(() => { if (task.state === 'running') { task.output += `\n[stopped by AppuBot after ${Math.round(hours * 60)} min]`; this.kill(task); } }, hours * 3_600_000);
    task.timer.unref?.();
    this.ctx.log.info(`task ${task.id} for ${bot.name}: ${p.command.slice(0, 200)}`);
    return task.id;
  }

  /**
   * The first line the bot's pattern matches. The pattern is the bot's and runs on the core's thread, so it is given
   * a moment and no more: one that takes longer (`(a+)+$`) would freeze every chat, and stops being watched.
   */
  private firstHit(task: Task, lines: string[]): string | undefined {
    if (!task.watch || !lines.length) return undefined;
    try {
      const i = FIND.runInNewContext({ re: task.watch, lines: lines.map((l) => l.slice(-LINE_MAX)) }, { timeout: PATTERN_MS }) as number;
      return i < 0 ? undefined : lines[i];
    } catch (e) {
      delete task.watch;
      task.output += '\n[AppuBot stopped watching: the notify_on pattern takes too long to run]';
      this.ctx.log.warn(`task ${task.id}: notify_on took too long, not watched any more`, errMsg(e));
      return undefined;
    }
  }

  private watched(task: Task, line: string): void {
    const now = Date.now();
    if (task.wakes >= WATCH_WAKES_MAX || now - task.lastWake < WATCH_EVERY_MS) return;
    task.wakes++;
    task.lastWake = now;
    this.wakeBot(task, `[From AppuBot, not from the user: your background task "${task.name}" (${task.id}) printed a line you are watching for. It is still running.]\n\n${line.trim().slice(0, 2000)}\n\nAct on it as you planned (tell the user if they should know). task_output reads more of it; stop_task ends it.`);
  }

  private ended(task: Task, code: number | null): void {
    if (task.state !== 'running') return;
    clearTimeout(task.timer);
    task.exitCode = code;
    task.endedAt = Date.now();
    task.state = task.state === 'running' ? (code === 0 ? 'done' : 'failed') : task.state;
    task.proc = null;
    this.forgetOld();
    if (!task.wake) return;
    const how = code === 0 ? 'finished' : code === null ? 'stopped' : `failed (exit code ${code})`;
    const secs = Math.round((task.endedAt - task.startedAt) / 1000);
    const state = code === 0 ? 'done' as const : code === null ? 'stopped' as const : 'failed' as const;
    const note = { type: 'system' as const, level: state === 'failed' ? 'warning' as const : 'info' as const, text: t(`main.tasks.${state}`, { name: task.name }), task: { id: task.id, name: task.name, state } };
    this.wakeBot(task, `[From AppuBot, not from the user: your background task "${task.name}" (${task.id}) ${how} after ${secs} s.]\n\nLast output:\n${tail(task.output, 40) || '(nothing)'}\n\nCarry on with what it was for, and give the user the result.`, note);
  }

  /** the latest ended tasks stay readable; older ones are let go */
  private forgetOld(): void {
    const ended = [...this.tasks.values()].filter((t) => t.state !== 'running').sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
    for (const t of ended.slice(ENDED_KEPT)) this.tasks.delete(t.id);
  }

  private wakeBot(task: Task, text: string, note?: Part): void {
    if (!this.ctx.s.threads.get(task.threadId)) return;
    try { this.ctx.s.chat.ownTurn(task.threadId, text, { notify: true, ...(note ? { note } : {}) }); } catch (e) { this.ctx.log.warn(`task ${task.id}: waking the bot failed`, errMsg(e)); }
  }

  private kill(task: Task): void {
    const p = task.proc;
    if (!p?.pid) return;
    try {
      // the whole group: a shell's children (a dev server) go with it
      if (process.platform !== 'win32') process.kill(-p.pid, 'SIGTERM');
      else p.kill();
    } catch { try { p.kill(); } catch { /* gone */ } }
    // one that ignores being asked is made to
    if (process.platform !== 'win32') {
      const pid = p.pid;
      const force = setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }, KILL_AFTER_MS);
      force.unref?.();
      p.once('close', () => clearTimeout(force));
    }
  }

  private mine(a: AgentContext, id: string): Task {
    const t = this.tasks.get(id);
    if (!t || t.botId !== a.botId) throw new RpcError('not_found', `No task ${id}: list_tasks shows yours`);
    return t;
  }

  private describe(t: Task): string {
    const status = t.state === 'running' ? 'running' : t.state === 'stopped' ? 'killed' : `completed, exit code ${t.exitCode ?? '?'}`;
    return `task id: ${t.id}\nname: ${t.name}\ncommand: ${t.command}\nstatus: ${status}\nstarted: ${new Date(t.startedAt).toLocaleTimeString('en-GB')}${t.endedAt ? `, ended ${new Date(t.endedAt).toLocaleTimeString('en-GB')}` : ''}`;
  }

  output(a: AgentContext, id: string, lines = 60): string {
    const t = this.mine(a, id);
    return `${this.describe(t)}\n\n${tail(t.output, Math.min(400, Math.max(1, lines))) || '(no output yet)'}`;
  }

  stop(a: AgentContext, id: string): string {
    const t = this.mine(a, id);
    if (t.state !== 'running') return `${t.id} isn't running (${t.state}).`;
    t.wake = false;
    t.state = 'stopped';
    clearTimeout(t.timer);
    t.endedAt = Date.now();
    this.kill(t);
    return `Stopped ${t.id} (status: killed).`;
  }

  list(a: AgentContext): string {
    const mine = [...this.tasks.values()].filter((t) => t.botId === a.botId).sort((x, y) => y.startedAt - x.startedAt).slice(0, 20);
    return mine.length ? mine.map((t) => this.describe(t)).join('\n\n') : 'No background tasks.';
  }
}
