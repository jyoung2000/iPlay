// Opt-in real-provider smoke for the two recordings the owner reported as preview-only.
// AIRWAVE_LIVE=1 exercises the same LocalApi full-song route the Play button calls.
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import type { HttpPort } from './net';

const live = process.env['AIRWAVE_LIVE'] === '1';
const port: HttpPort = {
  async request(req, signal) {
    const response = await fetch(req.url, {
      method: req.method ?? 'GET', headers: req.headers ?? {},
      ...(req.body !== undefined ? { body: req.body } : {}),
      ...(signal ? { signal } : {}), redirect: 'manual',
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
    return { status: response.status, headers, body: new Uint8Array(await response.arrayBuffer()) };
  },
};

const songs = [
  { key: 'migos|walk it talk it|', title: 'Walk It Talk It', artist: 'Migos', artists: ['Migos', 'Drake'], duration: 276, provider: 'deezer', platform_id: '0' },
  { key: 'gucci mane|wake up in the sky|', title: 'Wake Up in the Sky', artist: 'Gucci Mane', artists: ['Gucci Mane', 'Bruno Mars', 'Kodak Black'], duration: 205, provider: 'deezer', platform_id: '0' },
];

describe.skipIf(!live)('full recording, real providers', () => {
  for (const track of songs) {
    it(`searches the public full sources for ${track.title} before a preview`, { timeout: 120_000 }, async () => {
      const api = new LocalApi({ store: await Store.open(new MemoryBackend()), port, encoder: null, spotifySearch: () => async () => [] });
      const result = await api.handle('POST', '/api/full-song', { track, retry: true });
      const body = result.body as { id?: string | null; url?: string | null; source?: string; preview?: unknown };
      expect(result.status).toBe(200);
      expect(body.id || body.url, `${track.title}: no full recording from the real providers`).toBeTruthy();
    });
  }
});
