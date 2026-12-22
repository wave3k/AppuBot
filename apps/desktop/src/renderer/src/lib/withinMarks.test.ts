// @vitest-environment happy-dom
/**
 * Hosts (`ab-within`) are marked while a control inside them is expanded or shows keyboard focus, and the renderer
 * never goes back to Tailwind's has-* variants, which made every change to the page a full style pass.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { watchWithin } from './withinMarks';

const SRC = join(__dirname, '..');
const tick = () => new Promise((r) => setTimeout(r, 0));

let stop: (() => void) | null = null;
afterEach(() => { stop?.(); stop = null; document.body.innerHTML = ''; });

function row(): { host: HTMLElement; bar: HTMLElement; button: HTMLButtonElement } {
  document.body.innerHTML = '<div class="ab-within" id="row"><span class="ab-within" id="bar"><button type="button" aria-expanded="false">⋯</button></span></div><button id="away" type="button">x</button>';
  return { host: document.getElementById('row')!, bar: document.getElementById('bar')!, button: document.querySelector('#bar button')! };
}

describe('within marks', () => {
  it('marks every host around a control while it is expanded, and lets them go when it closes or goes', async () => {
    const { host, bar, button } = row();
    stop = watchWithin(document);
    expect(host.hasAttribute('data-expanded')).toBe(false);
    button.setAttribute('aria-expanded', 'true');
    await tick();
    expect(host.hasAttribute('data-expanded')).toBe(true);
    expect(bar.hasAttribute('data-expanded')).toBe(true);
    button.setAttribute('aria-expanded', 'false');
    await tick();
    expect(host.hasAttribute('data-expanded')).toBe(false);
    expect(bar.hasAttribute('data-expanded')).toBe(false);
    button.setAttribute('aria-expanded', 'true');
    await tick();
    button.remove();
    document.getElementById('away')!.focus();
    expect(bar.hasAttribute('data-expanded')).toBe(false);
  });

  it('marks a control already expanded when it starts', () => {
    const { host, button } = row();
    button.setAttribute('aria-expanded', 'true');
    stop = watchWithin(document);
    expect(host.hasAttribute('data-expanded')).toBe(true);
  });

  it('marks the hosts around the focused element only while it shows keyboard focus', () => {
    const { host, bar, button } = row();
    stop = watchWithin(document);
    const visible = (on: boolean) => { button.matches = ((sel: string) => (sel === ':focus-visible' ? on : Element.prototype.matches.call(button, sel))) as typeof button.matches; };
    visible(true);
    button.focus();
    expect(host.hasAttribute('data-focus-visible')).toBe(true);
    expect(bar.hasAttribute('data-focus-visible')).toBe(true);
    document.getElementById('away')!.focus();
    expect(host.hasAttribute('data-focus-visible')).toBe(false);
    visible(false);
    button.focus();
    expect(host.hasAttribute('data-focus-visible')).toBe(false);
  });

  it('the stop takes every mark off', async () => {
    const { host, button } = row();
    stop = watchWithin(document);
    button.setAttribute('aria-expanded', 'true');
    await tick();
    stop();
    stop = null;
    expect(host.hasAttribute('data-expanded')).toBe(false);
  });
});

/** the variant's name, built so Tailwind's scan of this file never finds it and writes its rules */
const HAS_VARIANT = new RegExp(`(^|[\\s'"\`:])(group-|peer-)?${'ha'}s-\\[`);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(tsx?|css)$/.test(e.name) ? [p] : [];
  });
}

describe('no has-* variants', () => {
  it('the renderer uses ab-within marks instead of Tailwind has-* variants', () => {
    const hits = sources(SRC).flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((line, i) => (HAS_VARIANT.test(line) ? [`${relative(SRC, f)}:${i + 1}`] : [])));
    expect(hits).toEqual([]);
  });

  it('CSS never matches :has() on bare focus or an expanded control (one keyed to a class, like .x:has(.y:focus-visible), stays cheap)', () => {
    const css = sources(SRC).filter((f) => f.endsWith('.css'));
    const hits = css.flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((line, i) => (/:has\(\s*(:focus|\[aria-expanded)/.test(line) ? [`${relative(SRC, f)}:${i + 1}`] : [])));
    expect(hits).toEqual([]);
  });
});
