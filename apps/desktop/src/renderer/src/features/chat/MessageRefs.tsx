// What a message of yours refers to (replyEvents.ts, ForwardDialog.tsx): the message it replies to, as a line above the
// bubble that goes to it, and a message passed on from another chat, as a card in its place.
import { useState } from 'react';
import type { Message } from '@appubot/protocol';
import { CornerUpLeft, Forward } from '../../components/ui/icons';
import { Icon, cn } from '../../components/ui';
import { useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { ChatMarkdown } from './Markdown';
import { goToMessage } from './replyEvents';

/** "↩ Maple: the start of what it said", above your bubble; pressing it goes to that message */
export function ReplyRef({ reply, className }: { reply: NonNullable<Message['replyTo']>; className?: string }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={() => goToMessage(reply.messageId)}
      title={t('chat.reply.goTo')}
      className={cn('flex max-w-full min-w-0 items-center gap-1.5 rounded-control border-e-2 border-[var(--ab-accent)] bg-surface-2/70 py-1 ps-2 pe-2.5 text-start text-note text-muted hover:bg-surface-2 hover:text-fg-2', className)}
    >
      <Icon icon={CornerUpLeft} size={12} className="shrink-0 text-accent" />
      <span className="shrink-0 font-semibold text-accent">{reply.name}</span>
      <span className="min-w-0 truncate">{reply.excerpt}</span>
    </button>
  );
}

/** a message passed on from another chat: where it comes from, and its words (long ones fold) */
export function ForwardedCard({ fwd, className }: { fwd: NonNullable<Message['forwarded']>; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const bot = useStore((s) => s.bots.find((b) => b.name === fwd.name));
  const long = fwd.text.length > 420 || fwd.text.split('\n').length > 6;
  const color = bot?.color ?? 'var(--ab-accent)';
  return (
    <div className={cn('squircle flex w-full max-w-[min(520px,100%)] min-w-0 flex-col gap-1 rounded-[16px] bg-surface-2 px-3 py-2', className)} style={{ boxShadow: `inset 2px 0 0 color-mix(in srgb, ${color} 75%, transparent)` }}>
      <div className="flex min-w-0 items-center gap-1.5 text-note text-muted">
        <Icon icon={Forward} size={12} className="shrink-0" />
        <span className="min-w-0 truncate">{t('chat.forward.from', { name: fwd.name, chat: fwd.chat })}</span>
      </div>
      <div className={cn('min-w-0 text-ui text-fg-2 [overflow-wrap:anywhere]', !open && long && 'line-clamp-6')}>
        {open || !long ? <ChatMarkdown text={fwd.text} /> : <span className="whitespace-pre-line">{fwd.text}</span>}
      </div>
      {long ? (
        <button type="button" onClick={() => setOpen((o) => !o)} className="self-start text-note font-medium text-accent hover:underline">
          {t(open ? 'chat.forward.less' : 'chat.forward.more')}
        </button>
      ) : null}
    </div>
  );
}
