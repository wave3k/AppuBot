import { describe, expect, it } from 'vitest';
import { renderProactivePrompt } from './proactive';

const NOW = Date.UTC(2026, 11, 11, 14, 0);

describe('proactive wake prompt', () => {
  it('lists what is due with its ids, names what is not due yet, and asks to stay quiet unless it is worth it', () => {
    const p = renderProactivePrompt({
      now: 'Thursday 11 December 2026, 15:00',
      due: [{ id: 'loop_1', what: 'Find whether Nano Banana 3 is on Treg', why: 'to make the launch visuals', attempts: 1, createdAt: NOW - 20 * 3600_000 }],
      later: [{ id: 'loop_2', what: 'Look at the shop site' }],
      newTalk: true,
      wakesLeft: 2,
    }, NOW);
    expect(p).toContain('nobody wrote to you');
    expect(p).toContain('- [loop_1] Find whether Nano Banana 3 is on Treg (why: to make the launch visuals), noted 20 h ago, looked at 1× already');
    expect(p).toContain("don't note these again): [loop_2] Look at the shop site");
    expect(p).toContain('The chat moved on since you last woke');
    expect(p).toContain('never send, post, pay, buy, book, delete');
    expect(p).toContain('call stay_quiet with the reason and write nothing at all');
    expect(p).toContain('(2 more wakes today.)');
  });

  it('leaves out what is not there', () => {
    const p = renderProactivePrompt({ now: 'x', due: [], later: [], newTalk: false, wakesLeft: 0 }, NOW);
    expect(p).not.toContain('due for a look');
    expect(p).not.toContain('Also open');
    expect(p).not.toContain('moved on');
    expect(p).toContain('This is your last wake today.');
  });
});
