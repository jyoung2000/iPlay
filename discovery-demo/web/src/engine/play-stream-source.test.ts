// @vitest-environment happy-dom
/**
 * PLAY-STREAM-001 (owner, 2026-12-02): a play press must sound at once from the song's own source, not wait
 * on its download. The engine streams a chosen song from `source` while its file downloads (STREAM-DL-001,
 * `EnginePlayer.playFromSource`), but only when that link is on the yt-dlp allowlist (`Streams.streamable`,
 * which mirrors `urlAllowedFor('yt-dlp', …)`). A YouTube Music track's streamable source is its watch URL, so
 * `engineSong` hands that over whenever the page's own link is not something the engine can stream.
 */
import { describe, expect, it } from 'vitest';
import { engineSong } from './native-engine';
import { sourceUrlFor } from './local-audio';
import { streamableSource } from './stream-pick';
import type { Track } from '../api';

const track = (over: Partial<Track> = {}): Track =>
  ({ id: 'i', provider: 'ytmusic', platform_id: 'abcdefghijk', key: 'k1', title: 'Song', artist: 'A', duration: 180, ...over }) as Track;

const WATCH = 'https://music.youtube.com/watch?v=abcdefghijk';
const DEEZER_PREVIEW = 'https://cdns-preview-9.dzcdn.net/stream/abcdef.mp3';
const PREVIEW_ROUTE = '/api/preview/deezer/123';
const SOUNDCLOUD = 'https://soundcloud.com/artist/track';

describe('PLAY-STREAM-001: the source the page hands the engine', () => {
  it('passes the selected imported document straight to the native folder resolver', () => {
    const url = 'imported:content://provider/tree/Music/document/Music%2Fa.mp3';
    const file = track({ provider: 'imported' as Track['provider'], url, platform_id: 'a' });
    expect(engineSong(file, false, url).source).toBe(url);
    expect(engineSong(file, true, url).source).toBe(url);
    expect(engineSong(file, true, url + 'other').source).toBeNull();
    expect(engineSong(track(), false, url).source).toBe(WATCH);
    for (const bad of ['imported:file:///a', url + ' ', url + 'x'.repeat(2000)]) {
      expect(engineSong({ ...file, url: bad }, true, bad).source).toBeNull();
    }
  });

  it('derives the watch URL for a YouTube Music track the page holds no link for', () => {
    expect(sourceUrlFor('abcdefghijk')).toBe(WATCH);
    expect(engineSong(track(), false, null).source).toBe(WATCH);
  });

  it('preserves direct public audio but resolves browser-only routes through the recording source', () => {
    expect(engineSong(track(), false, DEEZER_PREVIEW).source).toBe(DEEZER_PREVIEW);
    expect(engineSong(track(), false, PREVIEW_ROUTE).source).toBe(WATCH);
  });

  it('keeps a link the engine can already stream, whatever platform found it', () => {
    expect(engineSong(track(), false, WATCH).source).toBe(WATCH);
    expect(engineSong(track(), false, SOUNDCLOUD).source).toBe(SOUNDCLOUD);
    expect(engineSong(track(), true, WATCH).source).toBe(WATCH);
  });

  it('keeps trusted preview audio even when ready, without authorizing a relative API route', () => {
    // Preview audio is now opened directly by Android's decoder, not by yt-dlp or a browser deck.
    expect(streamableSource(DEEZER_PREVIEW)).toBe(false);
    expect(streamableSource(PREVIEW_ROUTE)).toBe(false);
    expect(engineSong(track(), true, DEEZER_PREVIEW).source).toBe(DEEZER_PREVIEW);
    expect(engineSong(track(), true, PREVIEW_ROUTE).source).toBe(WATCH);
    expect(engineSong(track({ provider: 'deezer', platform_id: 'p' }), true, DEEZER_PREVIEW).source).toBe(DEEZER_PREVIEW);
    expect(engineSong(track({ provider: 'apple', platform_id: 'p' }), true, PREVIEW_ROUTE).source).toBeNull();
  });

  it('leaves a track with no YouTube Music id alone', () => {
    expect(engineSong(track({ provider: 'deezer', platform_id: 'p' }), false, null).source).toBeNull();
    expect(engineSong(track({ provider: 'deezer', platform_id: 'p' }), false, WATCH).source).toBe(WATCH);
    // A platform id that is not a YouTube video id derives no watch URL.
    expect(engineSong(track({ platform_id: 'not-an-id' }), false, null).source).toBeNull();
  });
});
