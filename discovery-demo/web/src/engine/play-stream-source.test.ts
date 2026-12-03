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
import type { Track } from '../api';

const track = (over: Partial<Track> = {}): Track =>
  ({ id: 'i', provider: 'ytmusic', platform_id: 'abcdefghijk', key: 'k1', title: 'Song', artist: 'A', duration: 180, ...over }) as Track;

const WATCH = 'https://music.youtube.com/watch?v=abcdefghijk';
const DEEZER_PREVIEW = 'https://cdns-preview-9.dzcdn.net/stream/abcdef.mp3';
const SOUNDCLOUD = 'https://soundcloud.com/artist/track';

describe('PLAY-STREAM-001: the source the page hands the engine', () => {
  it('derives the watch URL for a YouTube Music track the page holds no link for', () => {
    expect(sourceUrlFor('abcdefghijk')).toBe(WATCH);
    expect(engineSong(track(), false, null).source).toBe(WATCH);
  });

  it('replaces a link the engine cannot stream with the track\u2019s watch URL', () => {
    // The trap the owner hit: a resolved link only a browser could play (a preview CDN) left the engine
    // nothing to stream from, so a play press waited out the file download instead.
    expect(engineSong(track(), false, DEEZER_PREVIEW).source).toBe(WATCH);
  });

  it('keeps a link the engine can already stream, whatever platform found it', () => {
    expect(engineSong(track(), false, WATCH).source).toBe(WATCH);
    expect(engineSong(track(), false, SOUNDCLOUD).source).toBe(SOUNDCLOUD);
  });

  it('never touches a ready file or an explicit preview clip', () => {
    // ready=true means the page has a real playable source: a held file, a stream, or a preview clip.
    expect(engineSong(track(), true, DEEZER_PREVIEW).source).toBe(DEEZER_PREVIEW);
    expect(engineSong(track(), true, WATCH).source).toBe(WATCH);
  });

  it('leaves a track with no YouTube Music id alone', () => {
    expect(engineSong(track({ provider: 'deezer', platform_id: 'p' }), false, null).source).toBeNull();
    expect(engineSong(track({ provider: 'deezer', platform_id: 'p' }), false, WATCH).source).toBe(WATCH);
    // A platform id that is not a YouTube video id derives no watch URL.
    expect(engineSong(track({ platform_id: 'not-an-id' }), false, null).source).toBeNull();
  });
});
