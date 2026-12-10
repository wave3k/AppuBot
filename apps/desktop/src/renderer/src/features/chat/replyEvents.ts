// Replying to a message of this chat (MessageActions' Reply): the message goes to the composer (REPLY_EVENT), which
// shows it above what you type and sends it as `replyTo`; the bot then reads it in full with your message (core
// `ChatService.messageRefs`), however far back it is.
import type { Message } from '@appubot/protocol';
import { messageExcerpt } from '@appubot/chat-core';

export const REPLY_EVENT = 'appubot:reply';
export interface ReplyRequest { threadId: string; replyTo: NonNullable<Message['replyTo']> }

/** Who wrote a message, as a reply to it names them: you, the bot of the chat, or the bot whose answer it is. */
export function authorOf(m: Pick<Message, 'role' | 'from'>, chatBot: string, you: string): string {
  return m.role === 'user' ? (m.from?.name ?? you) : (m.from?.name ?? chatBot);
}

/** Reply to `m`: the composer of its chat takes it. */
export function replyTo(m: Message, name: string): void {
  const detail: ReplyRequest = { threadId: m.threadId, replyTo: { messageId: m.id, role: m.role, name, excerpt: messageExcerpt(m) } };
  window.dispatchEvent(new CustomEvent(REPLY_EVENT, { detail }));
}

/** Go to a message of the chat on screen (the line above a reply): scrolled into view and lit up for a moment. */
export function goToMessage(id: string): boolean {
  const el = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
  if (!el) return false;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('ab-flash');
  void el.offsetWidth;
  el.classList.add('ab-flash');
  setTimeout(() => el.classList.remove('ab-flash'), 1600);
  return true;
}
