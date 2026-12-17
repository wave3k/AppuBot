import { describe, expect, it } from 'vitest';
import { isQuietReply, renderProactivePrompt, splitProactiveReply } from './proactive';

const NOW = Date.UTC(2026, 11, 11, 14, 0);

describe('proactive wake prompt', () => {
  it('lists what is due with its ids, names what is not due yet, and asks to stay quiet unless it is worth it', () => {
    const p = renderProactivePrompt({
      now: 'Thursday 11 December 2026, 15:00',
      due: [{ id: 'loop_1', what: 'Find whether Nano Banana 3 is on Treg', why: 'to make the launch visuals', attempts: 1, createdAt: NOW - 20 * 3600_000 }],
      later: [{ id: 'loop_2', what: 'Look at the shop site' }],
      newTalk: true,
      wakesLeft: 2,
      feedback: ['not useful: "Rien de neuf sur Treg"'],
    }, NOW);
    expect(p).toContain('nobody wrote to you');
    expect(p).toContain('- [loop_1] Find whether Nano Banana 3 is on Treg (why: to make the launch visuals), noted 20 h ago, looked at 1× already');
    expect(p).toContain("don't note these again): [loop_2] Look at the shop site");
    expect(p).toContain('The chat moved on since you last woke');
    expect(p).toContain('never send, post, pay, buy, book, delete');
    expect(p).toContain('call stay_quiet and write nothing else');
    expect(p).toContain('answer exactly QUIET and nothing else');
    expect(p).toContain('(2 more wakes today.)');
    expect(p).toContain('be more selective after "not useful"):\n- not useful: "Rien de neuf sur Treg"');
    expect(p).toContain('schedule_wake');
  });

  it('leaves out what is not there', () => {
    const p = renderProactivePrompt({ now: 'x', due: [], later: [], newTalk: false, wakesLeft: 0 }, NOW);
    expect(p).not.toContain('due for a look');
    expect(p).not.toContain('Also open');
    expect(p).not.toContain('moved on');
    expect(p).toContain('This is your last wake today.');
  });
});

describe('a quiet wake', () => {
  it('reads the quiet word, an aside in parentheses and a short "nothing new" as no message', () => {
    expect(isQuietReply('QUIET')).toBe(true);
    expect(isQuietReply('quiet.')).toBe(true);
    expect(isQuietReply('')).toBe(true);
    expect(isQuietReply("(Aucune nouveauté à signaler — la connexion aux outils est coupée à l'instant, je reprendrai les boucles ouvertes au prochain réveil.)")).toBe(true);
    expect(isQuietReply('Rien de neuf pour le moment.')).toBe(true);
    expect(isQuietReply('Nothing new to report.')).toBe(true);
  });

  it('keeps a real message', () => {
    expect(isQuietReply('Hier tu cherchais Nano Banana 3 : il est sur Treg depuis ce matin (0,12 $ l’image).')).toBe(false);
    expect(isQuietReply('(Re: the invoice) VAT was charged twice, $70 too much. (Line 4.)')).toBe(false);
  });
});

describe('a wake with several findings', () => {
  it('posts each finding apart, quiet ones left out, at most three', () => {
    expect(splitProactiveReply('Nano Banana 3 is on Treg.\n---\nAlso: your Cloudflare invoice is due today.')).toEqual(['Nano Banana 3 is on Treg.', 'Also: your Cloudflare invoice is due today.']);
    expect(splitProactiveReply('A\n---\nNothing new.\n---\nB\n----\nC\n---\nD')).toEqual(['A', 'B', 'C']);
    expect(splitProactiveReply('QUIET')).toEqual([]);
  });

  it('asks it to look around when nothing is due', () => {
    const p = renderProactivePrompt({ now: 'x', due: [], later: [], newTalk: false, wakesLeft: 1, explore: true });
    expect(p).toContain('go and look');
    expect(p).toContain('a bill or a payment due');
    expect(p).toContain('A quick glance is not a look');
    expect(p).toContain('say what you actually looked at');
    expect(p).toContain('put a line with only --- between two messages');
  });

  it('hands it what a watch saw, and asks for the summary of the day', () => {
    const p = renderProactivePrompt({ now: 'x', due: [], later: [], newTalk: false, wakesLeft: 1, events: [{ id: 'watch_1', what: 'Invoice from Cloudflare', items: '  • subject: Your invoice' }], watching: [{ id: 'watch_1', what: 'Invoice from Cloudflare' }], digest: true });
    expect(p).toContain('[watch_1] Invoice from Cloudflare. New:\n  • subject: Your invoice');
    expect(p).toContain('summary of the day');
    expect(p).toContain("don't set these up again");
  });
});
