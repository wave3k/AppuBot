/** A real checkout and a fake pnpm: an update is noted, finished after a cut, and undone when it doesn't run. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAutoUpdate } from './autoUpdate';
import { bootGuard, forgiveStart, markHealthy, readState, writeState } from './updateGuard';

let dir: string, origin: string, repo: string, data: string, calls: string;
const saved = process.env.npm_execpath;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const commit = (name: string) => {
  writeFileSync(join(origin, 'code.txt'), name);
  git(origin, 'add', '-A');
  git(origin, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', name);
  return git(origin, 'rev-parse', 'HEAD');
};
const head = () => git(repo, 'rev-parse', 'HEAD');
const installs = () => { try { return readFileSync(calls, 'utf8').split('\n').filter((l) => l.startsWith('install')).length; } catch { return 0; } };
const log = { debug() {}, info() {}, warn() {}, error() {} };
const update = async (): Promise<{ restarted: () => boolean; kind: string | undefined }> => {
  let restarted = false;
  const u = startAutoUpdate({ repoRoot: repo, dataDir: data, log, busy: () => false, restart: () => { restarted = true; } });
  const status = await u.check(true);
  u.stop();
  return { restarted: () => restarted, kind: status.lastResult?.kind };
};
const boot = () => bootGuard({ repoRoot: repo, dataDir: data, log: () => {} });

let first: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'appubot-update-'));
  [origin, repo, data, calls] = ['origin', 'repo', 'data', 'calls'].map((n) => join(dir, n)) as [string, string, string, string];
  execFileSync('git', ['init', '-q', '-b', 'main', origin]);
  first = commit('one');
  execFileSync('git', ['clone', '-q', origin, repo]);
  // fails when the file `broken` is beside it
  const fake = join(dir, 'pnpm.cjs');
  writeFileSync(fake, `const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(calls)},process.argv.slice(2).join(' ')+'\\n');`
    + `if(fs.existsSync(${JSON.stringify(join(dir, 'broken'))})&&fs.readFileSync('code.txt','utf8')!=='one')process.exit(1);`);
  process.env.npm_execpath = fake;
});
afterEach(() => { process.env.npm_execpath = saved; rmSync(dir, { recursive: true, force: true }); });

describe('the server updating itself', () => {
  it('notes the new version until it stays up', async () => {
    const two = commit('two');
    expect((await update()).kind).toBe('updated');
    expect(readState(data).pending).toEqual({ back: first, to: two, installed: true, tries: 0 });
    expect(boot()).toBe('start');
    markHealthy(data);
    expect(readState(data).pending).toBeUndefined();
  });

  it('goes back after three starts that did not last, and leaves that version alone', async () => {
    const two = commit('two');
    await update();
    for (let i = 0; i < 3; i++) expect(boot()).toBe('start');
    expect(boot()).toBe('restart');
    expect(head()).toBe(first);
    expect(readState(data).bad).toBe(two);
    expect(boot()).toBe('start');
    markHealthy(data);

    const u = startAutoUpdate({ repoRoot: repo, dataDir: data, log, busy: () => false, restart: () => {} });
    expect((await u.check(false)).behind).toBe(1);
    u.stop();
    expect(head()).toBe(first);

    const three = commit('three');
    expect((await update()).kind).toBe('updated');
    expect(head()).toBe(three);
  });

  it('does not count a start stopped from outside', async () => {
    const two = commit('two');
    await update();
    for (let i = 0; i < 6; i++) { expect(boot()).toBe('start'); forgiveStart(data); }
    expect(head()).toBe(two);
  });

  it('finishes a setup that was cut short', () => {
    const two = commit('two');
    git(repo, 'fetch', '-q');
    git(repo, 'merge', '-q', '--ff-only', two);
    writeState(data, { pending: { back: first, to: two, installed: false, tries: 0 } });
    expect(boot()).toBe('start');
    expect(installs()).toBe(1);
    expect(readState(data).pending?.installed).toBe(true);
  });

  it('stays on the running version when the new one cannot be installed', async () => {
    commit('two');
    writeFileSync(join(dir, 'broken'), '');
    expect((await update()).kind).toBe('failed');
    expect(head()).toBe(first);
    expect(readState(data).pending).toBeUndefined();
  });
});
