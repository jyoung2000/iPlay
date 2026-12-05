// @vitest-environment happy-dom
// EXPLICIT-PREFER-001: the own-id shortcut steps aside for a known-clean song only while explicit versions are preferred.
import { afterEach, expect, it } from 'vitest';
import { ownVideoId, preferExplicit, preferExplicitRow, setPreferExplicit } from './explicit-pref';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

afterEach(() => setPreferExplicit(false));
const song = (explicit: boolean | null, title = 'Song') => ({ provider: 'ytmusic' as const, platform_id: 'abcdefghijk', title, explicit });

it('off: every YouTube Music song plays from its own id', () => {
  expect(preferExplicit()).toBe(false);
  expect(ownVideoId(song(false))).toBe('abcdefghijk');
  expect(ownVideoId(song(true))).toBe('abcdefghijk');
});

it('on: a song known to be clean asks the source chain; explicit and unrated ones keep their id', () => {
  setPreferExplicit(true);
  expect(preferExplicit()).toBe(true);
  expect(ownVideoId(song(false))).toBeNull();
  expect(ownVideoId(song(null, 'Song (Clean Version)'))).toBeNull();
  expect(ownVideoId(song(true))).toBe('abcdefghijk');
  expect(ownVideoId(song(null))).toBe('abcdefghijk');
});

it('never offers an id for a song from another catalogue', () => {
  expect(ownVideoId({ provider: 'deezer' as const, platform_id: '123', title: 'Song' })).toBeNull();
});

it('discovery merge: the explicit row of the same recording takes over a clean one, costing no lookup', () => {
  const kept: Record<string, unknown> = { provider: 'ytmusic', platform_id: 'cleanclean1', url: 'u-clean', title: 'Song', explicit: false, links: { ytmusic: { url: 'u-clean', id: 'cleanclean1' } } };
  preferExplicitRow(kept, { provider: 'ytmusic', platform_id: 'dirtydirty1', url: 'u-dirty', title: 'Song', explicit: true });
  expect(kept).toMatchObject({ platform_id: 'dirtydirty1', url: 'u-dirty', explicit: true, links: { ytmusic: { id: 'dirtydirty1' } } });
  const explicitKept: Record<string, unknown> = { provider: 'ytmusic', platform_id: 'dirtydirty1', explicit: true };
  preferExplicitRow(explicitKept, { provider: 'ytmusic', platform_id: 'cleanclean1', explicit: false });
  expect(explicitKept['platform_id']).toBe('dirtydirty1');
});

it('search results show the explicit row of a recording when explicit is preferred, the first one otherwise', async () => {
  const api = new LocalApi({ store: await Store.open(new MemoryBackend()), encoder: null, spotifySearch: () => async () => [], port: { request: async () => ({ status: 200, headers: {}, body: new TextEncoder().encode('{}') }) } });
  const row = (id: string, explicit: boolean) => ({ key: 'k', provider: 'ytmusic', platform_id: id, url: `u-${id}`, title: 'Song', artists: ['A'], duration: 200, explicit });
  const dedupe = (api as unknown as { dedupe(l: unknown[][]): Record<string, unknown>[] }).dedupe.bind(api);
  expect(dedupe([[row('cleanclean1', false), row('dirtydirty1', true)]]).map((r) => r['platform_id'])).toEqual(['cleanclean1']);
  await api.handle('PUT', '/api/settings', { prefer_explicit: true });
  expect(dedupe([[row('cleanclean1', false), row('dirtydirty1', true)]]).map((r) => r['platform_id'])).toEqual(['dirtydirty1']);
});
