/**
 * The approval level as a menu: the shared two-line menu row per level (its icon, title and a short line), the
 * current one with a ✓. AppuBot offers four (Ask, Edits, Auto, Full access); their names and lines are the agent runtime's
 * (`PROVIDER_MODES`, through the modes a session or `providers.choices` reports), only the icons are chosen here.
 * Used by the composer (the running thread, changeable mid-turn), the bot editor and Settings' default.
 */
import { useRef, useState, type KeyboardEvent } from 'react';
import type { ApprovalLevel, SessionMode } from '@appubot/protocol';
import { genericModeId, modeText, permissionModeKind, shownMode } from '@appubot/chat-core';
import { Check, ChevronDown, Pencil, ShieldQuestion, Sparkles, Zap, type IconComponent } from '../../components/ui/icons';
import { Icon, MENU_ICON_SIZE, MENU_ICON_STROKE, MENU_ITEM_IDLE, MENU_ITEM_TALL, Popover, cn } from '../../components/ui';
import { CHROME_TRIGGER, FIELD_TRIGGER } from './ModelPicker';
import { useChoices } from './useChoices';
import { t, useT } from '../../lib/i18n';

export const LEVEL_ICON: Record<ApprovalLevel, IconComponent> = { ask: ShieldQuestion, edits: Pencil, auto: Sparkles, full: Zap };
/** before the agent has said which modes it has */
const LEVEL_FALLBACK = { ask: 'shared.mode.ask', edits: 'shared.mode.edits', auto: 'shared.mode.auto', full: 'shared.mode.bypass' } as const;

const iconOf = (id: string): IconComponent => LEVEL_ICON[permissionModeKind(id) ?? 'auto'];

/** A mode as AppuBot's own level, stored as Claude Code's id (`default`, `acceptEdits`, `auto`, `bypassPermissions`); '' when it is none. */
export function genericMode(id: string): string {
  return permissionModeKind(id) ? genericModeId(id) : '';
}

export function PermissionPicker({ providerId, value, onChange, modes: own, generic, variant = 'field', side = 'bottom', align = 'start', label = t('bots.panel.permissions'), className }: {
  providerId: string;
  value: string;
  onChange: (modeId: string) => void;
  /** the thread's own modes (the composer); otherwise read with `useChoices` */
  modes?: SessionMode[];
  /** store the pick as Claude Code's id (`default`, `acceptEdits`, `auto`, `bypassPermissions`), as Settings' default is */
  generic?: boolean;
  variant?: 'chrome' | 'field';
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  label?: string;
  className?: string;
}) {
  const tr = useT();
  const read = useChoices(providerId, !own);
  const modes = (own ?? read.modes).map(modeText);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const shown = shownMode(modes, value);
  const current = modes.find((m) => m.id === shown);
  const kind = permissionModeKind(shown);
  // while the agent's own list is read, a known level already has its name: the label doesn't change under the pointer
  const name = current?.name ?? (kind ? tr(LEVEL_FALLBACK[kind]) : read.loading && !own ? tr('groups.loading') : value || tr('agents.mode.default'));
  const pickable = modes.length > 1 || (modes.length === 1 && !current);

  const content = (
    <>
      <Icon icon={iconOf(shown)} size={variant === 'chrome' ? 14 : 15} className={cn('shrink-0', variant === 'field' && 'text-fg-2')} />
      <span className="min-w-0 truncate">{name}</span>
    </>
  );

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };

  if (!pickable) {
    return variant === 'chrome'
      ? <span className={cn(CHROME_TRIGGER, 'hover:bg-transparent hover:text-muted', className)}>{content}</span>
      : <span className={cn('inline-flex w-full min-w-0', className)}><button type="button" disabled aria-label={label} className={FIELD_TRIGGER}>{content}</button></span>;
  }

  return (
    <>
      <span ref={anchor} className={cn('inline-flex min-w-0', variant === 'field' && 'w-full', className)}>
        <button
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={variant === 'chrome' ? cn(CHROME_TRIGGER, kind === 'full' && 'text-accent hover:text-accent aria-expanded:text-accent') : FIELD_TRIGGER}
        >
          {content}
          <Icon icon={ChevronDown} size={variant === 'chrome' ? 12 : 14} className={cn('shrink-0 text-muted', variant === 'chrome' ? 'opacity-70' : 'ms-auto')} />
        </button>
      </span>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} side={side} align={align} label={label} className="squircle w-[300px] rounded-menu">
        <div ref={panel} role="menu" aria-label={label} onKeyDown={onKey} className="flex flex-col gap-0.5 p-[5px]">
          {modes.map((m, i) => {
            const on = m.id === shown;
            return (
              <button
                key={m.id}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                autoFocus={on || (!current && i === 0)}
                onClick={() => { setOpen(false); if (!on) onChange(generic ? genericModeId(m.id) : m.id); }}
                className={cn(MENU_ITEM_TALL, MENU_ITEM_IDLE)}
              >
                <Icon icon={iconOf(m.id)} size={MENU_ICON_SIZE} strokeWidth={MENU_ICON_STROKE} className="mt-0.5 text-muted" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-copy">{m.name}</span>
                  {m.description ? <span className="block truncate text-note text-muted">{m.description}</span> : null}
                </span>
                {on ? <Icon icon={Check} size={14} className="mt-[3px] -me-0.5 text-fg" /> : null}
              </button>
            );
          })}
        </div>
      </Popover>
    </>
  );
}
