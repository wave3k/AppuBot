/**
 * Form cards: a bot's `ask_form` (fields the user fills in), `vault_request` (a login, card, API key or contact
 * info the user adds to the Vault right in the chat, its secrets never reaching the bot), `apps_request` (connect an
 * app, or turn one on for the bot, from the card's own buttons), `telegram_request` (a Telegram bot's token, typed in
 * on the computer), the routine cards `create_routine` / `update_routine` show (the schedule as fields the user can
 * adjust before allowing it; a change's rows) and the bot cards `create_bot` / `update_bot` show (the bot's look and
 * setup, or each change as a row, allowed or not). The fields of each AppuBot-made card, checking what was typed, and
 * the words an answered card reads back, shared by the computer and both apps.
 */
import { ENV_NAME, FORM_FILE_PREFIX, type FormChange, type FormField, type FormValue, type QuestionForm } from '@appubot/protocol';
import { en, t } from './i18n';
import { cronToSpec, SHORT_DAYS, shortDayName, specToCron, timeValue, type ScheduleSpec } from './schedule';

export type VaultFormKind = NonNullable<QuestionForm['vault']>['kind'];
export type FormValues = Record<string, FormValue>;

/** What a bot's Vault card starts filled in with (its own guesses; never a secret). */
export interface VaultFormPrefill { name?: string; site?: string; username?: string; envName?: string }

/** The fields of a Vault card for a kind: AppuBot's own, so a bot can't ask for a secret in a field of its making. */
export function vaultFormFields(kind: VaultFormKind, prefill: VaultFormPrefill = {}): FormField[] {
  const f = (id: string, label: string, type: FormField['type'], more: Partial<FormField> = {}): FormField => ({ id, label, type, required: false, options: [], ...more });
  const name = f('name', t('shared.form.vault.name'), 'text', { required: true, value: prefill.name, placeholder: 'GitHub' });
  switch (kind) {
    case 'login':
      return [
        name,
        f('site', t('shared.form.vault.site'), 'text', { value: prefill.site, placeholder: 'github.com' }),
        f('username', t('shared.form.vault.username'), 'text', { value: prefill.username }),
        f('password', t('shared.form.vault.password'), 'secret', { required: true }),
      ];
    case 'card':
      return [
        { ...name, placeholder: t('shared.form.vault.cardPlaceholder') },
        f('cardholder', t('shared.form.vault.cardholder'), 'text'),
        f('number', t('shared.form.vault.number'), 'secret', { required: true, placeholder: '1234 5678 9012 3456' }),
        f('expiry', t('shared.form.vault.expiry'), 'text', { placeholder: t('shared.form.vault.expiryPlaceholder') }),
        f('cvc', t('shared.form.vault.cvc'), 'secret', { placeholder: t('shared.form.vault.cvcPlaceholder') }),
      ];
    case 'apiKey':
      return [
        { ...name, placeholder: 'OpenAI' },
        f('envName', t('shared.form.vault.envName'), 'text', { required: true, value: prefill.envName, placeholder: 'OPENAI_API_KEY', hint: t('shared.form.vault.envNameHint') }),
        f('key', t('shared.form.vault.key'), 'secret', { required: true }),
      ];
    case 'contact':
      return [
        { ...name, placeholder: t('shared.form.vault.contactPlaceholder') },
        f('fullName', t('shared.form.vault.fullName'), 'text'),
        f('email', t('shared.form.vault.email'), 'email'),
        f('phone', t('shared.form.vault.phone'), 'phone'),
        f('company', t('shared.form.vault.company'), 'text'),
        f('address1', t('shared.form.vault.address1'), 'text'),
        f('address2', t('shared.form.vault.address2'), 'text'),
        f('city', t('shared.form.vault.city'), 'text'),
        f('region', t('shared.form.vault.region'), 'text'),
        f('postalCode', t('shared.form.vault.postalCode'), 'text'),
        f('country', t('shared.form.vault.country'), 'text'),
      ];
  }
}

/** The contact fields of a Vault card, in the Vault's own `VaultContact` names. */
export const VAULT_CONTACT_FIELDS = ['fullName', 'email', 'phone', 'company', 'address1', 'address2', 'city', 'region', 'postalCode', 'country'] as const;

const asText = (v: FormValue | undefined): string => (typeof v === 'string' ? v.trim() : '');
const isEmpty = (v: FormValue | undefined): boolean => (Array.isArray(v) ? v.length === 0 : typeof v === 'boolean' ? false : asText(v) === '');

/** What's wrong with one field's value, in a few words (undefined: fine). */
export function fieldProblem(field: FormField, value: FormValue | undefined, vault?: VaultFormKind): string | undefined {
  if (isEmpty(value)) return field.required && field.type !== 'toggle' ? t('shared.form.problem.required') : undefined;
  const text = asText(value);
  switch (field.type) {
    case 'email': if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return t('shared.form.problem.email'); break;
    case 'url': if (!/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(text)) return t('shared.form.problem.url'); break;
    case 'number': if (!Number.isFinite(Number(text.replace(/,/g, '')))) return t('shared.form.problem.number'); break;
    case 'phone': if (!/^\+?[\d\s().-]{5,}$/.test(text)) return t('shared.form.problem.phone'); break;
    case 'date': if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return t('shared.form.problem.date'); break;
    case 'time': if (!/^\d{1,2}:\d{2}$/.test(text)) return t('shared.form.problem.time'); break;
    case 'choice': if (field.options.length && !field.options.includes(text)) return t('shared.form.problem.choice'); break;
    case 'multichoice': if (!Array.isArray(value) || value.some((x) => !field.options.includes(x))) return t('shared.form.problem.multichoice'); break;
    case 'toggle': if (typeof value !== 'boolean') return t('shared.form.problem.toggle'); break;
    case 'rating': { const n = Number(text); if (!Number.isInteger(n) || n < 1 || n > ratingMax(field)) return t('shared.form.problem.rating', { max: ratingMax(field) }); break; }
    case 'code': if (!/^[A-Za-z0-9]+$/.test(text) || text.length !== codeLength(field)) return t('shared.form.problem.code', { count: codeLength(field) }); break;
    case 'file': if (!text.startsWith(FORM_FILE_PREFIX) && !/^(\/|[A-Za-z]:\\)/.test(text)) return t('shared.form.problem.file'); break;
  }
  if (vault === 'card' && field.id === 'number' && !/^\d{12,19}$/.test(text.replace(/[\s-]/g, ''))) return t('shared.form.problem.cardNumber');
  if (vault === 'card' && field.id === 'expiry' && !/^(0[1-9]|1[0-2])\/\d{2}$/.test(text)) return t('shared.form.problem.expiry');
  if (vault === 'card' && field.id === 'cvc' && !/^\d{3,4}$/.test(text)) return t('shared.form.problem.cvc');
  if (vault === 'apiKey' && field.id === 'envName' && !ENV_NAME.test(text)) return t('shared.form.problem.envName');
  return undefined;
}

/** Every field's problem, by field id (empty: the form can be sent). */
export function formProblems(form: Pick<QuestionForm, 'fields' | 'vault'>, values: FormValues): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of form.fields) {
    const p = fieldProblem(f, values[f.id], form.vault?.kind);
    if (p) out[f.id] = p;
  }
  return out;
}

/**
 * A form's values cleaned to its fields: unknown ids dropped, text trimmed, a toggle a boolean, a multichoice a list,
 * empty optional fields left out.
 */
export function cleanFormValues(fields: readonly FormField[], values: FormValues): FormValues {
  const out: FormValues = {};
  for (const f of fields) {
    const v = values[f.id];
    if (f.type === 'toggle') { out[f.id] = v === true || v === 'true' || v === 'yes'; continue; }
    if (f.type === 'multichoice') {
      const list = Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : [];
      if (list.length) out[f.id] = list.map((x) => x.trim()).filter(Boolean);
      continue;
    }
    const text = Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : (v ?? '');
    const clean = f.type === 'longtext' ? text.replace(/\s+$/, '') : text.trim();
    if (clean) out[f.id] = clean;
  }
  return out;
}

/** The values with every secret field left out (what may be kept in the chat or told to anyone). */
export function withoutSecrets(fields: readonly FormField[], values: FormValues): FormValues {
  const secret = new Set(fields.filter((f) => f.type === 'secret').map((f) => f.id));
  return Object.fromEntries(Object.entries(values).filter(([k]) => !secret.has(k)));
}

/** One value as words: a toggle Yes/No, a multichoice joined, a file by its name. */
export function formValueText(v: FormValue | undefined, field?: Pick<FormField, 'type' | 'max'>): string {
  if (v === undefined) return '';
  if (typeof v === 'boolean') return v ? t('shared.form.yes') : t('shared.form.no');
  if (Array.isArray(v)) return v.join(', ');
  if (field?.type === 'file') return fileValueName(v);
  if (field?.type === 'rating') return t('shared.form.rating', { value: v, max: ratingMax(field) });
  return v;
}

/** How many characters a one-time code field takes (6 unless the bot said otherwise; 4 to 8). */
export const codeLength = (field: Pick<FormField, 'max'>): number => Math.min(8, Math.max(4, field.max ?? 6));

/** A rating field's top mark (5 unless the bot said otherwise). */
export const ratingMax = (field: Pick<FormField, 'max'>): number => field.max ?? 5;

/** A file value's name for reading back: the last part of a path; an uploaded file's (`file:<id>:<name>`) name. */
export function fileValueName(v: string): string {
  if (v.startsWith(FORM_FILE_PREFIX)) { const i = v.indexOf(':', FORM_FILE_PREFIX.length); return i > 0 ? v.slice(i + 1) : t('shared.form.aFile'); }
  return v.split(/[\\/]/).filter(Boolean).at(-1) ?? v;
}

/** The value a device sends for a file it uploaded: its id and name, so the card reads it back without a round trip. */
export const fileValue = (id: string, name: string): string => `${FORM_FILE_PREFIX}${id}:${name}`;

/** An uploaded file value's id (`file:<id>:<name>`), or undefined for a path. */
export function fileValueId(v: string): string | undefined {
  if (!v.startsWith(FORM_FILE_PREFIX)) return undefined;
  const rest = v.slice(FORM_FILE_PREFIX.length);
  const i = rest.indexOf(':');
  return (i > 0 ? rest.slice(0, i) : rest) || undefined;
}

/** An answered form's fields read back (label and value), secrets shown as saved, empty ones left out. */
export function formAnswerRows(fields: readonly FormField[], values: FormValues): { label: string; value: string; secret: boolean }[] {
  const rows: { label: string; value: string; secret: boolean }[] = [];
  for (const f of fields) {
    if (f.type === 'secret') { if (values[f.id] !== undefined || f.required) rows.push({ label: f.label, value: '••••••••', secret: true }); continue; }
    const text = formValueText(values[f.id], f);
    if (text) rows.push({ label: f.label, value: text, secret: false });
  }
  return rows;
}

/** A form's answer in a line or a few (the question part's `answer`, what older apps and the chat's previews show). */
export function formAnswerText(fields: readonly FormField[], values: FormValues): string {
  const rows = formAnswerRows(fields, values).filter((r) => !r.secret);
  if (!rows.length) return t('shared.form.sent');
  return rows.map((r) => `${r.label}: ${r.value}`).join('\n');
}

/** The words a Vault card's answer reads back: saved, picked or declined. */
export function vaultAnswerText(how: 'saved' | 'picked', name: string): string {
  return how === 'saved' ? t('shared.form.vaultSaved', { name }) : t('shared.form.vaultChose', { name });
}

/** Whether a card is allowed or not (a routine, a bot) rather than sent or declined: its buttons and read-back say so. */
export const isAllowCard = (form: Pick<QuestionForm, 'kind'>): boolean => form.kind === 'routine' || form.kind === 'bot' || form.kind === 'goal';

/** What a form card's submit button says. */
export function formSubmitLabel(form: Pick<QuestionForm, 'kind' | 'submit'>): string {
  if (form.submit?.trim()) return form.submit.trim();
  switch (form.kind) {
    case 'vault': return t('shared.form.submit.vault');
    case 'telegram': return t('shared.form.submit.telegram');
    case 'routine': case 'bot': return t('shared.form.submit.allow');
    default: return t('shared.form.submit.send');
  }
}

/**
 * A form card's line over its title ("Ada asks", "Ada needs a login", "Ada needs Gmail", "Ada proposes a routine",
 * "Ada wants to make a new bot", "Ada wants to change Bo").
 */
export function formEyebrow(form: Pick<QuestionForm, 'kind' | 'vault' | 'app' | 'routine' | 'bot'>, botName: string, expired: boolean): string {
  // every line has a key for the card while it's open and one ending in "Past" once it has expired
  const say = (key: string, params: Record<string, string> = {}) => t(`shared.form.eyebrow.${key}${expired ? 'Past' : ''}`, { bot: botName, ...params });
  if (form.kind === 'vault' && form.vault) return say(`vault.${form.vault.kind}`);
  if (form.kind === 'app' && form.app) return say('app', { app: form.app.name });
  if (form.kind === 'telegram') return say('telegram');
  if (form.kind === 'routine') {
    const change = form.routine?.action === 'update' ? 'routineChange' : 'routine';
    return form.routine?.forBot ? say(`${change}For`, { forBot: form.routine.forBot }) : say(change);
  }
  if (form.kind === 'goal') return say('goal');
  if (form.kind === 'bot' && form.bot) {
    if (form.bot.action === 'create') return say('newBot');
    return form.bot.self ? say('changeSelf') : say('changeBot', { name: form.bot.name });
  }
  return say('asks');
}

/** What a card's Decline button says ("Don't allow" for a routine or a bot, "Decline" otherwise). */
export const formDeclineLabel = (form: Pick<QuestionForm, 'kind'>): string => (isAllowCard(form) ? t('shared.form.dontAllow') : t('shared.form.decline'));

/** What an answered card's head says when it was turned down. */
export const formDeclinedText = (form: Pick<QuestionForm, 'kind'>): string => (isAllowCard(form) ? t('shared.form.notAllowed') : t('shared.form.declined'));

/** A bot card's one field: the new bot's name, which the user may change before allowing it (an update has none). */
export const botCardFields = (name: string): FormField[] => [{ id: 'name', label: t('shared.form.bot.name'), type: 'text', required: true, options: [], value: name }];

/** The rows a new bot's card shows under its name: what it is set up as (an empty job or instructions left out). */
export function botCardSetup(bot: NonNullable<QuestionForm['bot']>): FormChange[] {
  const rows: FormChange[] = [];
  if (bot.agent) rows.push({ label: t('shared.form.bot.runsOn'), value: bot.agent, grants: false });
  if (bot.title?.trim()) rows.push({ label: t('shared.form.bot.title'), value: bot.title.trim(), grants: false });
  if (bot.model) rows.push({ label: t('shared.form.bot.model'), value: bot.model, grants: false });
  if (bot.effort) rows.push({ label: t('shared.form.bot.effort'), value: bot.effort, grants: false });
  if (bot.fast) rows.push({ label: t('shared.form.bot.fast'), value: t('shared.form.on'), grants: false });
  if (bot.mode) rows.push({ label: t('shared.form.bot.permissions'), value: bot.mode, grants: true });
  if (bot.computerUse !== undefined) rows.push({ label: t('shared.form.bot.computerUse'), value: bot.computerUse ? t('shared.form.on') : t('shared.form.off'), grants: bot.computerUse });
  if (bot.apps?.length) rows.push({ label: t('shared.form.bot.apps'), value: bot.apps.join(', '), grants: true });
  if (bot.job?.trim()) rows.push({ label: t('shared.form.bot.job'), value: bot.job.trim(), grants: false });
  if (bot.instructions?.trim()) rows.push({ label: t('shared.form.bot.instructions'), value: bot.instructions.trim(), grants: false });
  return rows;
}

/** The rows a card lays out: a new bot's setup, or a change's `changes` (was → value). */
export function formChangeRows(form: Pick<QuestionForm, 'kind' | 'bot' | 'routine'>): FormChange[] {
  if (form.kind === 'bot' && form.bot) return form.bot.action === 'create' ? [...botCardSetup(form.bot), ...form.bot.changes] : form.bot.changes;
  if (form.kind === 'routine' && form.routine) return form.routine.changes;
  return [];
}

/** The line under an allowed or refused bot card. */
export function botCardDoneText(bot: NonNullable<QuestionForm['bot']>, declined: boolean): string {
  if (declined) return bot.action === 'create' ? t('shared.form.bot.notMade') : bot.self ? t('shared.form.bot.selfUnchanged') : t('shared.form.bot.unchanged', { name: bot.name });
  return bot.action === 'create' ? t('shared.form.bot.made', { name: bot.name }) : bot.self ? t('shared.form.bot.selfChanged') : t('shared.form.bot.changed', { name: bot.name });
}

/* ------------------------------------------------------------------ app cards */

/** Where an app card stands: computed live by the apps from the Composio status, the connections and the bot. */
export type AppCardState = 'sign-in' | 'connect' | 'turn-on' | 'ready';

export function appCardState(live: { signedIn: boolean; connected: boolean; on: boolean }): AppCardState {
  if (!live.signedIn) return 'sign-in';
  if (!live.connected) return 'connect';
  return live.on ? 'ready' : 'turn-on';
}

/** An app card's button and the line under it, per state. */
export function appCardText(state: AppCardState, appName: string, botName: string): { button: string; line: string } {
  switch (state) {
    case 'sign-in': return { button: t('shared.form.app.signIn'), line: t('shared.form.app.signInLine', { app: appName }) };
    case 'connect': return { button: t('shared.form.app.connect', { app: appName }), line: t('shared.form.app.connectLine', { app: appName, bot: botName }) };
    case 'turn-on': return { button: t('shared.form.app.turnOn', { bot: botName }), line: t('shared.form.app.turnOnLine', { app: appName, bot: botName }) };
    case 'ready': return { button: t('shared.form.app.connected'), line: t('shared.form.app.readyLine', { app: appName, bot: botName }) };
  }
}

/* ------------------------------------------------------------- Telegram cards */

/** The one field of a Telegram card: the token, a secret typed in on the computer (never a phone, never the bot). */
export const telegramFormFields = (): FormField[] => [
  { id: 'token', label: t('shared.form.telegram.token'), type: 'secret', required: true, options: [], placeholder: '123456789:AAH…', hint: t('shared.form.telegram.tokenHint') },
];
/** `telegramFormFields()` in English (kept for older callers; the function follows the interface's language). */
export const TELEGRAM_FORM_FIELDS: FormField[] = [
  { id: 'token', label: 'Bot token', type: 'secret', required: true, options: [], placeholder: '123456789:AAH…', hint: 'From @BotFather on Telegram.' },
];

/** How to get a token, for the card's steps. */
export const telegramCardSteps = (): string[] => [t('shared.form.telegram.step1'), t('shared.form.telegram.step2'), t('shared.form.telegram.step3')];

/* -------------------------------------------------------------- routine cards */

type RepeatKind = 'hourly' | 'daily' | 'weekdays' | 'days' | 'monthly';
const REPEAT_KINDS: RepeatKind[] = ['hourly', 'daily', 'weekdays', 'days', 'monthly'];
const WEEK_FROM_MONDAY = [1, 2, 3, 4, 5, 6, 0] as const;
/** A routine card's choices are their words, so they're read back by the words in the interface's language or English. */
const repeatWords = (k: RepeatKind) => t(`shared.form.routine.repeat.${k}`);
const resultWords = (k: 'notify' | 'thread') => t(`shared.form.routine.results.${k}`);
const englishWords = (key: string) => (en as Record<string, string>)[key];
const isWords = (text: string, key: string) => text === t(key) || text === englishWords(key);
const dayOf = (text: string) => { const d = WEEK_FROM_MONDAY.find((x) => shortDayName(x) === text); return d ?? SHORT_DAYS.indexOf(text as (typeof SHORT_DAYS)[number]); };

/**
 * The fields of a routine card from the schedule the bot proposed (a cron the editor can't express keeps its cron in
 * an Advanced field), prefilled, so the user adjusts the time or days before allowing it.
 */
export function routineFormFields(o: { name: string; schedule: string; deliverTo: 'notify' | 'thread' }): FormField[] {
  const spec = cronToSpec(o.schedule);
  const f = (id: string, label: string, type: FormField['type'], more: Partial<FormField> = {}): FormField => ({ id, label, type, required: false, options: [], ...more });
  const fields: FormField[] = [f('name', t('shared.form.routine.name'), 'text', { required: true, value: o.name })];
  if (spec.kind === 'custom') {
    fields.push(f('cron', t('shared.form.routine.cron'), 'text', { required: true, value: spec.cron, hint: t('shared.form.routine.cronHint') }));
  } else {
    fields.push(f('repeat', t('shared.form.routine.repeat'), 'choice', { required: true, options: REPEAT_KINDS.map(repeatWords), value: repeatWords(spec.kind) }));
    if (spec.kind === 'hourly') fields.push(f('minute', t('shared.form.routine.atMinute'), 'number', { required: true, value: String(spec.minute), hint: t('shared.form.routine.minuteRange') }));
    else fields.push(f('time', t('shared.form.routine.at'), 'time', { required: true, value: timeValue(spec.hour, spec.minute) }));
    const days = spec.kind === 'days' ? spec.days : spec.kind === 'weekdays' ? [1, 2, 3, 4, 5] : [];
    fields.push(f('days', t('shared.form.routine.on'), 'multichoice', { options: WEEK_FROM_MONDAY.map(shortDayName), value: days.map(shortDayName).join(','), hint: t('shared.form.routine.daysHint') }));
    fields.push(f('day', t('shared.form.routine.day'), 'number', { value: spec.kind === 'monthly' ? String(spec.day) : undefined, hint: t('shared.form.routine.dayHint') }));
  }
  fields.push(f('results', t('shared.form.routine.results'), 'choice', { required: true, options: [resultWords('notify'), resultWords('thread')], value: resultWords(o.deliverTo) }));
  return fields;
}

/**
 * A routine card built on another computer (a VPS answering in English) shown in this interface's own words: the
 * labels and hints, and the choices (a day or a repeat reads in the person's language). `routineAnswerForComputer`
 * turns the answer back into English words, which every computer reads.
 */
export function localizeRoutineFields(fields: readonly FormField[]): FormField[] {
  const label: Record<string, [string, string?]> = {
    name: ['shared.form.routine.name'], cron: ['shared.form.routine.cron', 'shared.form.routine.cronHint'],
    repeat: ['shared.form.routine.repeat'], minute: ['shared.form.routine.atMinute', 'shared.form.routine.minuteRange'],
    time: ['shared.form.routine.at'], days: ['shared.form.routine.on', 'shared.form.routine.daysHint'],
    day: ['shared.form.routine.day', 'shared.form.routine.dayHint'], results: ['shared.form.routine.results'],
  };
  const kindOf = (text: string | undefined) => REPEAT_KINDS.find((k) => !!text && isWords(text, `shared.form.routine.repeat.${k}`));
  return fields.map((f) => {
    const keys = label[f.id];
    if (!keys) return f;
    const out: FormField = { ...f, label: t(keys[0]), ...(keys[1] && f.hint ? { hint: t(keys[1]) } : {}) };
    if (f.id === 'repeat') {
      const kind = kindOf(f.value);
      out.options = REPEAT_KINDS.map(repeatWords);
      if (kind) out.value = repeatWords(kind);
    } else if (f.id === 'results') {
      const thread = isWords(f.value ?? '', 'shared.form.routine.results.thread');
      out.options = [resultWords('notify'), resultWords('thread')];
      if (f.value) out.value = resultWords(thread ? 'thread' : 'notify');
    } else if (f.id === 'days') {
      out.options = WEEK_FROM_MONDAY.map(shortDayName);
      if (f.value) out.value = f.value.split(',').map((x) => dayOf(x.trim())).filter((d) => d >= 0).map(shortDayName).join(',');
    }
    return out;
  });
}

/** A routine card's answer in English words (`localizeRoutineFields` shows them in the interface's own). */
export function routineAnswerForComputer(values: FormValues): FormValues {
  const out: FormValues = { ...values };
  const repeat = typeof values.repeat === 'string' ? values.repeat : '';
  const kind = REPEAT_KINDS.find((k) => isWords(repeat, `shared.form.routine.repeat.${k}`));
  if (kind) out.repeat = englishWords(`shared.form.routine.repeat.${kind}`) ?? repeat;
  if (typeof values.results === 'string') {
    const thread = isWords(values.results, 'shared.form.routine.results.thread');
    out.results = englishWords(`shared.form.routine.results.${thread ? 'thread' : 'notify'}`) ?? values.results;
  }
  if (Array.isArray(values.days)) out.days = values.days.map((x) => { const d = dayOf(x); return d >= 0 ? SHORT_DAYS[d] ?? x : x; });
  return out;
}

/** A routine card's answer read as a schedule (`problems` by field id when it can't be). */
export function routineFormSpec(values: FormValues): { spec: ScheduleSpec; deliverTo: 'notify' | 'thread'; name: string } | { problems: Record<string, string> } {
  const text = (id: string) => (typeof values[id] === 'string' ? (values[id] as string).trim() : '');
  const problems: Record<string, string> = {};
  const name = text('name');
  if (!name) problems.name = t('shared.form.problem.required');
  const deliverTo = isWords(text('results'), 'shared.form.routine.results.thread') ? 'thread' : 'notify';
  let spec: ScheduleSpec | undefined;
  if (text('cron')) spec = { kind: 'custom', cron: text('cron') };
  else {
    const repeat = text('repeat');
    const kind = REPEAT_KINDS.find((k) => isWords(repeat, `shared.form.routine.repeat.${k}`));
    if (!kind) problems.repeat = t('shared.form.problem.choice');
    const tm = /^(\d{1,2}):(\d{2})$/.exec(text('time'));
    const hour = tm ? Number(tm[1]) : NaN, minute = tm ? Number(tm[2]) : NaN;
    if (kind === 'hourly') {
      const m = Number(text('minute'));
      if (!Number.isInteger(m) || m < 0 || m > 59) problems.minute = t('shared.form.routine.minuteRange'); else spec = { kind, minute: m };
    } else if (kind) {
      if (!tm || hour > 23 || minute > 59) problems.time = t('shared.form.problem.time');
      else if (kind === 'days') {
        const picked = Array.isArray(values.days) ? values.days : [];
        const days = picked.map(dayOf).filter((d) => d >= 0);
        if (!days.length) problems.days = t('shared.form.routine.pickDays'); else spec = { kind, days, hour, minute };
      } else if (kind === 'monthly') {
        const day = Number(text('day'));
        if (!Number.isInteger(day) || day < 1 || day > 31) problems.day = t('shared.form.routine.dayRange'); else spec = { kind, day, hour, minute };
      } else spec = { kind, hour, minute };
    }
  }
  if (Object.keys(problems).length || !spec) return { problems: Object.keys(problems).length ? problems : { repeat: t('shared.form.problem.choice') } };
  return { spec, deliverTo, name };
}

/** A routine card's schedule back as cron. */
export const routineFormCron = (spec: ScheduleSpec): string => specToCron(spec);

/** The values a form starts with: what the bot filled in (never a secret), toggles off, multichoices empty. */
export function initialFormValues(fields: readonly FormField[]): FormValues {
  const out: FormValues = {};
  for (const f of fields) {
    if (f.type === 'toggle') out[f.id] = f.value === 'true' || f.value === 'yes';
    else if (f.type === 'multichoice') out[f.id] = f.value ? f.value.split(',').map((s) => s.trim()).filter((s) => f.options.includes(s)) : [];
    else if (f.type !== 'secret' && f.value) out[f.id] = f.value;
  }
  return out;
}

/**
 * A form card's title: the question, or for a Vault card the item's name (its question, "Ada needs a login: “GitHub”",
 * is a sentence for notifications and older apps; the card's line above already says who needs what).
 */
export function formTitle(part: { question: string; form?: Pick<QuestionForm, 'kind' | 'fields' | 'app' | 'bot'> }): string {
  if (part.form?.kind === 'app' && part.form.app) return part.form.app.name;
  if (part.form?.kind === 'telegram') return t('shared.form.telegram.title');
  if (part.form?.kind === 'bot' && part.form.bot) return part.form.fields.find((f) => f.id === 'name')?.value?.trim() || part.form.bot.name;
  if (part.form?.kind === 'routine') return part.form.fields.find((f) => f.id === 'name')?.value?.trim() || part.question;
  if (part.form?.kind !== 'vault') return part.question;
  const name = part.form.fields.find((f) => f.id === 'name')?.value?.trim();
  return name ? t('shared.tool.quoted', { text: name }) : part.question;
}
