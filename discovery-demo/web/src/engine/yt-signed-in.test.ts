// @vitest-environment happy-dom
// YT-SIGNIN-FAST-001: signed in, age-restricted songs go back to YouTube instead of the public-copy workaround.
import { afterEach, expect, it } from 'vitest';
import { isYouTubeLink, rememberedSource, setYtSignedIn, ytSignedIn } from './yt-signed-in';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

afterEach(() => setYtSignedIn(false));
const own = 'https://music.youtube.com/watch?v=ownOwnOwn11';
const copy = 'https://soundcloud.com/someone/public-copy';

it('signed out: a public copy learned earlier is still used', () => {
  expect(ytSignedIn()).toBe(false);
  expect(rememberedSource(copy, own, () => false)).toBe(copy);
});

it('signed in: the public copy gives way to YouTube unless it is already on the device', () => {
  setYtSignedIn(true);
  expect(rememberedSource(copy, own, () => false)).toBe(own);
  expect(rememberedSource(copy, null, () => false)).toBeNull(); // a fresh lookup finds YouTube
  expect(rememberedSource(copy, own, () => true)).toBe(copy); // held: already instant
  expect(rememberedSource(own, own, () => false)).toBe(own);
  expect(rememberedSource('imported:content://x', null, () => false)).toBe('imported:content://x');
  expect(isYouTubeLink('https://youtu.be/x')).toBe(true);
  expect(isYouTubeLink(copy)).toBe(false);
});

it('signed in: a song with its own YouTube id is not sent to the cached public copy', async () => {
  const store = await Store.open(new MemoryBackend());
  const api = new LocalApi({ store, encoder: null, spotifySearch: () => async () => [], port: {
    request: async () => ({ status: 200, headers: {}, body: new TextEncoder().encode('{}') }),
  } });
  const track = { key: 'gated', provider: 'ytmusic', platform_id: 'gatedGated1', title: 'Gated', artists: ['Artist'], duration: 200 };
  await store.cachePut('fullsong:Gated|Artist|200', 'meta', { id: null, url: copy, source: 'soundcloud' }, 7 * 86400);
  expect((await api.handle('POST', '/api/full-song', { track })).body).toMatchObject({ url: copy, source: 'soundcloud' });
  setYtSignedIn(true);
  expect((await api.handle('POST', '/api/full-song', { track })).body).toEqual({ id: 'gatedGated1', source: 'own' });
});
