import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SEND_GLIDE_MS } from './Transcript';

const SRC = join(__dirname, '../..');
const read = (f: string) => readFileSync(join(SRC, f), 'utf8');

describe('sending a message', () => {
  it('eases a new bubble in from CSS alone, only for messages that turn up while the chat is open, and not with Reduce motion', () => {
    const css = read('index.css');
    expect(css).toMatch(/\.chat-sent \{[^}]*animation: ab-sent-in 2\d\dms/);
    expect(css).toMatch(/\.chat-reply \{ animation: ab-reply-in 3\d\dms/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*:is\([^)]*\.chat-sent, \.chat-reply\) \{ animation: none; \}/);
    const src = read('features/chat/Transcript.tsx');
    expect(src).toContain("enter && (msg.role === 'user' ? 'chat-sent' : 'chat-reply')");
    expect(src).toContain('!known.current.has(item.id)');
  });

  it('glides the scroll to it over 150-170 ms, eased out, and jumps with Reduce motion on', () => {
    expect(SEND_GLIDE_MS).toBeGreaterThanOrEqual(150);
    expect(SEND_GLIDE_MS).toBeLessThanOrEqual(170);
    const src = read('features/chat/Transcript.tsx');
    expect(src).toContain('(1 - (1 - p) ** 3)');
    expect(src).toContain("matchMedia('(prefers-reduced-motion: reduce)').matches");
    expect(src).not.toContain("behavior: smooth ? 'smooth'");
  });
});
