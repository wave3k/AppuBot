/**
 * Right-click in a chat (2026-12-10, after upstream #220, built on our own Menu): what is under the pointer first (a
 * link, a code block, the words selected), then the message it sits in: Reply, Forward, Copy, Quote, and a reaction
 * for a bot's reply. Each is what the hover buttons already do, so a right-click reaches them without hunting.
 */
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { Message } from '@appubot/protocol';
import { QUICK_REACTIONS, isLocalId, messageWords } from '@appubot/chat-core';
import { Code, Copy, CornerUpLeft, ExternalLink, Forward, Link, MessageSquare, Smile } from '../../components/ui/icons';
import { Menu, type MenuItem } from '../../components/ui';
import { native } from '../../lib/native';
import { getState, ui } from '../../lib/store';
import { t } from '../../lib/i18n';
import { QUOTE_EVENT, type QuoteRequest } from './QuoteSelection';
import { reactTo } from './Reactions';
import { authorOf, replyTo } from './replyEvents';

type Row = MenuItem | 'separator';
const copy = (text: string) => void navigator.clipboard.writeText(text);

/** The rows for a right-click at `target` in the chat `threadId`, or none (the browser's own menu then stays away). */
export function chatMenuRows(target: HTMLElement, threadId: string): Row[] {
  const rows: Row[] = [];
  const link = target.closest<HTMLAnchorElement>('a[href]');
  if (link) {
    const href = link.getAttribute('href') ?? '';
    if (/^(https?:|mailto:)/.test(href)) rows.push({ label: t('chat.ctx.openLink'), icon: ExternalLink, onSelect: () => void native().openExternal(href) });
    rows.push({ label: t('chat.ctx.copyLink'), icon: Link, onSelect: () => copy(href) });
  }
  const code = target.closest('pre');
  if (code) rows.push({ label: t('chat.ctx.copyCode'), icon: Code, onSelect: () => copy(code.textContent ?? '') });
  const selected = window.getSelection()?.toString().trim() ?? '';
  const row = target.closest<HTMLElement>('[data-message-id]');
  const msg: Message | undefined = row ? getState().convo[threadId]?.byId[row.dataset.messageId ?? ''] : undefined;
  if (selected) {
    if (rows.length) rows.push('separator');
    rows.push({ label: t('chat.ctx.copySelection'), icon: Copy, onSelect: () => copy(selected) });
    if (msg?.role === 'agent') {
      rows.push({ label: t('chat.ctx.quote'), icon: MessageSquare, onSelect: () => window.dispatchEvent(new CustomEvent<QuoteRequest>(QUOTE_EVENT, { detail: { threadId, text: selected.slice(0, 2000) } })) });
    }
  }
  if (msg && !isLocalId(msg.id) && msg.status !== 'streaming') {
    if (rows.length) rows.push('separator');
    const s = getState();
    const chatBot = s.bots.find((b) => b.id === s.threads.find((x) => x.id === msg.threadId)?.botId)?.name ?? '';
    rows.push({ label: t('chat.reply.action'), icon: CornerUpLeft, onSelect: () => replyTo(msg, authorOf(msg, chatBot, t('chat.reply.you'))) });
    rows.push({ label: t('chat.forward.action'), icon: Forward, onSelect: () => ui.openModal({ kind: 'forward', threadId: msg.threadId, messageId: msg.id }) });
    const words = messageWords(msg);
    if (words) rows.push({ label: t('chat.ctx.copyMessage'), icon: Copy, onSelect: () => copy(words) });
    if (msg.role === 'agent') {
      rows.push({ label: t('chat.ctx.react'), icon: Smile, onSelect: () => undefined, items: QUICK_REACTIONS.map((e) => ({ label: e, onSelect: () => void reactTo(msg, e) })) });
    }
  }
  return rows;
}

/**
 * The menu at the pointer: a fresh Menu each time, over an anchor placed where the right-click was, opened at once.
 * `onContextMenu` goes on the transcript.
 */
export function useChatContextMenu(threadId: string): { onContextMenu: (e: ReactMouseEvent) => void; menu: React.ReactNode } {
  const [at, setAt] = useState<{ x: number; y: number; rows: Row[]; n: number } | null>(null);
  const onContextMenu = (e: ReactMouseEvent) => {
    // a field in a card: its own Cut, Copy and Paste (the app's menu, electron/editMenu.ts)
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return;
    const rows = chatMenuRows(e.target as HTMLElement, threadId);
    if (!rows.length) return;
    e.preventDefault();
    setAt((cur) => ({ x: e.clientX, y: e.clientY, rows, n: (cur?.n ?? 0) + 1 }));
  };
  return { onContextMenu, menu: at ? <PointerMenu key={at.n} x={at.x} y={at.y} rows={at.rows} /> : null };
}

function PointerMenu({ x, y, rows }: { x: number; y: number; rows: Row[] }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { button.current?.click(); }, []);
  return (
    <span aria-hidden className="pointer-events-none fixed z-[59] size-0" style={{ left: x, top: y }}>
      <Menu align="start" items={rows} trigger={(p) => <button ref={button} type="button" tabIndex={-1} {...p} className="size-0 opacity-0" />} />
    </span>
  );
}
