/**
 * The avatar gallery (2026-12-07): every look a bot can wear (the shapes and the dots) drawn by the app's own
 * BotAvatar and DotAvatar, with every mood, every kind of tool step and every one-shot act to play, to preview the
 * motion. A page of its own (gallery.html, built by `pnpm gallery`), no computer needed.
 */
import { useState } from 'react';
import { BOT_COLORS, BotShape, DEFAULT_DOT, DOT_EYES, DOT_SHAPES, DOT_STATES, type DotLook, type DotState } from '@appubot/protocol';
import { BOT_ACT_NAMES, BOT_WORKS, type BotAct, type BotMood, type BotWork } from '@appubot/chat-core';
import { BotAvatar } from '../components/ui/BotAvatar';
import { DotAvatar } from '../components/ui/dots/DotAvatar';
import { playBotAct } from '../lib/botActs';

const MOODS: { id: BotMood; label: string }[] = [
  { id: 'rest', label: 'Repos' }, { id: 'listening', label: 'Écoute' }, { id: 'thinking', label: 'Réfléchit' }, { id: 'tool', label: 'Outil' },
  { id: 'typing', label: 'Écrit' }, { id: 'happy', label: 'Content' }, { id: 'needs-you', label: 'A besoin de toi' },
];
const WORKS: Record<BotWork, string> = { read: 'Lecture', code: 'Code', run: 'Commande', web: 'Web', computer: 'Écran', apps: 'Apps', team: 'Autre bot' };
const ACTS: Record<BotAct, string> = {
  yawn: 'Bâille', stretch: "S'étire", doze: 'Somnole', startle: 'Sursaute', spin: 'Tourne', giggle: 'Rigole', sad: 'Triste',
  proud: 'Fier', love: 'Amour', nod: 'Hoche la tête', wave: 'Salue', hop: 'Saute', appear: 'Apparaît',
};
const SHAPES: Record<string, string> = {
  circle: 'Rond', squircle: 'Blob', square: 'Carré', pill: 'Haricot', triangle: 'Triangle', hex: 'Trèfle', cloud: 'Nuage', drop: 'Goutte',
  egg: 'Œuf', ghost: 'Fantôme', flower: 'Fleur', shield: 'Bouclier', octagon: 'Pompon', heart: 'Cœur', diamond: 'Diamant', bell: 'Cloche',
  mushroom: 'Champignon', bear: 'Ours', cat: 'Chat', star: 'Étoile', robot: 'Robot', bunny: 'Lapin', sprout: 'Pousse', crown: 'Couronne',
};
const DOT_STATE_LABELS: Record<DotState, string> = {
  idle: 'Repos', listening: 'Écoute', thinking: 'Réfléchit', writing: 'Écrit', success: 'Content', alert: 'A besoin de toi', error: 'Erreur', asleep: 'Dort',
};

function Pill({ on, onClick, children }: { on?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`rounded-full px-3 py-1.5 text-[13px] font-medium transition-colors ${on ? 'bg-[var(--ab-fg)] text-[var(--ab-bg)]' : 'bg-[color-mix(in_srgb,var(--ab-fg)_8%,transparent)] text-[var(--ab-fg-2)] hover:bg-[color-mix(in_srgb,var(--ab-fg)_14%,transparent)]'}`}>
      {children}
    </button>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-28 shrink-0 text-[12px] font-semibold tracking-wide text-[var(--ab-muted)] uppercase">{label}</span>
      {children}
    </div>
  );
}

export function AvatarGallery() {
  const [color, setColor] = useState<string>(BOT_COLORS[1]);
  const [size, setSize] = useState(88);
  const [mood, setMood] = useState<BotMood>('rest');
  const [work, setWork] = useState<BotWork>('code');
  const [compact, setCompact] = useState(false);
  const [cheer, setCheer] = useState(0);
  const [dotState, setDotState] = useState<DotState>('idle');
  const [eyes, setEyes] = useState<DotLook['eyes']>('toon');

  return (
    <div className="min-h-screen bg-[var(--ab-bg)] px-8 py-10 text-[var(--ab-fg)]">
      <header className="mb-8">
        <h1 className="font-display text-[34px] leading-none font-semibold">Apparences et animations</h1>
        <p className="mt-2 max-w-[720px] text-[15px] text-[var(--ab-muted)]">
          Tous les looks d'un bot, dessinés par l'app elle-même. Choisis une humeur, un type de tâche, ou joue un geste ; clique sur un bot pour le faire réagir.
          Au repos, ils respirent, clignent des yeux, regardent la souris et, de temps en temps, bâillent ou s'étirent.
        </p>
      </header>

      <section className="sticky top-0 z-10 -mx-8 mb-8 flex flex-col gap-3 border-b border-[var(--ab-border)] bg-[color-mix(in_srgb,var(--ab-bg)_92%,transparent)] px-8 py-4 backdrop-blur">
        <Row label="Humeur">
          {MOODS.map((m) => <Pill key={m.id} on={mood === m.id} onClick={() => setMood(m.id)}>{m.label}</Pill>)}
          <Pill onClick={() => { setMood('rest'); setCheer((c) => c + 1); }}>Fin de tâche (saut de joie)</Pill>
        </Row>
        <Row label="Tâche (outil)">
          {BOT_WORKS.map((w) => <Pill key={w} on={mood === 'tool' && work === w} onClick={() => { setWork(w); setMood('tool'); }}>{WORKS[w]}</Pill>)}
        </Row>
        <Row label="Gestes">
          {BOT_ACT_NAMES.map((a) => <Pill key={a} onClick={() => playBotAct('*', a)}>{ACTS[a]}</Pill>)}
        </Row>
        <Row label="Couleur">
          {BOT_COLORS.map((c) => (
            <button key={c} type="button" aria-label={c} onClick={() => setColor(c)} className="size-7 rounded-full" style={{ background: c, boxShadow: color === c ? `0 0 0 2px var(--ab-bg), 0 0 0 4px ${c}` : undefined }} />
          ))}
          <span className="ms-4 text-[13px] text-[var(--ab-muted)]">Taille</span>
          <input type="range" min={20} max={160} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          <span className="w-10 text-[13px] tabular-nums text-[var(--ab-muted)]">{size}px</span>
          <label className="ms-4 flex items-center gap-2 text-[13px] text-[var(--ab-fg-2)]">
            <input type="checkbox" checked={compact} onChange={(e) => setCompact(e.target.checked)} /> Petit espace (réfléchit sans les points)
          </label>
        </Row>
      </section>

      <h2 className="mb-4 text-[20px] font-semibold">Formes ({BotShape.options.length})</h2>
      <div className="mb-14 grid gap-4" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(120, size + 40)}px, 1fr))` }}>
        {BotShape.options.map((shape) => (
          <figure key={shape} className="flex flex-col items-center gap-3 rounded-2xl bg-[color-mix(in_srgb,var(--ab-fg)_4%,transparent)] px-3 pt-6 pb-4">
            <div className="grid place-items-center" style={{ height: size + 16 }}>
              <BotAvatar bot={{ id: 'gallery-' + shape, shape, color }} size={size} mood={mood} work={mood === 'tool' ? work : undefined} compact={compact} cheerKey={cheer || undefined} />
            </div>
            <figcaption className="text-[13px] font-medium text-[var(--ab-fg-2)]">{SHAPES[shape] ?? shape}</figcaption>
          </figure>
        ))}
      </div>

      <h2 className="mb-4 text-[20px] font-semibold">Dots ({DOT_SHAPES.length} formes)</h2>
      <div className="mb-4 flex flex-col gap-3">
        <Row label="État">
          {DOT_STATES.map((s) => <Pill key={s} on={dotState === s} onClick={() => setDotState(s)}>{DOT_STATE_LABELS[s]}</Pill>)}
        </Row>
        <Row label="Yeux">
          {DOT_EYES.map((e) => <Pill key={e} on={eyes === e} onClick={() => setEyes(e)}>{e}</Pill>)}
        </Row>
      </div>
      <div className="grid gap-4" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${Math.max(120, size + 40)}px, 1fr))` }}>
        {DOT_SHAPES.map((shape) => (
          <figure key={shape} className="flex flex-col items-center gap-3 rounded-2xl bg-[color-mix(in_srgb,var(--ab-fg)_4%,transparent)] px-3 pt-6 pb-4">
            <div className="grid place-items-center" style={{ height: size + 16 }}>
              <DotAvatar look={{ ...DEFAULT_DOT, shape, eyes }} color={color} size={size} state={dotState} seed={'gallery-dot-' + shape} />
            </div>
            <figcaption className="text-[13px] font-medium text-[var(--ab-fg-2)]">{shape}</figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
