import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ Menu: {}, app: {}, session: {} }));

const { editMenuTemplate, spellingLanguages } = await import('./editMenu');

const params = (p: Record<string, unknown>) => ({
  isEditable: true, selectionText: '', misspelledWord: '', dictionarySuggestions: [] as string[],
  editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true }, ...p,
}) as never;

describe('right-click menu', () => {
  const wc = { replaceMisspelling: vi.fn(), session: {} as never };

  it('offers paste in a text field, and the spelling of a word underlined in red first', () => {
    expect(editMenuTemplate(params({}), wc).map((i) => i.role ?? i.type)).toEqual(['cut', 'copy', 'paste', 'separator', 'selectAll']);
    const menu = editMenuTemplate(params({ misspelledWord: 'bonjuor', dictionarySuggestions: ['bonjour'] }), wc);
    expect(menu[0]!.label).toBe('bonjour');
    (menu[0]!.click as () => void)();
    expect(wc.replaceMisspelling).toHaveBeenCalledWith('bonjour');
  });

  it('offers only copy for words selected elsewhere, and nothing for none', () => {
    expect(editMenuTemplate(params({ isEditable: false, selectionText: 'hi' }), wc).map((i) => i.role)).toEqual(['copy']);
    expect(editMenuTemplate(params({ isEditable: false }), wc)).toEqual([]);
  });

  it('checks spelling in the app’s language and the system’s, one variety each', () => {
    expect(spellingLanguages(['fr', 'en-US', 'en-US', 'zz'], ['en-GB', 'en-US', 'fr'])).toEqual(['fr', 'en-US']);
  });
});
