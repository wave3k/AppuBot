/**
 * What a row or bar shows while something inside it is in use, marked on the element itself instead of matched with
 * `:has()`. An element with the class `ab-within` (a host) gets `data-expanded` while a control inside it is
 * expanded (`aria-expanded="true"`: its menu or picker open) and `data-focus-visible` while what has focus inside it
 * shows keyboard focus (`:focus-visible`). Styles read them as `data-expanded:` / `group-data-focus-visible/row:`.
 *
 * Why not Tailwind's `has-*` variants (`:has()` with an aria-expanded or :focus-visible argument): with either on the
 * page, Chromium matches styles again across the page on every change to it, so every key typed and every streamed
 * word cost a full style pass (95 ms a key in a chat; minutes of a frozen window for a reply into a long chat that is
 * drawn whole). These marks change only when focus moves or a menu opens or closes.
 */
const HOST = '.ab-within';

function hostsOf(el: Element | null): Element[] {
  const out: Element[] = [];
  for (let h = el?.closest(HOST) ?? null; h; h = h.parentElement?.closest(HOST) ?? null) out.push(h);
  return out;
}

/** Sets `attr` on exactly `next`, taking it off the hosts in `marked` that aren't; returns the new set. */
function mark(attr: string, marked: Set<Element>, next: Set<Element>): Set<Element> {
  for (const h of marked) if (!next.has(h)) h.removeAttribute(attr);
  for (const h of next) if (!marked.has(h)) h.setAttribute(attr, '');
  return next;
}

/** Starts marking hosts in `doc` (once per document); returns a stop for tests. */
export function watchWithin(doc: Document = document): () => void {
  const win = doc.defaultView;
  if (!win) return () => undefined;

  // keyboard focus: the hosts around the focused element while it shows focus
  let focused = new Set<Element>();
  const readFocus = () => {
    // (a control unmounted while expanded changes no attribute: its hosts are let go at the next focus change)
    if (open.size) readOpen();
    const el = doc.activeElement;
    const visible = !!el && el !== doc.body && el.matches(':focus-visible');
    focused = mark('data-focus-visible', focused, new Set(visible ? hostsOf(el) : []));
  };
  let frame = 0;
  // a key or a press can turn focus-visible on or off without focus moving: read it once the browser has
  const readSoon = () => { if (!frame) frame = win.requestAnimationFrame(() => { frame = 0; readFocus(); }); };
  doc.addEventListener('focusin', readFocus, true);
  doc.addEventListener('focusout', readSoon, true);
  doc.addEventListener('keydown', readSoon, true);
  doc.addEventListener('pointerdown', readSoon, true);

  // expanded: every element with aria-expanded="true", and the hosts around them
  const expanded = new Set<Element>();
  let open = new Set<Element>();
  const readOpen = () => {
    const next = new Set<Element>();
    for (const el of expanded) {
      if (!el.isConnected || el.getAttribute('aria-expanded') !== 'true') expanded.delete(el);
      else for (const h of hostsOf(el)) next.add(h);
    }
    open = mark('data-expanded', open, next);
  };
  const changes = new win.MutationObserver((records) => {
    for (const r of records) if (r.target instanceof win.Element && r.target.getAttribute('aria-expanded') === 'true') expanded.add(r.target);
    readOpen();
  });
  changes.observe(doc.documentElement, { attributes: true, attributeFilter: ['aria-expanded'], subtree: true });
  for (const el of doc.querySelectorAll('[aria-expanded="true"]')) expanded.add(el);
  readOpen();
  readFocus();

  return () => {
    doc.removeEventListener('focusin', readFocus, true);
    doc.removeEventListener('focusout', readSoon, true);
    doc.removeEventListener('keydown', readSoon, true);
    doc.removeEventListener('pointerdown', readSoon, true);
    if (frame) win.cancelAnimationFrame(frame);
    changes.disconnect();
    focused = mark('data-focus-visible', focused, new Set());
    open = mark('data-expanded', open, new Set());
  };
}
