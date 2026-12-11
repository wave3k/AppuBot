// A sent message: right-aligned, in the bot's colour (chat-core `sentBubble`: a
// text-message chat with that bot), user-variant markdown in its ink; the pictures you sent (pasted or attached) right
// over it in one box, their right edges on the bubble's, files as tiles; copy and (i) (where it was sent from, the exact time: MessageActions) show on hover to the bubble's
// left. Under it only the bot's reaction and, for a routine's prompt, "Routine" (it reads as yours otherwise).
// In the Messages theme (lib/appearance.ts) the bubble is the theme's own (`Bubble`: neutral, a tail, the time and
// ticks inside) and the bot's reaction sits on its bottom edge.
// Adapted from Synara (MIT; see THIRD_PARTY_NOTICES.md).
import { memo, useEffect, useMemo, useState } from 'react';
import type { Message, Part } from '@appubot/protocol';
import { AlertCircle, Bot as BotIcon, Clock, Repeat } from '../../components/ui/icons';
import { BotAvatar, Icon } from '../../components/ui';
import { SENDING_QUIET_MS, WAITING_QUIET_MS, linkMentions, sendLook, sentBubble, splitFileLines } from '@appubot/chat-core';
import { call } from '../../lib/actions';
import { t, useT } from '../../lib/i18n';
import { useStore } from '../../lib/store';
import { useMessagesTheme } from '../../lib/appearance';
import { Bubble } from './Bubble';
import { ChatMarkdown } from './Markdown';
import { MessageActions } from './MessageActions';
import { ForwardedCard, ReplyRef } from './MessageRefs';
import { ReactionChip } from './Reactions';
import { FileTile, ImageBox, PathChip, isPictureFile, type Picture } from './MediaParts';
import { useCloudFiles } from '../cloud/cloudClient';
import { VoiceNote, type VoicePart } from '../voice/VoiceNote';
import { MAC_KEY, discardSend, isLocalId, retrySend, useOutbox, type QueuedSend } from '../../lib/outbox';
import { editUnsent } from './editSend';

/** How a message still on its way looks now: sent as far as the eye can tell for its first second, then pending. */
function useSendLook(q: QueuedSend | undefined): 'quiet' | 'pending' | 'failed' | null {
  const [now, setNow] = useState(() => Date.now());
  const look = q ? sendLook(q.state, q.sentAt, now) : null;
  useEffect(() => {
    if (look !== 'quiet' || !q) return;
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, q.sentAt + SENDING_QUIET_MS - Date.now()) + 20);
    return () => clearTimeout(t);
  }, [look, q?.sentAt]); // eslint-disable-line react-hooks/exhaustive-deps
  return look;
}

/** what a message waits on, in words (only shown once it has waited a second) */
function waitingText(q: QueuedSend): string {
  if (q.state === 'uploading') {
    const n = q.files?.length ?? 0;
    return n > 1 ? t('chat.send.uploadingOf', { n: Math.min((q.uploaded ?? 0) + 1, n), total: n }) : t('chat.send.uploading');
  }
  if (q.state === 'sending') return t('chat.send.sending');
  if (isLocalId(q.threadId)) return t('chat.send.starting');
  return q.key === MAC_KEY ? t('chat.send.waitingApp') : t('chat.send.waitingCloud');
}

/** A file's line on a message still on its way: uploaded, uploading, or waiting its turn. */
function fileSending(q: QueuedSend, i: number): string {
  if (q.state === 'failed') return '';
  if (i < (q.uploaded ?? 0)) return t('chat.send.uploaded');
  return q.state === 'uploading' && i === (q.uploaded ?? 0) ? t('chat.send.uploading') : '';
}

/** Under a message still on its way (lib/outbox.ts): a small clock once it has waited a second, or "Not sent". */
function SendState({ q, look }: { q: QueuedSend; look: 'quiet' | 'pending' | 'failed' }) {
  useT();
  if (look === 'quiet') return null;
  if (look === 'pending') {
    return (
      <div className="flex h-6 items-center justify-end gap-1 pe-0.5 text-[11px] text-muted" role="status">
        <Icon icon={Clock} size={11} />{waitingText(q)}
      </div>
    );
  }
  return (
    <div className="flex min-h-6 items-center justify-end gap-2 pe-0.5 text-[11px] text-danger" role="alert" title={q.error}>
      <Icon icon={AlertCircle} size={12} />{t('chat.send.notSent')}
      <button type="button" className="font-medium text-fg-2 underline-offset-2 hover:underline" onClick={() => retrySend(q.localId)}>{t('chat.failure.retry')}</button>
      <button type="button" className="text-muted underline-offset-2 hover:underline" onClick={() => editUnsent(q.localId)}>{t('chat.send.edit')}</button>
      <button type="button" className="text-muted underline-offset-2 hover:underline" onClick={() => discardSend(q.localId)}>{t('common.delete')}</button>
    </div>
  );
}

/**
 * Under a message the bot hasn't read yet because it is still on the job before it (an agent that can't take a message
 * into its running turn; chat-core `waitingSends`): it says so once it has waited a moment, and offers to end the job
 * in hand so it is read now (`chat.cancel` `keepQueued`; the composer's Stop would drop the message too). The look is
 * `SendState`'s.
 */
function WaitsForBot({ threadId, botName }: { threadId: string; botName?: string }) {
  useT();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), WAITING_QUIET_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div className="flex min-h-6 items-center justify-end gap-2 pe-0.5 text-[11px] text-muted" role="status">
      <span className="inline-flex items-center gap-1"><Icon icon={Clock} size={11} />{botName ? t('chat.send.botReadsLater', { name: botName }) : t('chat.send.yourBotReadsLater')}</span>
      <button type="button" className="font-medium text-fg-2 underline-offset-2 hover:underline" onClick={() => void call('chat.cancel', { threadId, keepQueued: true }, { errorTitle: t('composer.stopFailed') })}>{t('chat.send.stopAndRead')}</button>
    </div>
  );
}

/**
 * Your bubble: round all over, a text message's padding and type (a group room's are the same:
 * features/groups/GroupView.tsx); the fill and ink come from `sentBubble`, set as `backgroundColor` so the sheen over it
 * (index.css `.chat-bubble-sent`) stays.
 */
export const SENT_BUBBLE = 'chat-bubble-sent squircle w-max min-w-9 rounded-[18px] px-3 py-[7px] text-lead leading-5';

/**
 * A message another bot sent this one (`message_bot`): not yours, so not in your bubble on the right; it comes in from
 * the left under its sender's avatar and name, in the sender's colour, like a colleague's message.
 */
const FromBot = memo(function FromBot({ msg }: { msg: Message }) {
  useT();
  const sender = useStore((s) => s.bots.find((b) => b.id === msg.from?.botId));
  const text = msg.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
  const color = sender?.color ?? 'var(--ab-accent)';
  // a note passed between colleagues (2026-12-10: no coloured bar on the left): the sender's avatar ringed in its colour
  // over the note's corner, a folded corner on the right, the sender named on a tab of its own
  return (
    <div className="flex w-full justify-start">
      <div className="group/msg flex max-w-[85%] min-w-0 flex-col items-start gap-0.5">
        <div className="relative min-w-0 pt-3 ps-3">
          <span className="absolute start-0 top-0 z-[1] rounded-full p-[2px]" style={{ background: `conic-gradient(from 200deg, ${color}, color-mix(in srgb, ${color} 30%, transparent), ${color})` }}>
            {sender ? <BotAvatar bot={sender} size={24} still className="rounded-full bg-[var(--ab-content)]" /> : <span className="grid size-6 place-items-center rounded-full bg-surface-2"><Icon icon={BotIcon} size={13} /></span>}
          </span>
          <div className="relative min-w-0 overflow-hidden rounded-[20px] rounded-ss-[8px] px-4 pt-3 pb-2.5"
            style={{ background: `linear-gradient(135deg, color-mix(in srgb, ${color} 15%, var(--ab-content)), color-mix(in srgb, ${color} 6%, var(--ab-content)))`, boxShadow: `0 0 0 1px color-mix(in srgb, ${color} 22%, transparent)` }}>
            {/* the folded corner */}
            <span aria-hidden className="absolute end-0 top-0 size-4 rounded-es-[6px]" style={{ background: `linear-gradient(225deg, var(--ab-content) 50%, color-mix(in srgb, ${color} 35%, var(--ab-content)) 50%)` }} />
            <div className="mb-1 flex min-w-0 items-center gap-1.5 ps-3 text-[11px] text-muted">
              <span className="truncate font-semibold" style={{ color: `color-mix(in srgb, ${color} 80%, var(--ab-fg))` }}>{msg.from?.name}</span>
              <span className="shrink-0">· {t('chat.message.fromBot', { name: msg.from?.name ?? '' })}</span>
            </div>
            <div className="text-lead leading-6"><ChatMarkdown text={text} /></div>
          </div>
        </div>
        <div className="flex h-6 items-center ps-3">
          <MessageActions text={text} sent={msg} at={msg.createdAt} side="right" />
        </div>
      </div>
    </div>
  );
});

export const UserMessage = memo(function UserMessage({ msg, botName, waiting }: { msg: Message; botName?: string; /** the bot is still on the job before it and reads it after (`WaitsForBot`) */ waiting?: boolean }) {
  if (msg.via === 'bot' && msg.from) return <FromBot msg={msg} />;
  return <YourMessage msg={msg} botName={botName} waiting={waiting} />;
});

const YourMessage = memo(function YourMessage({ msg, botName, waiting }: { msg: Message; botName?: string; waiting?: boolean }) {
  // a cloud computer's pictures come through its channel: re-render once their bytes are here
  useCloudFiles((s) => s.rev);
  useT();
  const botColor = useStore((s) => s.bots.find((b) => b.id === s.threads.find((t) => t.id === msg.threadId)?.botId)?.color);
  const bubble = sentBubble(botColor ?? '#8e8e93');
  const raw = msg.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
  const { body: words, paths } = splitFileLines(raw);
  // @Name of one of the bots (a task handed to it: chat-core handoff.ts) as that bot's chip, as in a group room
  const bots = useStore((s) => s.bots);
  const body = useMemo(() => linkMentions(words, bots), [words, bots]);
  const images = msg.parts.filter((p): p is Extract<Part, { type: 'image' }> => p.type === 'image');
  const files = msg.parts.filter((p): p is Extract<Part, { type: 'file' }> => p.type === 'file');
  const voices = msg.parts.filter((p): p is VoicePart => p.type === 'voice');
  const pending = useOutbox((s) => (isLocalId(msg.id) ? s.sends[msg.id] : undefined));
  const look = useSendLook(pending);
  const pictures: Picture[] = [
    ...images.map((part) => ({ part })),
    ...files.flatMap((f, i) => (isPictureFile(f.file) ? [{ file: f.file, sending: pending ? fileSending(pending, i) : undefined }] : [])),
  ];
  const themed = useMessagesTheme();
  // the bubble's inside, the same in either theme
  const inside = (
    <>
      {paths.length ? <div className="mb-1.5 flex flex-wrap justify-end gap-1.5 last:mb-0">{paths.map((p) => <PathChip key={p} path={p} />)}</div> : null}
      {body ? <ChatMarkdown text={body} variant="user" /> : null}
    </>
  );
  const dimmed = look === 'pending' || look === 'failed';
  const reacted = msg.reactions?.some((r) => r.by === 'bot');
  const marked = msg.via === 'routine' || (msg.via === 'bot' && !!msg.from);

  return (
    // `data-image-gallery`: opening one of its images shows them all (imageGallery.ts)
    <div data-image-gallery className="flex w-full justify-end">
      <div className="group/msg flex max-w-[80%] min-w-0 flex-col items-end gap-px">
        {/* the message it replies to (a line that goes to it), and one passed on from another chat (a card) */}
        {msg.replyTo ? <ReplyRef reply={msg.replyTo} className="mb-1" /> : null}
        {msg.forwarded ? <ForwardedCard fwd={msg.forwarded} className="mb-1" /> : null}
        {/* pictures you sent show as themselves, side by side in one box; other files as tiles */}
        {pictures.length ? <div className="mb-1"><ImageBox pictures={pictures} /></div> : null}
        {files.map((f, i) => (isPictureFile(f.file) ? null : <div key={f.file.id} className="mb-1"><FileTile file={f.file} sending={pending ? fileSending(pending, i) : undefined} /></div>))}
        {/* a spoken message: its recording over the words that were heard */}
        {voices.map((v) => (
          <VoiceNote key={v.file.id} part={v} color={botColor} className="mb-1" />
        ))}
        {body || paths.length ? (
          <div className="flex max-w-full min-w-0 items-center gap-1.5">
            {themed ? (
              <Bubble side="out" at={msg.createdAt} pending={!!pending} className={`w-max max-w-full transition-opacity ${dimmed ? 'opacity-70' : ''}`}>{inside}</Bubble>
            ) : (
              <div
                className={`${SENT_BUBBLE} max-w-full transition-opacity ${dimmed ? 'opacity-70' : ''}`}
                style={{ backgroundColor: bubble.fill, color: bubble.ink, '--ab-fg': bubble.ink, '--ab-link': bubble.ink } as React.CSSProperties}
              >
                {inside}
              </div>
            )}
          </div>
        ) : null}
        {/* its actions under it, while the pointer is on it (beside a long message they sat far from where you read) */}
        <div className="flex h-6 items-center justify-end">
          <MessageActions text={raw} sent={msg} at={msg.createdAt} side="left" />
        </div>
        {/* under the bubble, always shown: the bot's reaction, and "Routine" on a prompt a routine sent (you didn't type
            it, though it sits in your bubble); where any other message came from is in its (i) */}
        {reacted || marked ? (
          // Messages theme: the reaction rides the bubble's bottom edge, a line of its own only when there is more to say
          <div className={themed ? `chat-reaction-row chat-reaction-row--out text-[11px] text-muted ${reacted ? '' : 'mt-0! h-5'}` : 'flex h-6 items-center justify-end gap-2 pe-0.5 text-[11px] leading-[1.625] text-muted'}>
            {themed ? null : <ReactionChip msg={msg} by="bot" botName={botName} />}
            {msg.via === 'routine' ? <span className="inline-flex items-center gap-1"><Icon icon={Repeat} size={12} />{t('chat.message.routine')}</span> : null}
            {/* another bot wrote it (message_bot, a group): it sits in your bubble, so say whose it is */}
            {msg.via === 'bot' && msg.from ? <span className="inline-flex items-center gap-1"><Icon icon={BotIcon} size={12} />{t('chat.message.from', { name: msg.from.name })}</span> : null}
            {themed ? <ReactionChip msg={msg} by="bot" botName={botName} /> : null}
          </div>
        ) : null}
        {pending && look ? <SendState q={pending} look={look} /> : waiting ? <WaitsForBot threadId={msg.threadId} botName={botName} /> : null}
      </div>
    </div>
  );
});
