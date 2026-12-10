import { describe, expect, it } from 'vitest';
import { frameMayNavigate } from './frameGuard';

describe('a frame showing a bot\'s page', () => {
  const card = 'http://127.0.0.1:41234/dashboard-pages/game?v=key&at=1&theme=dark&font=app';

  it('stays on it: no other address, not even another of the gateway\'s', () => {
    expect(frameMayNavigate(card, 'https://evil.example/?stolen=1')).toBe(false);
    expect(frameMayNavigate(card, 'http://127.0.0.1:41234/api/files')).toBe(false);
    expect(frameMayNavigate(card, 'http://127.0.0.1:41234/dashboard-pages/other?v=key')).toBe(false);
    expect(frameMayNavigate('http://127.0.0.1:41234/pages/file_1?v=k', 'data:text/html,hi')).toBe(false);
  });

  it('may reload itself or move to an anchor of its own', () => {
    expect(frameMayNavigate(card, card)).toBe(true);
    expect(frameMayNavigate(card, `${card}#level-2`)).toBe(true);
  });

  it('leaves every other frame alone, and a new one may load its page', () => {
    expect(frameMayNavigate('https://app.agent37.app/live', 'https://app.agent37.app/live/2')).toBe(true);
    expect(frameMayNavigate('about:blank', card)).toBe(true);
    expect(frameMayNavigate(undefined, card)).toBe(true);
  });
});
