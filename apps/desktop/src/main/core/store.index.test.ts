/** Starting never deletes a chat: what the index misses goes back into it, what can't be read stays on disk. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ThreadSchema } from '@appubot/protocol';
import { ThreadStore } from './store';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'appubot-store-index-')); mkdirSync(join(dir, 'threads')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const now = Date.now();
const thread = (id: string) => ThreadSchema.parse({ id, botId: 'bot_a', title: 'Chat', providerId: 'claude-code', cwd: '/tmp/a', createdAt: now, updatedAt: now });
const file = (id: string) => join(dir, 'threads', `${id}.json`);
const save = (id: string, over: object = {}) => writeFileSync(file(id), JSON.stringify({ thread: { ...thread(id), ...over }, messages: [] }));
const listed = () => { const s = new ThreadStore(dir); const ids = s.list().map((t) => t.id).sort(); s.flush(); return ids; };

describe('a chat index that misses chats', () => {
  it('rebuilds an index that cannot be read, keeping every file', () => {
    save('thr_a'); save('thr_b');
    writeFileSync(join(dir, 'threads.json'), '[{"id":"thr_a"');
    expect(listed()).toEqual(['thr_a', 'thr_b']);
    expect(listed()).toEqual(['thr_a', 'thr_b']);
  });

  it('adds a chat the index does not list', () => {
    save('thr_a'); save('thr_b');
    writeFileSync(join(dir, 'threads.json'), JSON.stringify([thread('thr_a')]));
    expect(listed()).toEqual(['thr_a', 'thr_b']);
  });

  it('keeps a chat this version cannot read, and its archive', () => {
    save('thr_a'); save('thr_new', { source: 'from-a-newer-version' });
    mkdirSync(join(dir, 'threads', 'thr_new.archive'));
    writeFileSync(join(dir, 'threads.json'), JSON.stringify([thread('thr_a'), { ...thread('thr_new'), source: 'from-a-newer-version' }]));
    expect(listed()).toEqual(['thr_a']);
    expect(existsSync(file('thr_new'))).toBe(true);
    expect(existsSync(join(dir, 'threads', 'thr_new.archive'))).toBe(true);
  });

  it('does not bring back a deleted chat', () => {
    save('thr_a'); save('thr_b');
    writeFileSync(join(dir, 'threads.json'), JSON.stringify([thread('thr_a'), thread('thr_b')]));
    const s = new ThreadStore(dir);
    s.delete('thr_b');
    // the index was not written yet (a crash here): the entry stays, the files are gone
    expect(existsSync(file('thr_b'))).toBe(false);
    s.flush();
    expect(listed()).toEqual(['thr_a']);
  });
});
