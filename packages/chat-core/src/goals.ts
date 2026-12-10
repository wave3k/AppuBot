/**
 * Goals (protocol `GoalSchema`): a bot works toward one on its own in a thread, turn after turn, until it says it's
 * done or stuck (`finish_goal`), or its turns or time run out. The words of its card, the prompt that sends it on
 * after each turn, and the line the apps show above the composer.
 */
import { GOAL_TURNS_DEFAULT, type FormField, type Goal } from '@appubot/protocol';

/** What a goal's budget counts: a bot's turns in its chat, or the bots' messages in a group. */
export type GoalUnit = 'turns' | 'messages';
import { formatDuration } from './format';
import { t, tn } from './i18n';

/** A goal card's fields: the objective (the user may sharpen it) and how many turns it may take. */
export function goalCardFields(objective: string, maxTurns = GOAL_TURNS_DEFAULT, unit: GoalUnit = 'turns'): FormField[] {
  return [
    { id: 'objective', label: t('shared.goal.field.goal'), type: 'longtext', required: true, options: [], value: objective },
    { id: 'turns', label: unit === 'messages' ? t('shared.goal.field.messages') : t('shared.goal.field.turns'), type: 'number', required: true, options: [], value: String(maxTurns), placeholder: String(maxTurns) },
  ];
}

/**
 * What the bot is told after each turn while its goal is on (a hidden prompt: it never shows as a message). Turn
 * numbers count from 1.
 */
export function goalPrompt(goal: Pick<Goal, 'objective' | 'turns' | 'maxTurns'> & Partial<Pick<Goal, 'checkpoint'>>): string {
  const next = goal.turns + 1;
  const left = goal.maxTurns - goal.turns;
  const cp = goal.checkpoint;
  return [
    `(Goal, turn ${next} of ${goal.maxTurns}: nobody wrote this, AppuBot sends it after each of your turns while the goal is on.)`,
    `Keep working toward the goal: ${goal.objective}`,
    cp ? `Where you left off (saved ${new Date(cp.at).toISOString().slice(0, 16).replace('T', ' ')} UTC):\n- Done: ${cp.done}\n- Next: ${cp.next}${cp.decisions ? `\n- Decided: ${cp.decisions}` : ''}\nCarry on from there; don't redo what is done.` : '',
    'Do the next step yourself; say what you did in a line or two. Keep your checklist current with set_plan, and after each real milestone call save_progress (notify=true when the user would want to hear of it).',
    'Go on by yourself with anything that can be undone; ask the user only for what can\'t (sending, paying, deleting, posting) or what only they know, in one question with every point at once, and carry on with the other parts meanwhile.',
    'When the goal is achieved, call finish_goal with status "done" and a short note of what you did and what shows it (files, links, results).',
    'If you can\'t go on without the user (a decision, a login, something only they have), call finish_goal with status "blocked" and say exactly what you need.',
    left <= 2 ? `Only ${left} turn${left === 1 ? '' : 's'} left: wrap up, or finish as blocked with what remains.` : '',
  ].filter(Boolean).join('\n');
}

/** The goal bar's status line: "Turn 3 of 20 · 4m", "Done", "Paused · out of turns"… */
export function goalStatusLine(goal: Goal, now: number, unit: GoalUnit = 'turns'): string {
  const ran = formatDuration(Math.max(0, (goal.status === 'active' ? now : goal.updatedAt) - goal.startedAt));
  const count = tn(unit === 'messages' ? 'shared.goal.messages' : 'shared.goal.turns', goal.turns);
  switch (goal.status) {
    case 'active': return unit === 'messages' ? t('shared.goal.activeMessages', { count: goal.turns, max: goal.maxTurns, time: ran }) : t('shared.goal.activeTurns', { turn: Math.min(goal.turns + 1, goal.maxTurns), max: goal.maxTurns, time: ran });
    case 'paused': return goal.note ? t('shared.goal.pausedNote', { count, note: goal.note }) : t('shared.goal.paused', { count });
    case 'done': return t('shared.goal.done', { count, time: ran });
    case 'blocked': return t('shared.goal.blocked');
    case 'stopped': return t('shared.goal.stopped');
  }
}
