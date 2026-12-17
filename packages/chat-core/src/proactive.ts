/**
 * What a proactive bot is told when it wakes by itself (2026-12-11, protocol proactive.ts): nobody wrote to it; here is
 * what was left open with the person and what happened since it last woke; do what can be undone, and write only when
 * it is worth the person's time, else stay quiet. Pure, so it can be tested apart from the core.
 */
import type { OpenLoop } from '@appubot/protocol';

export interface ProactiveWakeInput {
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
  /** nothing due and no talk since: it looks around by itself for something worth telling */
  explore?: boolean;
  /** what the person said of its last messages of its own accord ("not useful: …"), newest first */
  feedback?: string[];
  /** watches that saw something new (phase 3): what each watches for, and what is new, as AppuBot read it */
  events?: { id: string; what: string; why?: string; items: string }[];
  /** its summary of the day, at the hour the person set */
  digest?: boolean;
  /** its watches still on (named, so it doesn't set them up again) */
  watching?: { id: string; what: string }[];
  /** when the person is usually about and when they last wrote, so the bot can judge what is worth saying now */
  about?: string;
}

const ago = (t: number, now = Date.now()): string => {
  const h = Math.round((now - t) / 3600_000);
  return h < 1 ? 'under an hour ago' : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};

export function renderProactivePrompt(w: ProactiveWakeInput, now = Date.now()): string {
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
  if (w.events?.length) {
    lines.push('Something you watch has news (AppuBot checked it for you; what is new is below):');
    for (const e of w.events) lines.push(`- [${e.id}] ${e.what}${e.why ? ` (why: ${e.why})` : ''}. New:\n${e.items}`);
    lines.push('Look at what is new and tell the person only what matters to them, with what it means (an amount, a date, what to do). A watch that no longer matters: stop_watch.');
    lines.push('');
  }
  if (w.digest) {
    lines.push('It is the hour of your summary of the day for the person. Gather in one short message: what you followed for them and where it stands, what is coming (today and tomorrow: meetings, deadlines, bills, deliveries, replies expected), and what needs them, most important first. Read their mail and calendar if you have them. Write it even if it is short; stay quiet only if there is truly nothing at all. One message, no --- splits.');
    lines.push('');
  }
  if (w.watching?.length) {
    lines.push(`Your watches (AppuBot checks them; don't set these up again): ${w.watching.map((x) => `[${x.id}] ${x.what}`).join('; ')}`);
    lines.push('');
  }
  if (w.about) {
    lines.push(`About the person: ${w.about}`);
    lines.push('');
  }
  if (w.explore) {
    lines.push(
      'Nothing is due and the chat hasn\'t moved. This is your chance to be useful before they ask: go and look, with the tools you have, reading only. A quick glance is not a look: go through what you can reach before you decide there is nothing.',
      '- Their mail: unread or unanswered messages, a bill or a payment due, someone waiting for their answer, a delivery, a refusal or an error notice.',
      '- Their calendar today and tomorrow, and anything coming that needs preparing (a meeting, a deadline, a launch, a trip).',
      '- What they work on with you: re-read the last stretch of this chat and your open loops. Is something stuck, broken, left half done, or promised and not delivered (a post that did not go out, a check that errored, a question left unanswered)? Retry what can safely be retried, and say what still blocks it.',
      '- Your other apps and files: anything new since your last wake that touches what they care about (prices, a competitor, a mention, a new issue, a result you were waiting for).',
      '- Ideas: from what you know of their projects, one concrete next step or opportunity they have not asked for, if it is really good (not filler).',
      'Don\'t make things up: only what you actually saw. But do not stop at the first empty place: if the mail has nothing, check the calendar; if both are empty, check your own work and chat. You have all the time you need.',
    );
    lines.push('');
  }
  if (w.feedback?.length) {
    lines.push('What the person said of your last messages of your own accord (keep to what they found useful, and be more selective after "not useful"):');
    for (const f of w.feedback) lines.push(`- ${f}`);
    lines.push('');
  }
  lines.push(
    'What to do now:',
    '1. Pick what is worth doing now, at most two things. Do them yourself: search, read, open the site, check again, prepare a draft. Only what can be undone: never send, post, pay, buy, book, delete or change anything outside your folder; if something like that is the next step, prepare it and ask.',
    '2. Keep your open loops current: close_open_loop for each one that is settled (done, with what you found; or dropped, when it no longer matters), note_open_loop for something new left open, schedule_wake when something is worth a look at a set time (a launch tomorrow at 9, a reply expected tonight), watch_app when something should be noticed as soon as it arrives (a reply from someone, an invoice, an event added): AppuBot checks it for you and wakes you only when there is something new.',
    '3. Then decide. If you found something the person would be glad to hear now (the answer they wanted, a real problem, something that changed), write it to them as one short message: start with what it follows up on ("Yesterday you were looking for…"), then what you found and what it means for them, then at most one question. If not (nothing new, only small progress, not sure yet, your tools are not working), call stay_quiet and write nothing else; its reason is for the person\'s Journal, so say what you actually looked at and what you found ("read mail: 3 new, none needs them; calendar clear until Friday; Hush post still blocked by the 403"), never just "nothing". If stay_quiet isn\'t there, answer exactly QUIET and nothing else.',
    'On the way, if you come across something else they would want to know (a bill due, someone waiting on them, a meeting moved), tell that too.',
    'Each finding is its own short message: put a line with only --- between two messages, at most 3, the most important first (the second can start "Also…").',
    'Write to the person only when it is worth their attention: an empty ping costs it, and so does a bot that never says anything. Never write just to say you checked and found nothing.',
    w.wakesLeft > 0 ? `(${w.wakesLeft} more wake${w.wakesLeft === 1 ? '' : 's'} today.)` : '(This is your last wake today.)',
  );
  return lines.join('\n');
}

/** the word a wake answers with when it can't call stay_quiet: nothing reaches the person */
export const PROACTIVE_QUIET_WORD = 'QUIET';

/** "nothing new" in a few languages: a short reply saying only that is a quiet wake, not a message */
const NOTHING_NEW = /\b(nothing (new|to report)|no news|no update)|aucune? (nouveaut|nouvelle|mise à jour)|rien (de neuf|de nouveau|à signaler)|nada (nuevo|que reportar)|sin novedades|nichts neues|keine neuigkeiten|niente di nuovo|nessuna novit|nada de novo|sem novidades/i;

/**
 * Whether what a wake wrote is no message at all (2026-12-11: a bot whose tools were down wrote "(Nothing new to
 * report…)" instead of calling stay_quiet): the quiet word, a reply all in parentheses (an aside, not a message), or a
 * short one that says only that there is nothing new.
 */
export function isQuietReply(text: string): boolean {
  const s = text.trim();
  if (!s) return true;
  if (s.replace(/[^A-Za-z]/g, '').toUpperCase() === PROACTIVE_QUIET_WORD) return true;
  if (/^\(.*\)$/s.test(s) && !s.slice(1, -1).includes(')')) return true;
  return s.length < 280 && NOTHING_NEW.test(s);
}

/**
 * A wake's reply as the messages it posts: its findings split on lines of only `---`, each one that is a message
 * (`isQuietReply` drops the rest), at most `max`, in order.
 */
export function splitProactiveReply(text: string, max = 3): string[] {
  return text.split(/^\s*-{3,}\s*$/m).map((x) => x.trim()).filter((x) => x && !isQuietReply(x)).slice(0, max);
}

/** What a proactive bot is told in its chats, so its open loops are there when it wakes (bots.ts system prompt). */
export const PROACTIVE_BOT_NOTE = 'You are proactive: AppuBot wakes you by yourself after a quiet spell to follow up on what was left open with the person. When something is left open in a chat (a question you couldn\'t answer yet, something not available yet, a site or a name they mentioned without details, a check you promised), note it with note_open_loop (what, why it matters to them, when to look again). Close one with close_open_loop when it is settled. When the person wants to know as soon as something arrives (a reply, an invoice, a new event, a price), set up watch_app on one of their apps\' read tools: AppuBot runs it every so often without you and wakes you only when there is something new. Don\'t note routine things, or what is done in this turn. Your wakes, loops and watches show on the Journal page.';
