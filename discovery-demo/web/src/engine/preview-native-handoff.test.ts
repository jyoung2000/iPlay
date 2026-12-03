// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { engineSong } from './native-engine';
import type { Track } from '../api';
const track = { key: 'iron veil|what a fucking joke|', title: 'What A Fucking Joke', artist: 'Iron Veil', provider: 'ytmusic', platform_id: 'VHK7qgiUwcw', duration: 262 } as Track;
it('preserves the resolved public preview instead of retrying the age-refused watch URL', () => {
  for (const url of ['https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview211/v4/a/p.m4a', 'https://cdns-preview-9.dzcdn.net/stream/c-abc.mp3']) {
    expect(engineSong(track, true, url).source).toBe(url);
  }
});
it('does not authorize browser-only routes, arbitrary hosts, deceptive hosts or non-audio paths', () => {
  for (const url of ['/api/preview/deezer/123', 'http://audio-ssl.itunes.apple.com/a.m4a', 'https://audio-ssl.itunes.apple.com.evil.example/a.m4a', 'https://u@audio-ssl.itunes.apple.com/a.m4a', 'https://audio-ssl.itunes.apple.com:444/a.m4a', 'https://cdns-preview-9.dzcdn.net/a.exe', 'https://example.com/a.mp3']) {
    expect(engineSong(track, true, url).source).toBe('https://music.youtube.com/watch?v=VHK7qgiUwcw');
  }
});
