// EXPLICIT-PREFER-001 against real YouTube Music. Skipped unless AIRWAVE_LIVE=1.
// Measured 2026-12-05: YouTube Music lists WAP and Not Like Us in both versions (same length, its E badge on one).
// With "Prefer explicit versions" on, the clean entry plays the explicit recording; off, it plays itself.
import { expect, it } from 'vitest';
import { LocalApi } from './local-api';
import type { HttpPort } from './net';
import { MemoryBackend, Store } from './store';

const port: HttpPort = {
  async request(req, signal) {
    const res = await fetch(req.url, { method: req.method ?? 'GET', headers: req.headers ?? {}, ...(req.body !== undefined ? { body: req.body } : {}), ...(signal ? { signal } : {}), redirect: 'manual' });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
    return { status: res.status, headers, body: new Uint8Array(await res.arrayBuffer()) };
  },
};

const CLEAN = [
  { key: 'wap-clean', provider: 'ytmusic', platform_id: 'Y3SKjM_2M5k', title: 'WAP (feat. Megan Thee Stallion)', artists: ['Cardi B', 'Megan Thee Stallion'], duration: 188, explicit: false },
  { key: 'nlu-clean', provider: 'ytmusic', platform_id: 'Xx1SrbxH1JU', title: 'Not Like Us', artists: ['Kendrick Lamar'], duration: 275, explicit: false },
];

it.skipIf(process.env['AIRWAVE_LIVE'] !== '1')('a clean YouTube Music entry plays its explicit version only while preferred', async () => {
  const api = new LocalApi({ store: await Store.open(new MemoryBackend()), encoder: null, spotifySearch: () => async () => [], port });
  for (const track of CLEAN) {
    expect((await api.handle('POST', '/api/full-song', { track })).body).toEqual({ id: track.platform_id, source: 'own' });
  }
  await api.handle('PUT', '/api/settings', { prefer_explicit: true });
  for (const track of CLEAN) {
    const r = (await api.handle('POST', '/api/full-song', { track })).body as { id: string | null; source: string };
    expect(r.id).toBeTruthy();
    expect(r.id).not.toBe(track.platform_id);
    const rows = await (api as unknown as { ytm: { search(q: string, n: number): Promise<{ platform_id: string; explicit: boolean | null }[]> } }).ytm.search(`${track.artists[0]} ${track.title}`, 8);
    expect(rows.find((x) => x.platform_id === r.id)?.explicit).toBe(true);
  }
}, 180_000);

it.skipIf(process.env['AIRWAVE_LIVE'] !== '1')('the preference adds no wait to a lookup (median of 5 songs, fresh engine each time)', async () => {
  const songs = [
    { title: 'Not Like Us', artists: ['Kendrick Lamar'], duration: 274 },
    { title: 'WAP (feat. Megan Thee Stallion)', artists: ['Cardi B'], duration: 187 },
    { title: 'HUMBLE.', artists: ['Kendrick Lamar'], duration: 177 },
    { title: 'Without Me', artists: ['Eminem'], duration: 290 },
    { title: 'Blinding Lights', artists: ['The Weeknd'], duration: 200 },
  ];
  const time = async (prefer: boolean) => {
    const out: number[] = [];
    for (const [i, t] of songs.entries()) {
      const api = new LocalApi({ store: await Store.open(new MemoryBackend()), encoder: null, spotifySearch: () => async () => [], port });
      if (prefer) await api.handle('PUT', '/api/settings', { prefer_explicit: true });
      const t0 = performance.now();
      await api.handle('POST', '/api/full-song', { track: { key: `t${i}`, provider: 'deezer', platform_id: String(i), ...t } });
      out.push(performance.now() - t0);
    }
    return out.sort((a, b) => a - b);
  };
  await time(false); // warm the connection
  const off = await time(false), on = await time(true);
  console.log(`LOOKUP-MS off ${off.map(Math.round).join(',')} | on ${on.map(Math.round).join(',')}`);
  expect(on[2]!).toBeLessThan(off[2]! * 1.35 + 150);
}, 240_000);

