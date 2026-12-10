// What a message of yours refers to (replyEvents.ts, ForwardDialog.tsx): the message it replies to, as a line above the
// bubble that goes to it, and a message passed on from another chat, as a card in its place.
import { useState } from 'react';
import type { Message } from '@appubot/protocol';
import { CornerUpLeft, Forward } from '../../components/ui/icons';
import { BotAvatar, Icon, cn } from '../../components/ui';
import { useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { ChatMarkdown } from './Markdown';
import { goToMessage } from './replyEvents';

/**
 * "Maple: the start of what it said", above your bubble, hung from a curved thread line as in a messaging app's replies
 * (2026-12-10: no coloured border); pressing it goes to that message.
 */
export function ReplyRef({ reply, className }: { reply: NonNullable<Message['replyTo']>; className?: string }) {
  const t = useT();
  const bot = useStore((s) => (reply.role === 'agent' ? s.bots.find((b) => b.name === reply.name) : undefined));
  return (
    <div className={cn('flex max-w-full min-w-0 items-end gap-1 pe-3', className)}>
      <button
        type="button"
        onClick={() => goToMessage(reply.messageId)}
        title={t('chat.reply.goTo')}
        className="ab-pill flex min-w-0 items-center gap-1.5 rounded-full bg-fg/[0.045] py-0.5 ps-1 pe-2.5 text-start text-note text-muted hover:bg-fg/[0.08] hover:text-fg-2"
      >
        {bot ? <BotAvatar bot={bot} size={16} still /> : <span className="grid size-4 shrink-0 place-items-center rounded-full bg-accent/20 text-accent"><Icon icon={CornerUpLeft} size={10} /></span>}
        <span className="shrink-0 font-semibold text-fg-2">{reply.name}</span>
        <span className="min-w-0 truncate">{reply.excerpt}</span>
      </button>
      {/* the thread: from the reply's pill down into the bubble's top corner */}
      <span aria-hidden className="mb-[-6px] h-3.5 w-3 shrink-0 rounded-se-[10px] border-e-2 border-t-2 border-fg/15" />
    </div>
  );
}

/**
 * A message passed on from another chat, as a quote lifted out of it (2026-12-10: no coloured bar on the left): a big
 * quotation mark in its author's colour behind the words, where it comes from on a dashed tab at the top.
 */
export function ForwardedCard({ fwd, className }: { fwd: NonNullable<Message['forwarded']>; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const bot = useStore((s) => s.bots.find((b) => b.name === fwd.name));
  const long = fwd.text.length > 420 || fwd.text.split('\n').length > 6;
  const color = bot?.color ?? 'var(--ab-accent)';
  return (
    <div className={cn('squircle relative flex w-full max-w-[min(520px,100%)] min-w-0 flex-col gap-1.5 overflow-hidden rounded-[18px] border border-dashed bg-surface-2 px-3.5 pt-2.5 pb-3', className)} style={{ borderColor: `color-mix(in srgb, ${color} 45%, transparent)` }}>
      <span aria-hidden className="pointer-events-none absolute -end-1 -top-5 font-display text-[96px] leading-none font-bold select-none" style={{ color: `color-mix(in srgb, ${color} 16%, transparent)` }}>”</span>
      <div className="flex min-w-0 items-center gap-2 text-note text-muted">
        <span className="grid size-5 shrink-0 place-items-center rounded-full text-white" style={{ background: color }}><Icon icon={Forward} size={11} /></span>
        {bot ? <BotAvatar bot={bot} size={16} still /> : null}
        <span className="min-w-0 truncate">{t('chat.forward.from', { name: fwd.name, chat: fwd.chat })}</span>
      </div>
      <div className={cn('relative min-w-0 text-ui text-fg-2 [overflow-wrap:anywhere]', !open && long && 'max-h-36 overflow-hidden [mask-image:linear-gradient(180deg,#000_70%,transparent)]')}>
        <ChatMarkdown text={fwd.text} />
      </div>
      {long ? (
        <button type="button" onClick={() => setOpen((o) => !o)} className="self-start text-note font-medium hover:underline" style={{ color: `color-mix(in srgb, ${color} 80%, var(--ab-fg))` }}>
          {t(open ? 'chat.forward.less' : 'chat.forward.more')}
        </button>
      ) : null}
    </div>
  );
}
