/**
 * Compressed gateway frames through the channel (Msg.WS_ZTEXT, 2026-12-13): a frame inflates to its text, in pieces or
 * whole, and frames reach the gateway client in the order they came, plain ones behind a compressed one included.
 */
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RelaySocket, setChannelInflate } from './relaySession';

function socket(): { sock: RelaySocket; got: string[] } {
  const sock = new RelaySocket({ label: 'test' } as never, '/ws');
  const got: string[] = [];
  sock._opened();
  sock.onmessage = (e) => got.push(e.data);
  return { sock, got };
}
const bytes = (s: string) => new TextEncoder().encode(s);
const until = async (fn: () => boolean) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); };

describe('compressed frames', () => {
  it('inflates a frame, whole or in pieces, and keeps the order of the frames around it', async () => {
    const { sock, got } = socket();
    const big = JSON.stringify({ type: 'res', id: 'a', ok: true, result: 'x'.repeat(50_000) });
    const z = deflateRawSync(bytes(big));
    sock._piece(bytes('first'), true);
    sock._piece(z.subarray(0, 100), false);
    sock._piece(z.subarray(100), true, true);
    sock._piece(bytes('after'), true);
    await until(() => got.length === 3);
    expect(got).toEqual(['first', big, 'after']);
  });

  it('fails the socket on a frame that does not inflate', async () => {
    const { sock } = socket();
    let closed = false;
    sock.onclose = () => { closed = true; };
    sock._piece(bytes('not deflate at all'), true, true);
    await until(() => closed);
    expect(closed).toBe(true);
  });

  it('takes another inflater', async () => {
    setChannelInflate((d) => d.map((b) => b));
    try {
      const { sock, got } = socket();
      sock._piece(bytes('plain'), true, true);
      await until(() => got.length === 1);
      expect(got).toEqual(['plain']);
    } finally {
      const { inflateRawSync } = await import('node:zlib');
      setChannelInflate((d) => new Uint8Array(inflateRawSync(d)));
    }
  });
});
