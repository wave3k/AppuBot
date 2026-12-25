/**
 * The interface's language (desktop `lib/i18n.ts` sets it from Settings › General › Language, or the system's;
 * the phone the same): `t` gives a string of the current language, English where one isn't translated yet;
 * `tn` picks a plural form; `intlLocale()` is what every date and number formatter here is given (`format.ts`),
 * so they follow the chosen language too (undefined: the system's own habits, while the setting is Automatic).
 */
import { DEFAULT_LOCALE, type LocaleCode } from './locales';
import { en, type MessageKey } from './en';
import { checkTranslation } from './check';
import type { Dictionary } from './types';

export * from './locales';
export { en, EN_AREAS, type MessageKey } from './en';
export { checkTranslation, keysUsed, pluralForms, unknownKeys, type TranslationIssues } from './check';
export { joinAreas } from './join';
export type { AreaTranslations, Dictionary, Translation } from './types';
// every language but English (`translations.ts`, a few MB) is never imported here: each app hands what it needs to
// `addTranslations`, the desktop as a chunk of its own once a language is chosen, the phone the areas it uses

export type MessageParams = Record<string, string | number>;

let current: LocaleCode = DEFAULT_LOCALE;
/** the BCP 47 tag for `Intl`; undefined = the system's */
let intl: string | undefined;
let plurals: Intl.PluralRules | null = null;
const listeners = new Set<() => void>();

/**
 * Set the interface's language. `forIntl` says whether dates and numbers should follow it too: the apps pass false
 * while the setting is Automatic (the system already formats as the person is used to) and true for a chosen one.
 */
export function setLocale(code: LocaleCode, forIntl = true): void {
  const next = forIntl ? code : undefined;
  if (code === current && next === intl) return;
  current = code;
  intl = next;
  plurals = null;
  for (const l of listeners) l();
}

export function getLocale(): LocaleCode { return current; }

/** The locale to give `Intl` and `toLocale*String`: the chosen language, or undefined for the system's own. */
export function intlLocale(): string | undefined { return intl; }

/** Hear of every language change (the apps re-render on it). */
export function onLocaleChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * The strings `t` reads, by language, as the apps have given them (`addTranslations`). English starts with
 * chat-core's own; an app may add strings of its own to it (the phone's screens), and to every other language.
 */
const tables: Partial<Record<LocaleCode, Dictionary>> = { [DEFAULT_LOCALE]: { ...en } };

/**
 * Give `t` more strings: other languages (chat-core's `TRANSLATIONS`, or some areas of it), or an app's own strings
 * in English and the rest. A language's strings join what is already there. Until a language has any it reads in
 * English; components following `onLocaleChange` draw again once they come.
 */
export function addTranslations(more: Partial<Record<LocaleCode, Dictionary>>): void {
  for (const [code, dict] of Object.entries(more) as [LocaleCode, Dictionary | undefined][]) {
    if (dict) tables[code] = { ...tables[code], ...dict };
  }
  plurals = null;
  for (const l of listeners) l();
}

/** Whether `code`'s strings are here (English always is). */
export function hasTranslations(code: LocaleCode): boolean { return code === DEFAULT_LOCALE || !!tables[code]; }

const english = (): Dictionary => tables[DEFAULT_LOCALE]!;
const dictionary = (code: LocaleCode): Dictionary => tables[code] ?? {};

/** Fill `{name}` parameters. An unknown parameter is left as it is, so a wrong translation shows rather than hides. */
export function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** The string `key` in the current language (English when it isn't translated), with its parameters filled. */
export function t(key: MessageKey | (string & {}), params?: MessageParams): string {
  const template = dictionary(current)[key] ?? english()[key] ?? key;
  return interpolate(current === 'fr' && params ? elide(template, params) : template, params);
}

/** French elides before a name that starts with a vowel: « d’Appu », « qu’Appu » */
const elide = (template: string, params: MessageParams): string =>
  template.replace(/\b([Dd]|[Qq]u)e (?=\{(\w+)\})/g, (m, head: string, k: string) => (/^[aàâeéèêëiîïoôuûù]/i.test(String(params[k] ?? '')) ? `${head}’` : m));

/**
 * `t` for a sentence with parts that aren't plain text (a name in bold, a link): the string split around its
 * parameters, each value in its place, for the apps' `<Trans>` to draw. A parameter not given stays as `{name}`.
 */
export function tParts<V>(key: MessageKey | (string & {}), params: Record<string, V>): (string | V)[] {
  const s = dictionary(current)[key] ?? english()[key] ?? key;
  const out: (string | V)[] = [];
  let last = 0;
  for (const m of s.matchAll(/\{(\w+)\}/g)) {
    if (!(m[1]! in params)) continue;
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push(params[m[1]!]!);
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

/** A plural: `key_one` / `key_other` (and `_zero`, `_two`, `_few`, `_many` where a language has them) by `count`. */
export function tn(key: string, count: number, params?: MessageParams): string {
  plurals ??= new Intl.PluralRules(current);
  const form = plurals.select(count);
  const dict = dictionary(current);
  const pick = (d: Dictionary): string | undefined => d[`${key}_${form}`] ?? d[`${key}_other`];
  const s = pick(dict) ?? pick(english()) ?? key;
  return interpolate(s, { count, ...params });
}

/** The keys (and plural forms) of chat-core's English that `code`'s strings, as given so far, lack. */
export function missingKeys(code: LocaleCode): string[] {
  return checkTranslation(en, dictionary(code), code).missing;
}
