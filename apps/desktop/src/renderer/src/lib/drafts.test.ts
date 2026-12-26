import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });

const { KeptDrafts } = await import('./drafts');

describe('drafts', () => {
  beforeEach(() => store.clear());

  it('comes back after a restart, and goes once sent', () => {
    const first = new KeptDrafts();
    first.set('thread:a', 'hello');
    first.save();
    const next = new KeptDrafts();
    expect(next.get('thread:a')).toBe('hello');
    next.delete('thread:a');
    next.save();
    expect(new KeptDrafts().get('thread:a')).toBeUndefined();
  });

  it('keeps what another window wrote, and leaves out a chat not made yet and a huge paste', () => {
    const one = new KeptDrafts();
    const two = new KeptDrafts();
    one.set('thread:a', 'from one');
    one.save();
    two.set('thread:b', 'from two');
    two.set('thread:local:x', 'not yet');
    two.set('thread:c', 'x'.repeat(30_000));
    two.save();
    const next = new KeptDrafts();
    expect([next.get('thread:a'), next.get('thread:b'), next.get('thread:local:x'), next.get('thread:c')]).toEqual(['from one', 'from two', undefined, undefined]);
    expect(two.get('thread:c')).toHaveLength(30_000);
  });
});
