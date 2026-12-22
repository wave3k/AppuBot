// node bench/agent/report.mjs <before.json> <after.json> [more.json…]: per task, the mean time, model turns and successes of
// each run, and how many times faster each later run is than the first
import { readFileSync } from 'node:fs';
const runs = process.argv.slice(2).map((p) => ({ p, r: JSON.parse(readFileSync(p, 'utf8')) }));
const tasks = [...new Set(runs.flatMap(({ r }) => r.samples.map((s) => s.task)))];
const stat = (r, t) => { const s = r.samples.filter((x) => x.task === t); const m = (f) => s.reduce((a, x) => a + f(x), 0) / (s.length || 1);
  return { n: s.length, ok: s.filter((x) => x.ok).length, wall: m((x) => x.wallMs) / 1000, turns: m((x) => x.turns), tool: m((x) => x.toolMs) / 1000, model: m((x) => x.modelMs) / 1000 }; };
const head = ['task', ...runs.map(({ r }) => `${r.label}: time · turns · ok`)];
if (runs.length > 1) head.push(...runs.slice(1).map(({ r }) => `${runs[0].r.label}→${r.label}`));
const rows = [head, head.map(() => '---')];
const tot = runs.map(() => ({ wall: 0, turns: 0, ok: 0, n: 0 }));
for (const t of tasks) {
  const st = runs.map(({ r }) => stat(r, t));
  st.forEach((s, i) => { tot[i].wall += s.wall; tot[i].turns += s.turns; tot[i].ok += s.ok; tot[i].n += s.n; });
  rows.push([t, ...st.map((s) => `${s.wall.toFixed(1)} s · ${s.turns.toFixed(1)} · ${s.ok}/${s.n}`), ...st.slice(1).map((s) => `${(st[0].wall / s.wall).toFixed(2)}x`)]);
}
rows.push(['**mean**', ...tot.map((x) => `**${(x.wall / tasks.length).toFixed(1)} s · ${(x.turns / tasks.length).toFixed(1)} · ${x.ok}/${x.n}**`), ...tot.slice(1).map((x) => `**${(tot[0].wall / x.wall).toFixed(2)}x**`)]);
console.log(rows.map((r) => '| ' + r.join(' | ') + ' |').join('\n'));
