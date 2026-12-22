/**
 * The pictures a bot gets, as JPEG, where Electron's nativeImage isn't there (this bench runs the core under Node, as an
 * AppuBot Cloud computer does): sharp on a worker thread, waited for in place, because the core's ImageCodec is
 * synchronous. sharp is loaded from SHARP_DIR (a node_modules folder with it) or by name; without it the codec answers
 * null and pictures go out as PNG, as they came.
 */
import { Worker } from 'node:worker_threads';
import type { ImageCodec } from '../../src/main/core/context';

const WORKER = String.raw`
const { workerData, parentPort } = require('node:worker_threads');
const { createRequire } = require('node:module');
const path = require('node:path');
const load = () => { try { return workerData.dir ? createRequire(path.join(workerData.dir, 'x.js'))('sharp') : require('sharp'); } catch { return null; } };
const sharp = load();
const head = new Int32Array(workerData.shared, 0, 4);
const body = new Uint8Array(workerData.shared, 16);
parentPort.on('message', async ({ data, maxDim, quality }) => {
  try {
    if (!sharp) throw new Error('no sharp');
    const out = await sharp(Buffer.from(data, 'base64')).resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: Math.round(quality * 100), mozjpeg: false }).toBuffer({ resolveWithObject: true });
    body.set(out.data, 0);
    head[1] = out.data.length; head[2] = out.info.width; head[3] = out.info.height;
    Atomics.store(head, 0, 1);
  } catch { Atomics.store(head, 0, 2); }
  Atomics.notify(head, 0);
});
`;

export function sharpCodec(dir = process.env.SHARP_DIR): ImageCodec & { close(): void } {
  const shared = new SharedArrayBuffer(16 + 32 * 1024 * 1024);
  const head = new Int32Array(shared, 0, 4);
  const body = new Uint8Array(shared, 16);
  const worker = new Worker(WORKER, { eval: true, workerData: { shared, dir } });
  worker.unref();
  let dead = false;
  worker.on('error', () => { dead = true; });
  return {
    close: () => { void worker.terminate(); dead = true; },
    encode(base64, { maxDim, quality }) {
      if (dead) return null;
      Atomics.store(head, 0, 0);
      worker.postMessage({ data: base64, maxDim, quality });
      if (Atomics.wait(head, 0, 0, 5000) === 'timed-out' || Atomics.load(head, 0) !== 1) return null;
      return { data: Buffer.from(body.subarray(0, head[1])).toString('base64'), mimeType: 'image/jpeg', width: head[2]!, height: head[3]! };
    },
  };
}
