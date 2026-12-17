// The image viewer, the gallery's one host (mounted in ModalHost): the image on a backdrop that suits it (a dark logo on
// a light one, a bright photo on a deep one: lib/imageTone.ts), with zoom (wheel, buttons, double click), drag to move,
// turns, copy and download. With more than one image in the message, ‹ n / total › under it and ←/→ go round them.
// Esc, ✕ or a click outside the picture close it. Opened through `openGalleryAt` (imageGallery.ts).
// Adapted from T3 Code (MIT; see THIRD_PARTY_NOTICES.md).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronLeft, ChevronRight, Copy, Download, Maximize2, Minus, Moon, Plus, RotateCcw, RotateCw, Sun, X } from '../../components/ui/icons';
import { Icon, cn, useModalPresence } from '../../components/ui';
import { closeGallery, stepGallery, useGallery } from './imageGallery';
import { saveFromUrl } from '../../lib/downloadFile';
import { backdropFor, readTone, type Backdrop } from '../../lib/imageTone';
import { errorMessage } from '../../lib/gateway';
import { useT } from '../../lib/i18n';
import { pushToast } from '../../lib/store';

const editable = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

type Bg = 'auto' | 'dark' | 'light' | 'checker';
const BGS: Bg[] = ['auto', 'dark', 'light', 'checker'];
const ZOOM_MAX = 16;
/** a small picture is shown larger to fill the window, up to this many times its own size */
const FIT_UPSCALE = 4;
const PLAIN: Record<'dark' | 'light', Backdrop> = {
  dark: { css: 'rgb(12,12,14)', scheme: 'dark' },
  light: { css: 'rgb(244,244,242)', scheme: 'light' },
};
const CHECKER = 'conic-gradient(#3a3a3f 25%, #26262a 0 50%, #3a3a3f 0 75%, #26262a 0) 0 0 / 20px 20px';

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The picture as a PNG the clipboard takes (a JPEG or an SVG is drawn on a canvas first). */
async function copyPicture(src: string): Promise<void> {
  const res = await fetch(src);
  const blob = await res.blob();
  let png = blob;
  if (blob.type !== 'image/png') {
    const img = new Image();
    img.src = URL.createObjectURL(blob);
    try {
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || 1024;
      canvas.height = img.naturalHeight || 1024;
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      png = await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('toBlob'))), 'image/png'));
    } finally {
      URL.revokeObjectURL(img.src);
    }
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}

export function ImageGallery() {
  const open = useGallery((s) => s.gallery);
  useModalPresence(!!open);
  if (!open || typeof document === 'undefined') return null;
  return createPortal(<Viewer />, document.body);
}

function Viewer() {
  const t = useT();
  const gallery = useGallery((s) => s.gallery)!;
  const item = gallery.images[gallery.index]!;
  const count = gallery.images.length;

  const stage = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [turn, setTurn] = useState(0);
  const [smooth, setSmooth] = useState(false);
  const [bg, setBg] = useState<Bg>('auto');
  const [tone, setTone] = useState<Backdrop | null>(null);
  const [copied, setCopied] = useState(false);
  const [broken, setBroken] = useState(false);
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);

  // focus comes in with it and goes back to where it was
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    root.current?.focus();
    return () => prev?.focus?.();
  }, []);

  // a new picture starts fitted, upright, its backdrop read from its own colours
  useEffect(() => {
    setNat(null); setZoom(1); setPan({ x: 0, y: 0 }); setTurn(0); setTone(null); setBroken(false);
    let live = true;
    void readTone(item.src).then((tn) => { if (live && tn) setTone(backdropFor(tn)); });
    return () => { live = false; };
  }, [item.src]);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const read = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const quarter = turn % 2 !== 0;
  const rw = nat ? (quarter ? nat.h : nat.w) : 1;
  const rh = nat ? (quarter ? nat.w : nat.h) : 1;
  const fit = nat && box.w ? Math.min(FIT_UPSCALE, (box.w * 0.92) / rw, (box.h * 0.92) / rh) : 1;
  const scale = fit * zoom;
  const actual = fit > 0 ? 1 / fit : 1;

  const limit = useCallback((p: { x: number; y: number }, s: number) => {
    const mx = Math.max(0, (rw * s) / 2 + box.w / 2 - 80);
    const my = Math.max(0, (rh * s) / 2 + box.h / 2 - 80);
    return { x: clamp(p.x, -mx, mx), y: clamp(p.y, -my, my) };
  }, [rw, rh, box.w, box.h]);

  /** zooms to `next`, keeping the point under (px, py) (the stage's own coordinates) where it is */
  const zoomTo = useCallback((next: number, px?: number, py?: number, soft = false) => {
    const z = clamp(next, 1, ZOOM_MAX);
    setSmooth(soft);
    if (z === 1) { setZoom(1); setPan({ x: 0, y: 0 }); return; }
    const cx = (px ?? box.w / 2) - box.w / 2;
    const cy = (py ?? box.h / 2) - box.h / 2;
    const k = z / zoom;
    setPan((p) => limit({ x: cx - (cx - p.x) * k, y: cy - (cy - p.y) * k }, fit * z));
    setZoom(z);
  }, [box.w, box.h, zoom, fit, limit]);

  const rotate = (by: 1 | -1) => { setSmooth(true); setTurn((n) => n + by); setZoom(1); setPan({ x: 0, y: 0 }); };

  // the wheel zooms (a browser's passive listener can't stop the page scrolling under it)
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomTo(zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomTo, zoom]);

  const cycleBg = useCallback(() => setBg((b) => BGS[(BGS.indexOf(b) + 1) % BGS.length]!), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || editable(e.target)) return;
      if (e.key === 'Escape') { e.preventDefault(); closeGallery(); return; }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && count > 1) { e.preventDefault(); stepGallery(e.key === 'ArrowLeft' ? -1 : 1); return; }
      if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomTo(zoom * 1.4, undefined, undefined, true); }
      else if (e.key === '-') { e.preventDefault(); zoomTo(zoom / 1.4, undefined, undefined, true); }
      else if (e.key === '0') { e.preventDefault(); zoomTo(1, undefined, undefined, true); }
      else if (e.key === '1') { e.preventDefault(); zoomTo(actual, undefined, undefined, true); }
      else if (e.key.toLowerCase() === 'r') { e.preventDefault(); rotate(e.shiftKey ? -1 : 1); }
      else if (e.key.toLowerCase() === 'b') { e.preventDefault(); cycleBg(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [count, zoom, actual, zoomTo, cycleBg]);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (zoom <= 1 || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setSmooth(false);
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) setPan(limit({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y }, scale));
  };
  const onUp = () => { drag.current = null; };

  const onDouble = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    zoomTo(zoom > 1.05 ? 1 : Math.min(ZOOM_MAX, Math.max(2.5, actual)), e.clientX - r.left, e.clientY - r.top, true);
  };

  const copy = async () => {
    try {
      await copyPicture(item.src);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (e) {
      pushToast({ level: 'error', title: t('chat.viewer.copyFailed'), body: errorMessage(e) });
    }
  };

  const backdrop: Backdrop = bg === 'auto' ? tone ?? PLAIN.dark : bg === 'checker' ? PLAIN.dark : PLAIN[bg];
  const pill = 'pointer-events-auto flex items-center gap-0.5 rounded-full bg-[rgb(18,18,20)]/70 p-1 text-white shadow-[0_6px_24px_rgba(0,0,0,.35)] ring-1 ring-white/10 backdrop-blur-md';
  const tool = 'grid size-8 shrink-0 place-items-center rounded-full outline-none  hover:bg-white/15 focus-visible:bg-white/20 disabled:opacity-40';
  const bgLabel = t('chat.viewer.background', { mode: t(`chat.viewer.bg.${bg}`) });

  return (
    <div ref={root} tabIndex={-1} className="fixed inset-0 z-50 flex flex-col outline-none" role="dialog" aria-modal="true" aria-label={item.title ?? t('chat.viewer.image')}>
      <div
        ref={stage}
        className={cn('absolute inset-0 touch-none select-none overflow-hidden transition-colors duration-300', zoom > 1 ? (drag.current ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-in')}
        style={{ backgroundColor: backdrop.css }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={onDouble}
        onClick={(e) => { if (e.target === e.currentTarget && zoom <= 1 && !broken) closeGallery(); }}
      >
        <img
          key={item.src}
          src={item.src}
          alt={item.title ?? ''}
          draggable={false}
          onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth || 512, h: e.currentTarget.naturalHeight || 512 })}
          onError={() => setBroken(true)}
          style={{
            position: 'absolute', left: '50%', top: '50%', maxWidth: 'none', maxHeight: 'none',
            width: nat?.w, height: nat?.h,
            opacity: nat ? 1 : 0,
            transform: `translate(${pan.x}px, ${pan.y}px) translate(-50%, -50%) rotate(${turn * 90}deg) scale(${scale})`,
            transition: smooth ? 'transform 180ms cubic-bezier(.2,.8,.2,1)' : 'none',
            imageRendering: scale > 3 ? 'pixelated' : 'auto',
            ...(bg === 'checker' ? { background: CHECKER } : {}),
          }}
        />
        {broken ? <div className="absolute inset-0 grid place-items-center text-ui" style={{ color: backdrop.scheme === 'dark' ? '#fff' : '#111' }}>{t('chat.viewer.broken')}</div> : null}
      </div>

      <div className="pointer-events-none relative z-10 flex items-start justify-between gap-3 p-3">
        <div className={cn(pill, 'max-w-[45%] py-1 ps-3.5 pe-3')}>
          <span className="min-w-0 truncate text-ui font-medium" title={item.title}>{item.title ?? t('chat.viewer.image')}</span>
          {nat ? <span className="ms-2 shrink-0 text-note text-white/60 tabular-nums">{nat.w}×{nat.h}</span> : null}
        </div>
        <div className="flex items-center gap-2">
          <div className={pill}>
            <button type="button" className={tool} aria-label={t('chat.viewer.zoomOut')} title={t('chat.viewer.zoomOut')} onClick={() => zoomTo(zoom / 1.5, undefined, undefined, true)} disabled={zoom <= 1}><Icon icon={Minus} size={16} /></button>
            <button
              type="button"
              className="h-8 min-w-12 rounded-full px-1.5 text-note tabular-nums outline-none hover:bg-white/15 focus-visible:bg-white/20"
              aria-label={zoom > 1.05 ? t('chat.viewer.fit') : t('chat.viewer.actual')}
              title={zoom > 1.05 ? t('chat.viewer.fit') : t('chat.viewer.actual')}
              onClick={() => zoomTo(zoom > 1.05 || actual <= 1.05 ? 1 : actual, undefined, undefined, true)}
            >{Math.round(scale * 100)}%</button>
            <button type="button" className={tool} aria-label={t('chat.viewer.zoomIn')} title={t('chat.viewer.zoomIn')} onClick={() => zoomTo(zoom * 1.5, undefined, undefined, true)} disabled={zoom >= ZOOM_MAX}><Icon icon={Plus} size={16} /></button>
            <button type="button" className={tool} aria-label={t('chat.viewer.fit')} title={t('chat.viewer.fit')} onClick={() => zoomTo(1, undefined, undefined, true)}><Icon icon={Maximize2} size={15} /></button>
          </div>
          <div className={pill}>
            <button type="button" className={tool} aria-label={t('chat.viewer.rotateLeft')} title={t('chat.viewer.rotateLeft')} onClick={() => rotate(-1)}><Icon icon={RotateCcw} size={16} /></button>
            <button type="button" className={tool} aria-label={t('chat.viewer.rotateRight')} title={t('chat.viewer.rotateRight')} onClick={() => rotate(1)}><Icon icon={RotateCw} size={16} /></button>
            <button type="button" className={tool} aria-label={bgLabel} title={bgLabel} onClick={cycleBg}><Icon icon={backdrop.scheme === 'light' ? Sun : Moon} size={16} /></button>
          </div>
          <div className={pill}>
            <button type="button" className={tool} aria-label={t('chat.viewer.copy')} title={t('chat.viewer.copy')} onClick={() => void copy()}><Icon icon={copied ? Check : Copy} size={16} /></button>
            <button type="button" className={tool} aria-label={t('chat.media.download')} title={t('chat.media.download')} onClick={() => void saveFromUrl(item.src, item.title ?? 'image')}><Icon icon={Download} size={16} /></button>
            <button type="button" className={tool} aria-label={t('common.close')} title={t('common.close')} onClick={closeGallery}><Icon icon={X} size={16} /></button>
          </div>
        </div>
      </div>

      {count > 1 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center">
          <div className={pill}>
            <button type="button" className={tool} aria-label={t('chat.gallery.previous')} title={t('chat.gallery.previous')} onClick={() => stepGallery(-1)}><Icon icon={ChevronLeft} size={16} /></button>
            <span className="min-w-12 text-center text-note tabular-nums" aria-live="polite">{gallery.index + 1} / {count}</span>
            <button type="button" className={tool} aria-label={t('chat.gallery.next')} title={t('chat.gallery.next')} onClick={() => stepGallery(1)}><Icon icon={ChevronRight} size={16} /></button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
