/**
 * KEEP-SIGNAL-001 (audit follow-up, 2026-11-30): the two strongest things a listener can do with a song taught the
 * ranking nothing. Putting a song in one of their own playlists, and spending bytes to download it, recorded no
 * event at all — only plays, skips, stars and dislikes were ever written. So a listener could build a 40-song
 * playlist and the engine would still not know what they like.
 *
 * Both now write a `keep` event: a deliberate statement about a song, stronger than one play, weaker than a star.
 * It is NOT a star — it must never appear in Saved, and the star must not light up.
 */
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';
import { FEEDBACK_WEIGHTS } from './config';
import { buildFeedback2 } from './engine';
import { ERA_POSITIVE_KINDS } from './era';
import { TASTE_EVENT_WEIGHTS } from './taste';

const port = { async request() { return { status: 404, headers: {}, body: new TextEncoder().encode('{}') }; } };
const api = async () => new LocalApi({ store: await Store.open(new MemoryBackend()), port: port as never, encoder: null, spotifySearch: () => async () => [] });
const song = (key: string) => ({ key, title: key, artists: ['OsamaSon'], provider: 'deezer', platform_id: key.split(':')[1] });
const rows = (a: LocalApi) => a.store.feedback().filter((r) => r.kind === 'keep');

describe('keeping a song teaches the ranking (KEEP-SIGNAL-001)', () => {
  it('is a real signal everything that reads listening knows about', () => {
    expect(FEEDBACK_WEIGHTS['keep']!).toBeGreaterThan(FEEDBACK_WEIGHTS['complete']!);
    expect(FEEDBACK_WEIGHTS['keep']!).toBeLessThan(FEEDBACK_WEIGHTS['save']!);
    expect(TASTE_EVENT_WEIGHTS['keep']).toBeGreaterThan(0);
    expect(ERA_POSITIVE_KINDS.has('keep')).toBe(true);
    const now = 1_700_000_000;
    const w = buildFeedback2([{ event_id: 'k1', key: 'deezer:1', kind: 'keep', artist: 'OsamaSon', ts: now - 60 }], now);
    expect(w.track['deezer:1']!).toBeGreaterThan(0);
    expect(w.artist['OsamaSon']!).toBeGreaterThan(0);
  });

  it('putting a song in a playlist records it, once per list', async () => {
    const a = await api();
    const made = (await a.handle('POST', '/api/playlists', { action: 'create', name: 'Rage' })).body as Record<string, unknown>;
    const id = String(((made['lists'] as Record<string, unknown>[])[0] ?? {})['id']);
    await a.handle('POST', '/api/playlists', { action: 'add', id, key: 'deezer:1', tracks: [song('deezer:1')] });
    expect(rows(a).length).toBe(1);
    expect(rows(a)[0]!.origin).toBe('playlist');
    expect(rows(a)[0]!.track).toBeTruthy();
    // The same song added to the same list again is the same statement, not a second one.
    await a.handle('POST', '/api/playlists', { action: 'add', id, key: 'deezer:1', tracks: [song('deezer:1')] });
    expect(rows(a).length).toBe(1);
  });

  it('a list created straight from the like menu records the song it was created with', async () => {
    const a = await api();
    await a.handle('POST', '/api/playlists', { action: 'create', name: 'Rage', key: 'deezer:2', tracks: [song('deezer:2')] });
    expect(rows(a).map((r) => r.key)).toEqual(['deezer:2']);
  });

  it('the ticked-set call records only the lists the song was newly put in', async () => {
    const a = await api();
    const mk = async (name: string) => {
      const res = (await a.handle('POST', '/api/playlists', { action: 'create', name })).body as Record<string, unknown>;
      const all = res['lists'] as Record<string, unknown>[];
      return String(all[all.length - 1]!['id']);
    };
    const one = await mk('One'), two = await mk('Two');
    await a.handle('POST', '/api/playlists', { action: 'set', ids: [one], key: 'deezer:3', tracks: [song('deezer:3')] });
    await a.handle('POST', '/api/playlists', { action: 'set', ids: [one, two], key: 'deezer:3', tracks: [song('deezer:3')] });
    expect(rows(a).length).toBe(2);
    // Unticking is not a judgement against the song, and does not write anything.
    await a.handle('POST', '/api/playlists', { action: 'set', ids: [], key: 'deezer:3', tracks: [song('deezer:3')] });
    expect(rows(a).length).toBe(2);
  });

  it('is not a star: Saved does not list it and the star stays off', async () => {
    const a = await api();
    const made = (await a.handle('POST', '/api/playlists', { action: 'create', name: 'Rage' })).body as Record<string, unknown>;
    const id = String(((made['lists'] as Record<string, unknown>[])[0] ?? {})['id']);
    await a.handle('POST', '/api/playlists', { action: 'add', id, key: 'deezer:4', tracks: [song('deezer:4')] });
    const saved = (await a.handle('GET', '/api/saved')).body as Record<string, unknown>;
    expect((saved['items'] as unknown[]).length).toBe(0);
    const state = (await a.handle('GET', '/api/feedback/state')).body as Record<string, Record<string, unknown>>;
    expect(state['saved']?.['deezer:4']).toBeFalsy();
    expect(state['liked']?.['deezer:4']).toBeFalsy();
  });

  it('a download accepts the same signal through the feedback route', async () => {
    const a = await api();
    const res = await a.handle('POST', '/api/feedback', { kind: 'keep', event_id: 'dl-1', origin: 'download', track: song('deezer:5') });
    expect(res.status).toBe(200);
    expect(rows(a).map((r) => r.origin)).toEqual(['download']);
  });
});
