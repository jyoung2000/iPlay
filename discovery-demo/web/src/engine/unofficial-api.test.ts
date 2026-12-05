// @vitest-environment happy-dom
/**
 * UNOFFICIAL-SONGS-001: the setting persists and defaults off, and an unofficial upload keeps its own
 * id so choosing it plays that exact upload and never replaces the original.
 */
import { expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

const port = { request: async () => { throw new Error('no network in fixture'); } };

async function open(backend = new MemoryBackend()) {
  const store = await Store.open(backend);
  const api = new LocalApi({ store, port: port as never, encoder: null, spotifySearch: () => async () => [] });
  return { backend, api };
}

it('include_unofficial is off by default, persists on, and can be turned off again', async () => {
  const { backend, api } = await open();
  expect((await api.handle('GET', '/api/settings')).body).toMatchObject({ include_unofficial: false });
  expect((await api.handle('PUT', '/api/settings', { include_unofficial: true })).body).toMatchObject({ include_unofficial: true });
  expect((await api.handle('GET', '/api/settings')).body).toMatchObject({ include_unofficial: true });
  expect((await api.handle('PUT', '/api/settings', { include_unofficial: false })).body).toMatchObject({ include_unofficial: false });
  // A fresh API over the same store still reads it as off.
  const reopened = new LocalApi({ store: await Store.open(backend), port: port as never, encoder: null, spotifySearch: () => async () => [] });
  expect((await reopened.handle('GET', '/api/settings')).body).toMatchObject({ include_unofficial: false });
});

it('an unofficial upload resolves to its own id, never the original', async () => {
  const { api } = await open();
  const res = await api.handle('POST', '/api/full-song', {
    track: { provider: 'ytmusic', platform_id: 'remixVid1', title: 'Song (DJ X Remix)', artists: ['A'], duration: 200 },
  });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ id: 'remixVid1', source: 'own' });
});
