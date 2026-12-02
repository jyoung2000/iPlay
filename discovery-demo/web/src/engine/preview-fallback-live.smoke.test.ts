// Live check that the Iron Veil track reaches a preview when nothing playable is left.
// Skipped unless AIRWAVE_LIVE=1.
//
// PREVIEW-FALLBACK-002: on the phone the chain first offered a SoundCloud candidate whose download
// then failed ("Requested format is not available"), and with that candidate excluded no preview
// followed. This drives the REAL chain against the real catalogues — no fixture — which is the very
// path the mocked harness replaced and the path the phone runs.
import { describe, expect, it } from 'vitest';
import { Http, type HttpPort } from './net';
import { SoundCloud } from './soundcloud';
import { AppleMusic } from './apple';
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

const asSource = (p: unknown): SearchSource => p as SearchSource;
const empty: SearchSource = { search: async () => [] };

/** The owner's track: age-gated on YouTube under every client. */
const ironVeil = {
  key: 'iron veil|what a fucking joke|',
  provider: 'ytmusic',
  platform_id: 'VHK7qgiUwcw',
  title: 'What A Fucking Joke',
  artists: ['Iron Veil'],
  duration: 262,
} as unknown as Track;

describe.skipIf(!live)('the preview leg, against the real catalogues', () => {
  it('falls back to the public Apple preview when no platform holds the full recording', async () => {
    const apple = asSource(new AppleMusic(new Http(port)));
    const r = await findFullSong(ironVeil, { ytm: empty, sc: empty, apple }, { avoidYouTube: true });
    console.log('  chain =>', r.source, r.preview ? `${r.preview.provider}:${r.preview.url.slice(0, 60)}` : '(no preview)');
    expect(r.preview?.url).toContain('audio-ssl.itunes.apple.com');
  }, 120_000);

  it('still offers the preview when a matching SoundCloud upload has just failed', async () => {
    const apple = asSource(new AppleMusic(new Http(port)));
    const sc = asSource(new SoundCloud(new Http(port)));
    // What the phone found and then could not download: excluded on the retry, as the app does.
    const dead = ['https://soundcloud.com/'];
    const r = await findFullSong(ironVeil, { ytm: empty, sc, apple }, { avoidYouTube: true, exclude: dead });
    console.log('  chain =>', r.source, r.preview ? `${r.preview.provider}:${r.preview.url.slice(0, 60)}` : '(no preview)');
    expect(r.preview?.url).toContain('audio-ssl.itunes.apple.com');
  }, 120_000);

  it('reports exactly what the chain offers for an ordinary pop track (Get Me Bodied)', async () => {
    const apple = asSource(new AppleMusic(new Http(port)));
    const sc = asSource(new SoundCloud(new Http(port)));
    const track = {
      key: 'beyonce|get me bodied|', provider: 'deezer', platform_id: '3135556',
      title: 'Get Me Bodied', artists: ['Beyoncé'], duration: 217,
    } as unknown as Track;
    const r = await findFullSong(track, { ytm: empty, sc, apple }, {});
    console.log('  chain =>', JSON.stringify({
      id: r.id, source: r.source, url: r.url ?? null,
      preview: r.preview ? { provider: r.preview.provider, url: r.preview.url.slice(0, 80), absolute: /^https?:\/\//.test(r.preview.url) } : null,
    }));
    if (r.preview) expect(r.preview.url.startsWith('https://')).toBe(true);
  }, 120_000);
});
