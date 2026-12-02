import { expect, it, vi } from 'vitest';
import { findFullSong } from './full-song-chain';
import type { Track } from '../api';
const track = { key: 'tooly|a fuckin joke|', provider: 'ytmusic', platform_id: 'Wvja4m_L4VM', title: 'A fuckin joke', artists: ['Tooly?'], duration: 136 } as Track;
const sc: Track = { ...track, provider: 'soundcloud', platform_id: '1490889727', url: 'https://soundcloud.com/1walkinghardt/a-fuckin-joke-prod-xashxavier' };
it('tries another platform before another YouTube mirror after a refused YouTube source', async () => {
  const youtube = vi.fn(async () => [{ ...track, platform_id: 'mirror12345' }]);
  const soundcloud = vi.fn(async () => [sc]);
  const result = await findFullSong(track, { ytm: { search: youtube }, sc: { search: soundcloud } }, { exclude: ['https://music.youtube.com/watch?v=Wvja4m_L4VM'] });
  expect(result).toMatchObject({ source: 'soundcloud', url: sc.url });
  expect(youtube).not.toHaveBeenCalled();
});
it('still falls back to YouTube if the other platform has no same-recording full song', async () => {
  const result = await findFullSong(track, { ytm: { search: async () => [{ ...track, platform_id: 'mirror12345' }] }, sc: { search: async () => [{ ...sc, duration: 30, title: 'A fuckin joke (preview)' }] } }, { exclude: ['https://music.youtube.com/watch?v=Wvja4m_L4VM'] });
  expect(result).toMatchObject({ source: 'match', id: 'mirror12345' });
});
