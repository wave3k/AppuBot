/**
 * What a proactive bot is told when it wakes by itself (2026-12-11, protocol proactive.ts): nobody wrote to it; here is
 * what was left open with the person and what happened since it last woke; do what can be undone, and write only when
 * it is worth the person's time, else stay quiet. Pure, so it can be tested apart from the core.
 */
import type { OpenLoop } from '@appubot/protocol';

export interface ProactiveWake {
  /** the computer's time now, as the bot should read it ("Thursday 11 December 2026, 14:05") */
  now: string;
  /** open loops due for a look, oldest first */
  due: Pick<OpenLoop, 'id' | 'what' | 'why' | 'attempts' | 'createdAt'>[];
  /** open loops not due yet (named, so the bot doesn't note them again) */
  later: Pick<OpenLoop, 'id' | 'what'>[];
  /** the chat moved on since the bot's last wake (the person wrote since): worth reading back for something left open */
  newTalk: boolean;
  /** wakes left today after this one */
  wakesLeft: number;
}

const ago = (t: number, now = Date.now()): string => {
  const h = Math.round((now - t) / 3600_000);
  return h < 1 ? 'under an hour ago' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};

export function renderProactivePrompt(w: ProactiveWake, now = Date.now()): string {
  const lines = [
    `(Proactive wake, ${w.now}: nobody wrote to you. AppuBot woke you because the person turned you proactive: you may come back to them by yourself when you have something worth their time.)`,
    '',
  ];
  if (w.due.length) {
    lines.push('Left open with the person, due for a look now:');
    for (const l of w.due) lines.push(`- [${l.id}] ${l.what}${l.why ? ` (why: ${l.why})` : ''}, noted ${ago(l.createdAt, now)}${l.attempts ? `, looked at ${l.attempts}× already` : ''}`);
    lines.push('');
  }
  if (w.later.length) {
    lines.push(`Also open, not due yet (don't note these again): ${w.later.map((l) => `[${l.id}] ${l.what}`).join('; ')}`);
    lines.push('');
  }
  if (w.newTalk) {
    lines.push('The chat moved on since you last woke: read back over what the person said since, for anything they wanted and didn\'t get (a question left without an answer, something you couldn\'t find then, a site or a name they mentioned without details, something you said you would check).');
    lines.push('');
  }
  lines.push(
    'What to do now:',
    '1. Pick what is worth doing now, at most two things. Do them yourself: search, read, open the site, check again, prepare a draft. Only what can be undone: never send, post, pay, buy, book, delete or change anything outside your folder; if something like that is the next step, prepare it and ask.',
    '2. Keep your open loops current: close_open_loop for each one that is settled (done, with what you found; or dropped, when it no longer matters), note_open_loop for something new left open.',
    '3. Then decide. If you found something the person would be glad to hear now (the answer they wanted, a real problem, something that changed), write it to them as one short message: start with what it follows up on ("Yesterday you were looking for…"), then what you found and what it means for them, then at most one question. If not (nothing new, only small progress, not sure yet), call stay_quiet with the reason and write nothing at all.',
    'Most wakes should end in stay_quiet: an empty ping costs the person their attention. Never write to say you checked and found nothing.',
    w.wakesLeft > 0 ? `(${w.wakesLeft} more wake${w.wakesLeft === 1 ? '' : 's'} today.)` : '(This is your last wake today.)',
  );
  return lines.join('\n');
}

/** What a proactive bot is told in its chats, so its open loops are there when it wakes (bots.ts system prompt). */
export const PROACTIVE_BOT_NOTE = 'You are proactive: AppuBot wakes you by yourself after a quiet spell to follow up on what was left open with the person. When something is left open in a chat (a question you couldn\'t answer yet, something not available yet, a site or a name they mentioned without details, a check you promised), note it with note_open_loop (what, why it matters to them, when to look again). Close one with close_open_loop when it is settled. Don\'t note routine things, or what is done in this turn.';
