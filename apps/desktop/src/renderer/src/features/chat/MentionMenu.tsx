// The composer's @ menu, at the @ being typed (like Slack's or Discord's): in a bot's chat the user's other bots, to
// hand one a task (chat-core handoff.ts), and the connected apps, to point the bot at one (2026-12-05); in a group room its members and @everyone, who answer the message. Rows as a
// group's + menu has them ("Ask Ada"); more letters filter it, ↑↓ move, Enter or Tab puts "@Name " in, Esc closes it.
// A popover (lib/motion.ts): a 150ms fade from 98%.
import { memo } from 'react';
import type { AppToolkit, Bot, LibraryItem } from '@appubot/protocol';
import { AppLogo } from '../apps/AppRow';
import { FileText, ImageIcon, Users } from '../../components/ui/icons';
import { BotAvatar, Icon, MENU_ITEM, ROW_ON, ROW_PRESS, cn } from '../../components/ui';
import { useT } from '../../lib/i18n';

/** one row: a bot, everyone in a group room, a connected app, or a file of the Library to attach (2026-12-13) */
export type MentionItem = { kind: 'bot'; bot: Bot } | { kind: 'everyone' } | { kind: 'app'; app: AppToolkit } | { kind: 'file'; file: LibraryItem };

export const mentionName = (it: MentionItem): string => (it.kind === 'bot' ? it.bot.name : it.kind === 'app' ? it.app.name.replace(/\s+/g, '') : it.kind === 'file' ? it.file.name : 'everyone');

/** the Library's files whose name holds what was typed after @ (accents and case aside): those that start with it first */
export function fileChoices(files: readonly LibraryItem[], query: string, max = 6): LibraryItem[] {
  const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const q = fold(query);
  if (!q) return files.slice(0, Math.min(max, 4));
  const named = files.map((f) => ({ f, n: fold(f.name) }));
  const starts = named.filter((x) => x.n.startsWith(q));
  const holds = named.filter((x) => !x.n.startsWith(q) && (x.n.includes(q) || x.n.replace(/[\s_.-]+/g, '').includes(q.replace(/[\s_.-]+/g, ''))));
  return [...starts, ...holds].slice(0, max).map((x) => x.f);
}

/** The choices for what was typed after @, floating over the @ itself (`at`: from the composer's left and bottom). */
export const MentionMenu = memo(function MentionMenu({ items, active, at, onPick, onHover }: { items: MentionItem[]; active: number; at: { left: number; bottom: number }; onPick: (it: MentionItem) => void; onHover: (i: number) => void }) {
  const t = useT();
  if (!items.length) return null;
  return (
    <div
      role="listbox"
      aria-label={t('chat.mention.label')}
      style={{ left: at.left, bottom: at.bottom }}
      className="glass-popover absolute z-20 max-h-[min(318px,50vh)] w-max max-w-[340px] min-w-[200px] overflow-y-auto overscroll-contain rounded-pop p-1.5"
    >
      {items.map((it, i) => (
        <button
          key={it.kind === 'bot' ? it.bot.id : it.kind === 'app' ? `app:${it.app.slug}` : it.kind === 'file' ? `file:${it.file.id}` : 'everyone'}
          type="button"
          role="option"
          aria-selected={i === active}
          ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
          onMouseEnter={() => onHover(i)}
          onMouseDown={(e) => { e.preventDefault(); onPick(it); }}
          className={cn(MENU_ITEM, 'text-fg', ROW_PRESS, i === active && ROW_ON)}
        >
          {it.kind === 'bot' ? <BotAvatar bot={it.bot} size={16} still /> : it.kind === 'app' ? <AppLogo toolkit={it.app} size={16} /> : it.kind === 'file' ? <Icon icon={it.file.mimeType.startsWith('image/') ? ImageIcon : FileText} size={16} className="text-muted" /> : <Icon icon={Users} size={16} className="text-muted" />}
          <span className="flex-1 truncate">{it.kind === 'bot' ? t('chat.mention.ask', { name: it.bot.name }) : it.kind === 'app' ? it.app.name : it.kind === 'file' ? it.file.name : t('chat.mention.askEveryone')}</span>
          {it.kind === 'app' ? <span className="shrink-0 text-note text-muted">{t('chat.mention.app')}</span> : it.kind === 'file' ? <span className="shrink-0 text-note text-muted">{t('chat.mention.file')}</span> : null}
        </button>
      ))}
    </div>
  );
});

/** CSS a textarea's text lays out by, copied onto its mirror so the caret falls where it does there */
const MIRRORED = ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'tabSize'] as const;

/**
 * Where character `index` of a textarea sits, from the textarea's own top left (its scroll taken off): a hidden copy of
 * the text up to it, laid out the same, with a marker at its end.
 */
export function caretPoint(ta: HTMLTextAreaElement, index: number): { left: number; top: number } {
  const css = getComputedStyle(ta);
  const mirror = document.createElement('div');
  for (const k of MIRRORED) mirror.style[k] = css[k];
  Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', overflow: 'hidden' });
  mirror.textContent = ta.value.slice(0, index);
  const mark = document.createElement('span');
  mark.textContent = '\u200b';
  mirror.appendChild(mark);
  document.body.appendChild(mirror);
  const point = { left: mark.offsetLeft - ta.scrollLeft, top: mark.offsetTop - ta.scrollTop };
  mirror.remove();
  return point;
}
