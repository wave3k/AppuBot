/**
 * A message this bot sent another (`message_bot`) or every bot (`message_bots`), as a card in its reply rather than a
 * line of its work: who it went to (their avatar at work while they answer), what it said, and their answer, with
 * the way to their chat.
 */
import { memo, useState } from 'react';
import type { Bot } from '@appubot/protocol';
import { readBotExchange, type ToolCallPart } from '@appubot/chat-core';
import { BotAvatar, Icon, cn } from '../../components/ui';
import { ArrowRight } from '../../components/ui/icons';
import { ui, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { ChatMarkdown } from './Markdown';

/** a bot by id or name, as the sender wrote it (exact name first, then a name it starts) */
function findBot(bots: readonly Bot[], ref: string): Bot | undefined {
  const q = ref.trim().toLowerCase();
  return bots.find((b) => b.id === ref) ?? bots.find((b) => b.name.toLowerCase() === q) ?? bots.find((b) => b.name.toLowerCase().startsWith(q));
}

/** Long text folds to a few lines, opened on demand. */
function Folded({ text, lines, className }: { text: string; lines: number; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const long = text.length > lines * 90 || text.split('\n').length > lines;
  return (
    <div className={className}>
      <div className={cn('selectable min-w-0 text-copy', !open && long && 'overflow-hidden')} style={!open && long ? { display: '-webkit-box', WebkitLineClamp: lines, WebkitBoxOrient: 'vertical' } : undefined}>
        {open || !long ? <ChatMarkdown text={text} /> : <span className="whitespace-pre-line">{text}</span>}
      </div>
      {long ? <button type="button" onClick={() => setOpen((o) => !o)} className="mt-1 text-note font-medium text-muted hover:text-fg">{open ? t('chat.exchange.less') : t('chat.exchange.more')}</button> : null}
    </div>
  );
}

export const BotExchangeCard = memo(function BotExchangeCard({ part, senderId, settled }: { part: ToolCallPart; senderId?: string; settled?: boolean }) {
  const t = useT();
  const bots = useStore((s) => s.bots);
  const read = readBotExchange(part);
  const sender = senderId ? bots.find((b) => b.id === senderId) : undefined;
  const to = read.to ? findBot(bots, read.to) : undefined;
  // sent without waiting (message_bot's way since 2026-12-10): the bot it went to is at work on it while its chat runs,
  // and the answer comes back in a reply of the sender's of its own
  const atWork = useStore((s) => !!to && s.threads.some((th) => th.botId === to.id && (th.status === 'running' || th.status === 'waiting')));
  // a turn that ended with the call still open (stopped, the app restarted): sent, its answer comes later
  const x = settled && read.state === 'working' ? { ...read, state: 'sent' as const } : read.state === 'sent' && !read.replies.length && atWork ? { ...read, state: 'working' as const } : read;
  const toName = to?.name ?? x.to ?? '';
  const color = to?.color ?? 'var(--ab-accent)';
  return (
    <div
      className="ab-edge squircle my-0.5 w-full max-w-[560px] overflow-hidden rounded-card"
      style={{ background: `linear-gradient(160deg, color-mix(in srgb, ${color} 10%, transparent), color-mix(in srgb, var(--ab-fg) 3%, transparent) 60%)` }}
    >
      {/* who to whom */}
      <div className="flex items-center gap-2 px-3.5 pt-3">
        {sender ? <BotAvatar bot={sender} size={20} still /> : null}
        <Icon icon={ArrowRight} size={13} className="shrink-0 text-muted" />
        {to ? <BotAvatar bot={to} size={20} mood={x.state === 'working' ? 'working' : undefined} still={x.state !== 'working'} /> : null}
        <span className="min-w-0 flex-1 truncate text-ui font-semibold text-fg-2">{x.to ? t('chat.exchange.to', { name: toName }) : t('chat.exchange.everyone')}</span>
        {to ? (
          <button type="button" onClick={() => ui.selectBot(to.id)} className="shrink-0 rounded-md px-1.5 py-0.5 text-note font-medium text-muted hover:bg-[color-mix(in_srgb,var(--ab-fg)_7%,transparent)] hover:text-fg">
            {t('chat.exchange.open')}
          </button>
        ) : null}
      </div>
      {/* what it said */}
      {x.text ? <Folded text={x.text} lines={3} className="px-3.5 pt-1.5 text-fg-2" /> : null}
      {/* where the answer stands */}
      <div className="mt-2.5 border-t border-[color-mix(in_srgb,var(--ab-fg)_7%,transparent)] px-3.5 py-2.5">
        {x.state === 'working' ? (
          <div className="flex items-center gap-2 text-note text-muted">
            <span className="flex gap-0.5" aria-hidden>
              {[0, 1, 2].map((i) => <span key={i} className="size-1.5 animate-pulse rounded-full" style={{ background: color, animationDelay: `${i * 160}ms` }} />)}
            </span>
            {x.to ? t('chat.exchange.working', { name: toName }) : t('chat.exchange.workingAll')}
          </div>
        ) : x.state === 'failed' ? (
          <div className="text-note text-danger">{t('chat.exchange.failed')}{x.error ? <span className="text-muted">: {x.error}</span> : null}</div>
        ) : x.state === 'sent' && !x.replies.length ? (
          <div className="text-note text-muted">{t('chat.exchange.sent')}</div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {x.replies.map((r, i) => {
              const b = findBot(bots, r.name);
              return (
                <div key={i} className="flex min-w-0 gap-2">
                  {b ? <BotAvatar bot={b} size={18} still className="mt-0.5 shrink-0" /> : null}
                  <div className="min-w-0 flex-1">
                    <div className="text-note font-semibold text-fg-2">{r.name}</div>
                    <Folded text={r.text || '…'} lines={4} className="text-fg" />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});
