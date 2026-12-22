#!/usr/bin/env node
/**
 * Model tokens of what the computer-use bench's tasks sent back to the model: counts every tool result of a
 * transcript (results/<label>-<platform>-transcripts.json: the text and the picture, as the model gets them) with
 * the provider's own token counter.
 *
 *   ANTHROPIC_API_KEY=... node bench/computer/tokens.mjs results/before-linux-transcripts.json [results/after-…] [--model <id>]
 *
 * One line per task and way: its tool calls, and the tokens of the text and of the pictures that came back.
 */
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const at = args.indexOf('--model');
const model = at >= 0 ? args[at + 1] : process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-5-5';
const files = args.filter((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1));
const key = process.env.ANTHROPIC_API_KEY;
if (!files.length || !key) { console.error('usage: ANTHROPIC_API_KEY=... tokens.mjs <transcripts.json> [...] [--model id]'); process.exit(1); }
const WAYS = { steps: 'one call per action', batch: 'batched', waits: 'batched, waiting in the batch', looks: 'one call per action, looking again after each scroll' };

async function count(content) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch('https://api.anthropic.com/v1/messages/count_tokens', {
      method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content }] }),
    });
    if (r.ok) return (await r.json()).input_tokens;
    if (attempt < 4 && (r.status === 429 || r.status >= 500)) { await new Promise((done) => setTimeout(done, 1500 * (attempt + 1))); continue; }
    throw new Error('count_tokens ' + r.status + ': ' + (await r.text()).slice(0, 300));
  }
}

// what an empty message costs by itself, taken off every count
const base = await count([{ type: 'text', text: '.' }]);
console.log('model ' + model + '\n');
console.log('| run | target | task | way | tool calls | text tokens | picture tokens | tokens back in all |');
console.log('|---|---|---|---|---|---|---|---|');
for (const file of files) {
  const t = JSON.parse(readFileSync(file, 'utf8'));
  for (const run of t.transcripts) {
    let text = 0;
    let pictures = 0;
    for (const trip of run.trips) {
      if (trip.text) text += Math.max(0, (await count([{ type: 'text', text: trip.text }])) - base + 1);
      if (trip.image) pictures += Math.max(0, (await count([{ type: 'image', source: { type: 'base64', media_type: trip.image.mimeType, data: trip.image.data } }, { type: 'text', text: '.' }])) - base);
    }
    console.log('| ' + [t.label, run.target, run.task, WAYS[run.way] ?? run.way, run.trips.length, text, pictures, text + pictures].join(' | ') + ' |');
  }
}
