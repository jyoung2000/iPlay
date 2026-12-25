import { expect, it, vi } from 'vitest';
import type { Track } from '../api';

const state = vi.hoisted(() => ({
  fullSong: vi.fn(),
  backend: null as unknown as { resolve: (t: Track, retry: boolean, exclude: string[]) => Promise<string | null> },
}));
vi.mock('../api', () => ({ api: { fullSong: state.fullSong } }));
vi.mock('./queue-preload', () => ({ QueuePreloader: class {
  constructor(backend: typeof state.backend) { state.backend = backend; }
} }));
import './queue-audio';

it('prefers a previously held alternate over the original YouTube source hint', () => {
  const t = { key: 'working-alternate', provider: 'ytmusic', platform_id: 'qapK8Gx6ZTo', title: 'Song', artists: ['Artist'] } as Track;
  const backend = state.backend as unknown as { known(t: Track): string | null; remember(t: Track, url: string): void };
  const alternate = 'https://soundcloud.com/artist/song';
  backend.remember(t, alternate);
  expect(backend.known(t)).toBe(alternate);
});

it('does not reintroduce the rejected URL through the track-link fallback', async () => {
  const url = 'https://music.youtube.com/watch?v=qapK8Gx6ZTo';
  const t = { key: 'dead-link', provider: 'ytmusic', platform_id: 'qapK8Gx6ZTo', title: 'Song', artists: ['Artist'], url } as Track;
  state.fullSong.mockResolvedValue({ id: null, source: 'none' });
  expect(await state.backend.resolve(t, true, [url])).toBeNull();
  expect(state.fullSong).toHaveBeenLastCalledWith(t, true, [url]);
});

it('excludes the same failed recording across watch host aliases and the final fallback', async () => {
  const url = 'https://www.youtube.com/watch?v=fixture0001';
  const t = {key:'retry',provider:'ytmusic',platform_id:'fixture0001',url,title:'Example',artists:['Test']} as Track;
  state.fullSong.mockResolvedValueOnce({id:'fixture0001'}).mockResolvedValueOnce({id:'fixture0002'});
  expect(await state.backend.resolve(t, true, [url])).toBeNull();
  expect(await state.backend.resolve(t, true, [url])).toContain('fixture0002');
});

it('still downloads a usable track link when the search has no match', async () => {
  const url = 'https://soundcloud.com/artist/song';
  state.fullSong.mockResolvedValue({ id: null, source: 'none' });
  const t = { key: 'usable-link', provider: 'soundcloud', title: 'Song', artists: ['Artist'], url } as Track;
  expect(await state.backend.resolve(t, true, [])).toBe(url);
});
