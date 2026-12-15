import { describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import { buildMood, moodMatch, moodTags } from './mood-queue';
import { makeTrack } from './track';
import { makeTag } from './genres';
import type { Dict } from './shape';
import type { Provenance } from './engine';

const tag = (g: string) => makeTag(g, 'fixture', 'track', 1)!;
const song = (id: string, artist: string, ...genres: string[]) => ({
  ...makeTrack({ provider: 'deezer', platformId: id, title: 'Song ' + id, artists: [artist], url: 'https://example.org/' + id, duration: 175 }),
  tags: genres.map(tag),
});
const open = async () => {
  const store = await Store.open(new MemoryBackend());
  await store.put('settings', { audio: false, queue_size: 20, adventurous: 1 });
  const api = new LocalApi({ store, port: { request: async () => { throw new Error('offline'); } } as never, encoder: null });
  const post = async (path: string, body: Dict) => (await api.handle('POST', '/api/' + path, body)).body as Dict;
  const read = async () => (await api.handle('GET', '/api/mood/manual')).body as Dict;
  const rank = async () => new Map<string, Dict>(((await post('rerank', {})).items as Dict[]).map(r => [r.track.key, r]));
  return { store, api, post, read, rank };
};

describe('listening preferences across discovery phases', () => {
  it('shows the family and style together and distinguishes styles despite identical parent tags', () => {
    const tags = moodTags({ genres: ['Hip-hop', 'Trap'] });
    const mood = buildMood([{ key: 'a', tags, ts: 0, kind: 'like', vector: null }], 0, { plan: 'v2' });
    expect(mood.leading).toEqual(['Hip-hop', 'Trap']);
    const fit = (style: string) => moodMatch({ key: style, tags: moodTags({ genres: ['Hip-hop', style] }), vector: null }, mood).m!;
    expect(fit('Trap')).toBeGreaterThan(fit('UK drill') + 0.2);
  });

  it('uses the more specific saved tags for a broad listening snapshot without changing history', async () => {
    const { store, post, read, api } = await open();
    const t = song('1', 'Local Artist', 'Hip-hop');
    await post('feedback', { event_id: 'save', kind: 'save', track: t });
    await store.put('saved_tags', { [t.key]: [tag('Trap')] });
    expect((await read()).leading).toEqual(['Hip-hop', 'Trap']);
    expect(api.tasteRowsForTest()[0]!.tags.map(g => g.name)).toContain('trap');
    const profile = (await api.handle('GET', '/api/profile')).body as Dict;
    expect(profile.taste.genres.some((g: Dict) => g.name === 'trap')).toBe(true);
    expect(store.feedback()).toHaveLength(1);
    expect(store.feedback()[0]?.track?.['tags']).toEqual(t.tags);
  });

  it('uses compatible cached artist subgenres for mood but rejects a namesake', async () => {
    const { store, post, read } = await open();
    await store.put('artist_subs', { solo: { at: 1, tags: [tag('Trap')] }, twin: { at: 1, tags: [tag('Rock')] } });
    for (const name of ['Solo', 'Twin']) await post('feedback', { event_id: name, kind: 'like', track: song(name, name, 'Hip-hop') });
    expect((await read()).leading).toEqual(['Hip-hop', 'Trap']);
  });

  it('credits an artist outside the first six stars on an otherwise tied recommendation, and follows unstar', async () => {
    const { store, post, rank } = await open();
    const match = song('99', 'My Artist', 'Trap'), other = song('98', 'Other Artist', 'Trap');
    await store.put('last_pool', { cands: [other, match], seeds: [song('1', 'Seed', 'Trap')], related: [], settings: {} });
    const before = (await rank()).get(match.key)!;
    for (const name of ['My Artist', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh']) await post('fav-artists', { op: 'add', artist: { name } });
    const ranked = await rank();
    expect(ranked.get(match.key)!.score).toBeGreaterThan(ranked.get(other.key)!.score);
    expect(ranked.get(match.key)!.reasons.some((r: Dict) => /starred/i.test(r.text))).toBe(true);
    await post('fav-artists', { op: 'remove', name: 'My Artist' });
    expect((await rank()).get(match.key)!.score).toBe(before.score);
  });

  it.each(['save', 'keep', 'complete', 'replay'])('uses %s for new artists within the same genre and explains why', async kind => {
    const { store, post, rank } = await open();
    const match = song('21', 'Unknown A', 'Hip-hop', 'Trap'), other = song('22', 'Unknown B', 'Hip-hop', 'UK drill');
    await store.put('last_pool', { cands: [other, match], seeds: [song('1', 'Seed', 'Hip-hop')], related: [], settings: {} });
    await store.put('settings', { mood_queue: false });
    await post('feedback', { event_id: kind, kind, track: song('4', 'Listener', 'Hip-hop', 'Trap'), listened: 170 });
    const rows = await rank();
    const hit = rows.get(match.key)!;
    expect(hit.score).toBeGreaterThan(rows.get(other.key)!.score);
    expect(hit.reasons.some((r: Dict) => r.factor === 'preference' && /trap/i.test(r.text))).toBe(true);
  });
});

it('filters unrelated genres before partial results can pin them, including a related song from a starred artist', async () => {
  const { store, api, post } = await open();
  const seed = song('7', 'Seed', 'Hip-hop');
  await store.setSeeds([seed]);
  const kept = song('3', 'Queued', 'Rock');
  await store.put('last_result', { phase: 'final', items: [{ track: kept, rank: 1 }], count: 1 });
  await post('fav-artists', { op: 'add', artist: { name: 'Old Star' } });
  await post('mood/manual', { genres: ['family:hip-hop', 'sub:trap'], locked: true });
  await store.addFeedback('other', 'other', 'like', 'Old Star', song('2', 'Old Star', 'Rock'), null, Date.now() / 1000 - 100);
  const off = song('9', 'Old Star', 'Rock'), on = song('8', 'Fresh Artist', 'Hip-hop', 'Trap');
  const blank = song('5', 'Later identified');
  const cands: (typeof on & { provenance: Provenance[] })[] = [off, on, blank].map(t => ({ ...t, provenance: [{ seed: seed.key, relation: 'artist_radio', rank: 1 }] }));
  // A chart placement or title match alone cannot turn a generic
  // Hip-hop recording into a Trap recommendation.
  const broad = song('10', 'Chart entry', 'Hip-hop');
  cands.push({ ...broad, provenance: [{ seed: seed.key, rank: 1, relation: 'taste_colour',
    source: 'taste-genre', via: 'Hip-hop' }] });
  cands.push({ ...song('11', 'Title hit', 'Hip-hop'), provenance: [{ seed: seed.key, rank: 1, relation: 'search_match' }] });
  const shown: string[][] = [];
  const asks: string[][] = [];
  vi.spyOn(api.pipeline, 'profileSeed').mockResolvedValue({ dz: null } as never);
  vi.spyOn(api.pipeline, 'gather').mockImplementation(async (job, _seeds, _profiles, _cfg, _new, partial, _deep, colour) => {
    asks.push((colour?.colours ?? []).map(c => c.name));
    partial?.(cands, new Map());
    shown.push((job.result?.items ?? []).map((x: Dict) => x.track.key));
    return { cands, related: new Map() };
  });
  vi.spyOn(api.pipeline, 'enrich').mockImplementation(async job => {
    shown.push((job.result?.items ?? []).map((x: Dict) => x.track.key));
    cands[2]!.tags = [tag('Rock')];
  });
  vi.spyOn(api.pipeline, 'genresForShown').mockResolvedValue(undefined);
  vi.spyOn(api.pipeline, 'subgenresFromMusicBrainz').mockResolvedValue(undefined);
  Object.assign(api, { syncNetwork: async () => undefined, favSeeds: async () => [], sizeReference: async () => null });
  const run = await post('recommend', {});
  expect(run.job).toBeTruthy();
  await vi.waitFor(async () => {
    const status = (await api.handle('GET', '/api/jobs/' + run.job)).body as Dict;
    expect(status.done).toBe(true);
    expect(status.error).toBeFalsy();
  });
  expect(shown[0]).toEqual([kept.key, on.key]);
  expect(shown.every(keys => !keys.includes(off.key) && !keys.includes(blank.key))).toBe(true);
  expect(asks[0]?.[0]).toBe('trap');
  expect(asks.flat()).not.toContain('rock');
  expect(store.get<Dict>('last_result')!.items.map((r: Dict) => r.track.key)).toEqual([kept.key, on.key]);
});

it('starts with specific styles from a starred artist on an empty profile and rotates long lists', async () => {
  const { api, post, store } = await open();
  const artists = ['Travis Scott', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];
  await post('fav-artists', { op: 'set', artists: artists.map((name, i) => ({ name, addedAt: 50 - i })) });
  const starts = () => (api as unknown as { coldStarters(): { name: string }[] }).coldStarters().map(x => x.name);
  const first = starts();
  expect(first.some(x => ['Future', 'Migos'].includes(x))).toBe(true);
  expect(first.length).toBeLessThanOrEqual(6);
  await store.put('taste_cursor', 1);
  expect(starts()).not.toEqual(first);
});

it('uses saved album styles without creating play events, and forgets them on removal', async () => {
  const { store, post, rank } = await open();
  const match = song('44', 'Nearby', 'Hip-hop', 'Trap');
  const other = song('45', 'Elsewhere', 'Hip-hop', 'UK drill');
  await store.put('last_pool', { cands: [other, match], seeds: [], related: [], settings: {} });
  const before = await rank();
  await post('playlists', { action: 'save_album', album: { id: '11', title: 'Stored', artist: 'Artist', tracks: [song('43', 'Artist', 'Hip-hop', 'Trap')] } });
  const after = await rank();
  expect(after.get(match.key)!.score).toBeGreaterThan(after.get(other.key)!.score);
  expect(after.get(match.key)!.score).toBeGreaterThan(before.get(match.key)!.score);
  expect(store.feedback()).toHaveLength(0);
  const list = store.get<Dict[]>('playlists')![0]!;
  await post('playlists', { action: 'delete', id: list.id });
  expect((await rank()).get(match.key)!.score).toBe(before.get(match.key)!.score);
});

it('refines a broad auto mood with a saved style, never with a different family or after clearing it', async () => {
  const { store, post, read } = await open();
  const saved = song('18', 'Old', 'Trap');
  await store.addFeedback('old', saved.key, 'save', 'Old', saved, null, Date.now() / 1000 - 86400 * 90);
  await post('feedback', { event_id: 'now', kind: 'like', track: song('19', 'New', 'Hip-hop') });
  expect((await read()).leading).toEqual(['Hip-hop', 'Trap']);
  await post('feedback', { kind: 'unsave', track: saved });
  expect((await read()).leading).toEqual(['Hip-hop']);
  await post('fav-artists', { op: 'add', artist: { name: 'Travis Scott' } });
  expect((await read()).leading).toEqual(['Hip-hop', 'Trap']);
  await post('mood/manual', { genres: ['family:rock'], locked: true });
  expect((await read()).leading).toEqual(['Rock']);
});

it('does not count skipped tracks or a seed guess as positive style evidence', async () => {
  const { store, post, rank } = await open();
  const match = song('33', 'New Artist', 'Trap');
  await store.put('last_pool', { cands: [match], seeds: [], related: [], settings: {} });
  const inferred = song('34', 'Unreliable', 'Trap');
  inferred.tags[0]!.inferred = true;
  await post('feedback', { event_id: 'unknown', kind: 'like', track: inferred });
  await post('feedback', { event_id: 'skipped', kind: 'skip', track: song('35', 'Skip', 'Trap'), listened: 3 });
  expect((await rank()).get(match.key)!.factors.preference).toBeUndefined();
});
