/**
 * Right-click in a text field (Electron has no menu of its own): the spelling suggestions for a word underlined in red,
 * then Cut, Copy, Paste and Select all. A selection elsewhere gets Copy. A page that draws its own menu (a chat's
 * messages, the bots' list) calls preventDefault, and this one stays away.
 */
import { Menu, app, session, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { getLocale, t } from '@appubot/chat-core';

export function editMenuTemplate(p: ContextMenuParams, wc: Pick<WebContents, 'replaceMisspelling' | 'session'>): MenuItemConstructorOptions[] {
  if (!p.isEditable) return p.selectionText.trim() ? [{ role: 'copy', label: t('main.edit.copy') }] : [];
  const spelling: MenuItemConstructorOptions[] = p.misspelledWord
    ? [
      ...(p.dictionarySuggestions.length
        ? p.dictionarySuggestions.slice(0, 5).map((word) => ({ label: word, click: () => wc.replaceMisspelling(word) }))
        : [{ label: t('main.edit.noSuggestions'), enabled: false }]),
      { label: t('main.edit.addWord'), click: () => void wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) },
      { type: 'separator' },
    ]
    : [];
  return [
    ...spelling,
    { role: 'cut', label: t('main.edit.cut'), enabled: p.editFlags.canCut },
    { role: 'copy', label: t('main.edit.copy'), enabled: p.editFlags.canCopy },
    { role: 'paste', label: t('main.edit.paste'), enabled: p.editFlags.canPaste },
    { type: 'separator' },
    { role: 'selectAll', label: t('main.edit.selectAll'), enabled: p.editFlags.canSelectAll },
  ];
}

/** The languages spelling is checked in: the app's own, the system's, and English. */
export function spellingLanguages(wanted: readonly string[], available: readonly string[]): string[] {
  const found = wanted.flatMap((w) => {
    const base = w.split('-')[0]!;
    const hit = available.includes(w) ? w : available.includes(base) ? base : available.find((a) => a.startsWith(`${base}-`));
    return hit ? [hit] : [];
  });
  return [...new Set(found)].filter((l, i, all) => all.findIndex((x) => x.split('-')[0] === l.split('-')[0]) === i);
}

export function installEditMenu(): void {
  app.on('web-contents-created', (_e, wc) => {
    wc.on('context-menu', (_event, params) => {
      const template = editMenuTemplate(params, wc);
      if (template.length) Menu.buildFromTemplate(template).popup();
    });
  });
}

/** macOS picks the language itself; elsewhere the list is ours. */
export function applySpellingLanguages(): void {
  if (process.platform === 'darwin') return;
  const s = session.defaultSession;
  const languages = spellingLanguages([getLocale(), ...app.getPreferredSystemLanguages(), 'en-US'], s.availableSpellCheckerLanguages);
  if (languages.length) s.setSpellCheckerLanguages(languages);
}
