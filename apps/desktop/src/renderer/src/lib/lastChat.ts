/**
 * The chat on screen, kept per computer (this one, an AppuBot computer) so a launch opens where the person was rather
 * than on the first bot.
 */
import type { ComputerId } from './gateway';

export interface LastChat { botId: string; threadId: string | null; groupId: string | null }

const key = (computer: ComputerId): string => `appubot.lastChat.${computer}`;

export function readLastChat(computer: ComputerId): LastChat | null {
  try {
    const v = JSON.parse(localStorage.getItem(key(computer)) ?? 'null') as Partial<LastChat> | null;
    return v && typeof v.botId === 'string' ? { botId: v.botId, threadId: v.threadId ?? null, groupId: v.groupId ?? null } : null;
  } catch { return null; }
}

export function writeLastChat(computer: ComputerId, chat: LastChat): void {
  try { localStorage.setItem(key(computer), JSON.stringify(chat)); } catch { /* no storage: the first bot next time */ }
}
