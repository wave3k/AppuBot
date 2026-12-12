/**
 * The dev window's proactive bots (2026-12-12): a day of wakes for Appu and Ledger (each kind, each outcome), what they
 * keep open and what they watch, so the Journal and the bot panel's Proactive card show something real.
 */
import type { OpenLoop, ProactiveWake, Watch } from '@appubot/protocol';
import { IDS } from './mockIds';

const H = 3600_000;
const at = (hoursAgo: number) => Date.now() - hoursAgo * H;

export function mockWakes(botId: string): ProactiveWake[] {
  if (botId === IDS.appu) {
    return [
      { at: at(0.6), threadId: IDS.main, kind: 'watch', ms: 21_000, due: ['A new invoice from Cloudflare'], outcome: 'posted', note: 'Cloudflare sent this month’s invoice: $24.10, due on the 15th. It is in your Billing label.' },
      { at: at(2.1), threadId: IDS.main, kind: 'explore', ms: 48_000, due: [], outcome: 'quiet', note: 'Inbox read: newsletters only, nothing waiting on you.' },
      { at: at(3.4), threadId: IDS.main, kind: 'scheduled', ms: 33_000, due: ['Nano Banana 3 launch on Treg'], outcome: 'posted', note: 'Nano Banana 3 is on Treg since 9:00, at $0.04 an image. I ran your three test prompts: the results are in your folder.' },
      { at: at(5.2), threadId: IDS.main, kind: 'followup', ms: 12_000, due: ['Sam’s answer about the venue'], outcome: 'tools' },
      { at: at(6.8), threadId: IDS.main, kind: 'digest', ms: 64_000, due: [], outcome: 'posted', note: 'Today: your call with Sam at 15:00, the Cloudflare invoice, and the Goa flights to book before Friday.' },
      { at: at(26), threadId: IDS.main, kind: 'followup', ms: 27_000, due: ['Hotel near the airport'], outcome: 'quiet', note: 'No reply from the hotel yet; looking again tomorrow.' },
      { at: at(29), threadId: IDS.main, kind: 'explore', ms: 51_000, due: [], outcome: 'failed' },
    ];
  }
  if (botId === IDS.ledger) {
    return [
      { at: at(1.4), threadId: IDS.ledgerChat, kind: 'followup', ms: 18_000, due: ['GST return for November'], outcome: 'quiet', note: 'Waiting for two receipts from the bank export.' },
      { at: at(4.6), threadId: IDS.ledgerChat, kind: 'explore', ms: 39_000, due: [], outcome: 'posted', note: 'Two subscriptions renewed this week that you said you would cancel: Loom ($15) and Notion AI ($10).' },
    ];
  }
  return [];
}

export function mockLoops(botId: string): OpenLoop[] {
  const base = { status: 'open' as const, attempts: 1, createdAt: at(30), updatedAt: at(3) };
  if (botId === IDS.appu) {
    return [
      { ...base, id: 'loop_sam', botId, threadId: IDS.main, what: 'Sam’s answer about the venue', why: 'the booking holds until Friday', nextCheckAt: at(-2) },
      { ...base, id: 'loop_hotel', botId, threadId: IDS.main, what: 'Hotel near the airport for Dec 4–7', nextCheckAt: at(-20), scheduled: true },
    ];
  }
  if (botId === IDS.ledger) return [{ ...base, id: 'loop_gst', botId, threadId: IDS.ledgerChat, what: 'GST return for November', why: 'due on the 20th', nextCheckAt: at(0.2) }];
  return [];
}

export function mockWatches(botId: string): Watch[] {
  if (botId !== IDS.appu) return [];
  return [
    { id: 'watch_cf', botId, threadId: IDS.main, what: 'A new invoice from Cloudflare', why: 'pay it before it is due', tool: 'GMAIL_FETCH_EMAILS', arguments: { query: 'from:cloudflare.com invoice' }, everyMin: 60, seen: [], nextCheckAt: at(-0.4), lastCheckAt: at(0.6), fired: 1, lastFiredAt: at(0.6), status: 'on', createdAt: at(50) },
    { id: 'watch_cal', botId, threadId: IDS.main, what: 'Meetings added to tomorrow', tool: 'GOOGLECALENDAR_EVENTS_LIST', arguments: { timeMin: 'tomorrow' }, everyMin: 30, seen: [], nextCheckAt: at(-0.2), lastCheckAt: at(0.3), fired: 0, status: 'on', createdAt: at(20), error: 'The calendar account needs to be connected again.' },
  ];
}
