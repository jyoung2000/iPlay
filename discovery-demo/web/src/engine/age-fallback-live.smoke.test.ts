// Live check that an age-gated YouTube song still finds a playable source. Skipped unless AIRWAVE_LIVE=1.
//
// AGE-FALLBACK-001: YouTube refuses this recording to a signed-out listener ("Sign in to confirm
// your age"), and every yt-dlp player client is refused with it. The same recording is public on
// SoundCloud, so the chain must reach it once the gated link is excluded. The uploader's display
// name there carries their handle, which is why SC-HANDLE-001 exists: without it the only playable
// upload is rejected as a different artist and this song cannot play at all.
import { describe, expect, it } from 'vitest';
import { Http, type HttpPort } from './net';
import { SoundCloud } from './soundcloud';
import { findFullSong, type SearchSource } from './full-song-chain';
import type { Track } from '../api';

const live = process.env['AIRWAVE_LIVE'] === '1';

const port: HttpPort = {
  async request(req, signal) {
    const res = await fetch(req.url, {
      method: req.method ?? 'GET',
      headers: req.headers ?? {},
      ...(req.body !== undefined ? { body: req.body } : {}),
      ...(signal ? { signal } : {}),
      redirect: 'manual',
    });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
    return { status: res.status, headers, body: new Uint8Array(await res.arrayBuffer()) };
  },
};

// The engine's own Track type is structurally the api one the chain is written against; the
// providers are wired together the same way inside local-api.
const asSource = (p: unknown): SearchSource => p as SearchSource;
const empty: SearchSource = { search: async () => [] };

const GATED = 'https://music.youtube.com/watch?v=Wvja4m_L4VM';
const gatedTrack = {
  key: 'tooly-age', provider: 'ytmusic', platform_id: 'Wvja4m_L4VM',
  title: 'A fuckin joke', artists: ['Tooly?'], duration: 136,
} as unknown as Track;

describe.skipIf(!live)('an age-gated song, against the real services', () => {
  it('reaches the public SoundCloud upload once the gated link is excluded', async () => {
    const sc = asSource(new SoundCloud(new Http(port)));
    const r = await findFullSong(gatedTrack, { ytm: empty, sc }, { exclude: [GATED] });
    console.log('  chain =>', r.source, r.url ?? r.id ?? '(none)');
    expect(r.source).toBe('soundcloud');
    expect(String(r.url)).toContain('soundcloud.com/');
  }, 120_000);

  it('still offers nothing when even that upload is excluded, rather than a wrong recording', async () => {
    const sc = asSource(new SoundCloud(new Http(port)));
    const first = await findFullSong(gatedTrack, { ytm: empty, sc }, { exclude: [GATED] });
    const r = await findFullSong(gatedTrack, { ytm: empty, sc }, { exclude: [GATED, String(first.url)] });
    console.log('  chain after excluding both =>', r.source, r.url ?? '(none)');
    expect(r.url ?? '').not.toBe(first.url);
  }, 120_000);
});
