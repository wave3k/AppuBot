/**
 * Forward a message (2026-12-10, "pass a message from one bot on to another, with what I want to say about it"): pick
 * the bot it goes to and write what it should do with it. It lands in that bot's chat as your message, the message
 * passed on shown as a card in it, and the bot reads it with what you wrote (core `ChatService.messageRefs`). The chat
 * it went to comes on screen.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Message } from '@appubot/protocol';
import { cutText, FORWARD_TEXT_MAX, messageWords } from '@appubot/chat-core';
import { Forward } from '../../components/ui/icons';
import { BotAvatar, Button, Dialog, Textarea, cn } from '../../components/ui';
import { sendMessage } from '../../lib/actions';
import { ui, useStore } from '../../lib/store';
import { useT } from '../../lib/i18n';
import { authorOf } from './replyEvents';
import { ChatMarkdown } from './Markdown';

export function ForwardDialog({ open, onClose, threadId, messageId }: { open: boolean; onClose: () => void; threadId?: string; messageId?: string }) {
  const t = useT();
  const msg = useStore((s) => (threadId && messageId ? s.convo[threadId]?.byId[messageId] : undefined));
  const thread = useStore((s) => s.threads.find((x) => x.id === threadId));
  const bots = useStore((s) => s.bots);
  const chatBot = bots.find((b) => b.id === thread?.botId);
  // every bot but the one whose chat it is (that one has it already)
  const targets = useMemo(() => bots.filter((b) => b.id !== thread?.botId), [bots, thread?.botId]);
  const [to, setTo] = useState<string>();
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setTo(undefined); setComment(''); setBusy(false); } }, [open, messageId]);

  const words = msg ? cutText(messageWords(msg), FORWARD_TEXT_MAX) : '';
  const name = msg ? authorOf(msg, chatBot?.name ?? '', t('chat.reply.you')) : '';
  const author = msg?.role === 'agent' ? bots.find((b) => b.id === (msg.from?.botId ?? thread?.botId)) : undefined;
  const send = async () => {
    if (!msg || !to || !threadId || !words) return;
    const forwarded: NonNullable<Message['forwarded']> = { messageId: msg.id, threadId, role: msg.role, name, chat: chatBot?.name ?? thread?.title ?? '', text: words };
    setBusy(true);
    const ok = await sendMessage(to, null, comment.trim(), [], { direct: true, forwarded });
    setBusy(false);
    if (!ok) return;
    onClose();
    ui.selectBot(to);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('chat.forward.title')}
      description={t('chat.forward.description')}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" icon={Forward} disabled={!to || !words || busy} loading={busy} onClick={() => void send()}>{t('chat.forward.send')}</Button>
        </>
      )}
    >
      {msg ? (
        <div className="flex flex-col gap-4">
          {/* the message as an envelope's letter: its author on top, its words (Markdown) fading out at the fold */}
          <div className="squircle relative overflow-hidden rounded-[18px] bg-surface-2 shadow-[0_0_0_1px_var(--ab-border-subtle)]">
            <div className="flex min-w-0 items-center gap-2 border-b border-dashed border-[var(--ab-border-subtle)] px-3.5 py-2">
              {author ? <BotAvatar bot={author} size={20} still /> : <span className="grid size-5 place-items-center rounded-full bg-accent/20 text-[10px] font-bold text-accent">{name.slice(0, 1)}</span>}
              <span className="min-w-0 truncate text-ui font-semibold text-fg">{name}</span>
              <span className="ms-auto shrink-0 text-note text-muted">{chatBot?.name ?? ''}</span>
            </div>
            <div className="max-h-40 overflow-hidden px-3.5 pt-2 pb-3 text-ui text-fg-2 [mask-image:linear-gradient(180deg,#000_65%,transparent)]">
              {words ? <ChatMarkdown text={words} /> : <span className="text-muted">{t('chat.forward.noText')}</span>}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-note font-semibold text-muted">{t('chat.forward.to')}</span>
            <div role="radiogroup" className="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
              {targets.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  role="radio"
                  aria-checked={to === b.id}
                  onClick={() => setTo(b.id)}
                  className={cn('flex min-w-0 items-center gap-2.5 rounded-control px-2 py-1.5 text-start hover:bg-fg/5', to === b.id && 'bg-[color-mix(in_srgb,var(--ab-accent)_14%,transparent)] hover:bg-[color-mix(in_srgb,var(--ab-accent)_18%,transparent)]')}
                >
                  <BotAvatar bot={b} size={26} still />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-copy font-medium text-fg">{b.name}</span>
                    {b.title ? <span className="block truncate text-note text-muted">{b.title}</span> : null}
                  </span>
                </button>
              ))}
              {!targets.length ? <p className="px-2 py-1.5 text-ui text-muted">{t('chat.forward.noBots')}</p> : null}
            </div>
          </div>
          <label className="flex flex-col gap-1.5">
            <span className="text-note font-semibold text-muted">{t('chat.forward.comment')}</span>
            <Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={3} placeholder={t('chat.forward.placeholder')}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }} />
          </label>
        </div>
      ) : <p className="text-ui text-muted">{t('chat.forward.gone')}</p>}
    </Dialog>
  );
}
