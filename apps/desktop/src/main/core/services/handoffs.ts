/**
 * Hand-offs in a bot's chat, as they were from 2026-11-24 to 2026-12-10: "@Ledger check this invoice" in the user's
 * chat with Ada went to Ledger instead of Ada, its answer posted back there as Ledger's message. Since 2026-12-10 the
 * message stays Ada's, which hands Ledger the part that is Ledger's with `message_bot` (chat-core delegation.ts, the
 * owner's brief after OpenBot). What is left: the chat's own bot still reads, with its next prompt, the answers of
 * other bots its chat holds that it wasn't part of (an earlier hand-off's, kept in the chat).
 */
import type { Thread } from '@appubot/protocol';
import { handoffContext } from '@appubot/chat-core';
import type { CoreCtx } from '../context';

/** the chat's messages its own bot looks back over for what it missed */
const LOOK_BACK = 30;

/** A bot's chat with the user, where hand-offs happened (not a Telegram chat, a group's thread or a routine's). */
const isChat = (t: Thread | undefined): t is Thread => !!t && (t.source === 'desktop' || t.source === 'mobile');

export class HandoffService {
  constructor(private ctx: CoreCtx) {}

  /** AppuBot stops: nothing of its own to stop any more. */
  shutdown(): void { /* nothing on its way */ }

  /**
   * What the chat's own bot missed of its chat since its last reply (the hand-offs, the answers), for the prompt of its
   * turn in `thread` (before `beforeId`, the message it answers, else everything so far but `skipId`); null: nothing.
   */
  contextFor(thread: Thread, o: { beforeId?: string; skipId?: string }): string | null {
    if (!isChat(thread)) return null;
    const all = this.ctx.s.threads.messages(thread.id, { limit: LOOK_BACK });
    const at = o.beforeId ? all.findIndex((m) => m.id === o.beforeId) : -1;
    const before = (at >= 0 ? all.slice(0, at) : all).filter((m) => m.id !== o.skipId);
    return handoffContext(before, { botName: this.ctx.s.bots.get(thread.botId)?.name ?? 'You' });
  }

}
