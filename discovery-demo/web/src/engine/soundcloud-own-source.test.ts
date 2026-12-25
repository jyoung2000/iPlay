import { afterEach, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import { SoundCloud } from './soundcloud';
import type { Track } from './track';

const url = 'https://soundcloud.com/artist/the-song';
const song = { key: 'artist|the song|', provider: 'soundcloud', platform_id: '42', title: 'The Song', artists: ['Artist'], duration: 136, url } as Track;
afterEach(() => { vi.restoreAllMocks(); });
async function open() {
  const asked: string[] = [];
  const store = await Store.open(new MemoryBackend());
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: { request: async req => {
    asked.push(req.url); return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ collection: [] })) };
  } } });
  return { api, asked };
}
it('cancels a stalled direct check, preserves foreground priority and uses a verified replacement', async () => {
  const { api } = await open();
  vi.useFakeTimers();
  try {
    const lookup=vi.spyOn(SoundCloud.prototype,'resolveLink').mockImplementation(() => new Promise(() => {}));
    const replacement='https://soundcloud.com/artist/alternate';
    vi.spyOn(SoundCloud.prototype,'search').mockResolvedValue([{...song,url:replacement}]);
    const work=api.handle('POST','/api/full-song',{track:{...song,artist:'Artist',artists:[]},foreground:true});
    await vi.advanceTimersByTimeAsync(18_500);
    expect(lookup.mock.calls[0]![1]?.token?.cancelled).toBe(true);
    expect(lookup.mock.calls[0]![1]?.meter?.foreground).toBe(true);
    expect((await work).body).toMatchObject({source:'soundcloud',url:replacement});
  } finally { vi.useRealTimers(); }
});

it('uses the selected public SoundCloud recording instead of looking for a replacement on YouTube first', async () => {
  const lookup = vi.spyOn(SoundCloud.prototype, 'resolveLink').mockResolvedValue(song);
  const { api, asked } = await open();
  const result = await api.handle('POST', '/api/full-song', { track: song });
  expect(result.body).toMatchObject({ source: 'soundcloud', url });
  expect(lookup).toHaveBeenCalledWith(url, expect.anything());
  expect(asked.some(u => u.includes('youtube.com'))).toBe(false);
});
it('normalizes only legacy SoundCloud display-name handles before strict matching', async () => {
  vi.spyOn(SoundCloud.prototype, 'resolveLink').mockResolvedValue(song);
  const { api } = await open();
  const result = await api.handle('POST', '/api/full-song', { track: { ...song, artists: ['Artist(@uploader)'] } });
  expect(result.body).toMatchObject({ source: 'soundcloud', url });
});
it('does not reuse an excluded SoundCloud source or a preview-only/linkless answer', async () => {
  const lookup = vi.spyOn(SoundCloud.prototype, 'resolveLink').mockResolvedValue({ ...song, url: '' });
  const { api } = await open();
  const result = await api.handle('POST', '/api/full-song', { track: song, exclude: [url] });
  expect(lookup).not.toHaveBeenCalled();
  expect(result.body).toMatchObject({ source: 'none' });
  const second = await api.handle('POST', '/api/full-song', { track: song, retry: true });
  expect(second.body).toMatchObject({ source: 'none' });
});
it('does not accept a namesake or a different-length edit from the original link', async () => {
  vi.spyOn(SoundCloud.prototype, 'resolveLink').mockResolvedValue({ ...song, artists: ['Other Artist'], duration: 40 });
  const { api } = await open();
  const result = await api.handle('POST', '/api/full-song', { track: song });
  expect(result.body).toMatchObject({ source: 'none' });
});
