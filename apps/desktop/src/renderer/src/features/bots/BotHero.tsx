/**
 * The top of a bot's side panel: its avatar, name and job, each changed where it stands (there is no editor dialog).
 * Under the pointer a light rounded-rect fill shows behind the avatar, darker while its picker is open (no pencil, and
 * no ring round the avatar's outline, which stayed put while the avatar moved: the owner's call, 2026-11-27), and a
 * click opens the look picker (shape, a saved or generated character, an accessory, colour) in a popover under it; every pick
 * applies at once, so the avatar is its own preview. The name and the job turn into a field on a click: Enter or
 * leaving saves, Esc puts it back.
 */
import { useEffect, useRef, useState } from 'react';
import { BOT_TITLE_MAX, type Bot } from '@appubot/protocol';
import { BotAvatar, Popover, TitleTag, cn } from '../../components/ui';
import { updateBot } from '../../lib/actions';
import { CharacterPicker, type Look } from './CharacterPicker';
import { useT } from '../../lib/i18n';

const NAME_MAX = 60;
const JOB_MAX = 120;

function HeroAvatar({ bot, working }: { bot: Bot; working: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  // the avatar cheers at each pick
  const [cheer, setCheer] = useState<number | undefined>(undefined);
  useEffect(() => { setOpen(false); setCheer(undefined); }, [bot.id]);
  const pick = (patch: Partial<Look>) => {
    void updateBot(bot, patch, { errorTitle: t('bots.look.saveFailed') });
    setCheer((n) => (n ?? 0) + 1);
  };
  return (
    <span ref={anchor} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={t('bots.look.change', { name: bot.name })}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(
          'no-drag relative inline-flex rounded-[24px] p-2 outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ab-ring)]',
          open ? 'bg-[color-mix(in_srgb,var(--ab-fg)_9%,transparent)]' : 'hover:bg-[color-mix(in_srgb,var(--ab-fg)_5%,transparent)]',
        )}
      >
        <BotAvatar bot={bot} size={72} mood={working ? 'working' : 'rest'} cheerKey={cheer} className="ab-bot-calm" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} side="bottom" align="start" label={t('bots.look.of', { name: bot.name })} className="squircle w-[348px] rounded-card">
        <div className="overflow-y-auto p-3.5">
          <CharacterPicker
            value={{ shape: bot.shape, characterId: bot.characterId ?? '', color: bot.color, dot: bot.dot ?? '', accessory: bot.accessory ?? '' }}
            onChange={pick}
            providerId={bot.providerId}
            modelId={bot.modelId}
            botId={bot.id}
            open={open}
          />
        </div>
      </Popover>
    </span>
  );
}

/** A line of the hero that is a field once clicked: the name, the job. */
function InlineField({ value, placeholder, label, max, required, tag, onSave, className }: {
  value: string;
  /** what an empty one reads (a job not written yet) */
  placeholder?: string;
  label: string;
  max: number;
  /** an empty edit is put back instead of saved (a bot keeps its name) */
  required?: boolean;
  /** shown as the title tag it is everywhere else (the roster, the chat header) */
  tag?: boolean;
  onSave: (next: string) => void;
  /** the line's type, on both the text and the field */
  className: string;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  /** the edit ended (saved or cancelled): the blur of the field going away must not save it again */
  const ended = useRef(false);
  const start = () => { ended.current = false; setDraft(value); setEditing(true); };
  useEffect(() => { if (editing) requestAnimationFrame(() => input.current?.select()); }, [editing]);
  const end = (save: boolean) => {
    if (ended.current) return;
    ended.current = true;
    setEditing(false);
    const next = draft.replace(/\s+/g, ' ').trim();
    if (save && next !== value && (next || !required)) onSave(next);
  };
  if (editing) {
    return (
      <input
        ref={input}
        value={draft}
        maxLength={max}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => end(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); end(true); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); }
        }}
        className={cn('ab-pill no-drag squircle h-7 w-full rounded-control-sm bg-fg/[.06] px-3 text-center outline-none placeholder:text-muted/70 focus:shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--ab-fg)_22%,transparent)]', className)}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={start}
      aria-label={t('bots.field.change', { label, value: value || placeholder || '' })}
      className={cn('no-drag squircle min-h-7 max-w-full rounded-control-sm px-2 py-0.5 text-center outline-none hover:bg-fg/5 focus-visible:shadow-[0_0_0_2px_var(--ab-ring)]', className)}
    >
      {value ? tag ? <TitleTag title={value} className="max-w-full rounded-[6px] px-2 text-ui leading-[22px]" /> : <span className="line-clamp-2 [overflow-wrap:anywhere]">{value}</span> : <span className="text-muted/70">{placeholder}</span>}
    </button>
  );
}

export function BotHero({ bot, working }: { bot: Bot; working: boolean }) {
  const t = useT();
  return (
    <div className="flex w-full flex-col items-center">
      <HeroAvatar bot={bot} working={working} />
      <div className="mt-1.5 flex w-full max-w-[20rem] flex-col items-center gap-0.5">
        <InlineField
          key={`name:${bot.id}`}
          value={bot.name}
          label={t('bots.name')}
          max={NAME_MAX}
          required
          onSave={(name) => void updateBot(bot, { name }, { errorTitle: t('bots.renameFailed') })}
          className="font-display text-title font-medium tracking-heading text-fg"
        />
        <InlineField
          key={`title:${bot.id}`}
          value={bot.title ?? ''}
          placeholder={t('bots.title.placeholder')}
          label={t('bots.title')}
          max={BOT_TITLE_MAX}
          tag
          onSave={(title) => void updateBot(bot, { title }, { errorTitle: t('bots.title.saveFailed') })}
          className="text-ui leading-snug font-medium text-fg-2"
        />
        <InlineField
          key={`job:${bot.id}`}
          value={bot.job ?? ''}
          placeholder={t('bots.job.placeholder')}
          label={t('bots.job')}
          max={JOB_MAX}
          onSave={(job) => void updateBot(bot, { job }, { errorTitle: t('bots.job.saveFailed') })}
          className="text-ui leading-snug text-muted"
        />
      </div>
    </div>
  );
}
