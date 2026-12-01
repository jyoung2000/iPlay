/**
 * IMPORT-GENRES-002 (audit follow-up, 2026-11-30): imported history (Spotify / ListenBrainz) carries a title, an
 * artist and a time — no genres, no tempo, no release date. The app DOES look those up in the background, but only
 * for imported songs sitting in a playlist, and it writes the answer onto the playlist's copy of the song, not onto
 * the listening history. So thousands of imported plays stayed blank for ever: they counted as evidence of taste
 * (TASTE-EVIDENCE-001 now only counts informative rows) and taught nothing about genre, tempo or period.
 *
 * Fix with no extra network at all: when the listening history is read, a row with no genres borrows what the app
 * already knows about that exact song — from the catalogue the queue has cached, from a playlist's copy, from the
 * background import lookup's own answers. The lookup is also allowed to work on imported songs the HISTORY mentions,
 * not only ones in a list.
 */
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

const port = { async request() { return { status: 404, headers: {}, body: new TextEncoder().encode('{}') }; } };
const api = async (store: Store) => new LocalApi({ store, port: port as never, encoder: null, spotifySearch: () => async () => [] });
const now = () => Math.floor(Date.now() / 1000);

const rich = {
  key: 'deezer:901', title: 'Rage Song', artists: ['OsamaSon'], provider: 'deezer', platform_id: '901', bpm: 148,
  tags: [{ name: 'rage', label: 'Rage', source: 'Deezer', scope: 'subgenre', confidence: 0.9 }],
  release: { date: '1998-03-04', precision: 'day', kind: 'release', source: 'Deezer' },
};

describe('imported history learns from what the app already knows (IMPORT-GENRES-002)', () => {
  it('an imported play of a song the app knows teaches its genre and tempo', async () => {
    const store = await Store.open(new MemoryBackend());
    const a = await api(store);
    // The app has met this song properly (it was in a queue, so the catalogue holds it).
    await a.handle('POST', '/api/feedback', {
      kind: 'complete', event_id: 'played-elsewhere', medium: 'full', origin: 'queue', listened: 170, duration: 170, coverage: 170,
      track: { ...rich, key: 'deezer:900' },
    });
    // ...and an imported play of a DIFFERENT song, with a blank imported track, which the catalogue also knows.
    await a.handle('POST', '/api/import/history', {
      events: [{ event_id: 'imp-1', key: rich.key, kind: 'qualified', ts: now() - 3600, origin: 'import:spotify', title: rich.title, artist: 'OsamaSon', confidence: 0.6 }],
    });
    const before = a.tasteEvidenceForTest();
    expect(before.rows).toBeGreaterThanOrEqual(2);

    // The queue meets the imported song: the catalogue now holds its genres.
    const added = await a.handle('POST', '/api/queue/add', { item: { track: rich } });
    expect(added.status).toBe(200);
    const after = a.tasteEvidenceForTest();
    expect(after.informative, 'the imported row now teaches a genre').toBeGreaterThan(before.informative);
    const row = a.tasteRowsForTest().find((r) => r.key === rich.key);
    expect((row?.tags ?? []).map((t) => t.name)).toContain('rage');
    expect(row?.bpm).toBe(148);
  });

  it('does not invent anything for a song the app has never met', async () => {
    const store = await Store.open(new MemoryBackend());
    const a = await api(store);
    await a.handle('POST', '/api/import/history', {
      events: [{ event_id: 'imp-2', key: 'spotify:unknown', kind: 'qualified', ts: now() - 3600, origin: 'import:listenbrainz', title: 'Nobody Knows', artist: 'Ghost', confidence: 0.6 }],
    });
    const row = a.tasteRowsForTest().find((r) => r.key === 'spotify:unknown');
    expect(row).toBeTruthy();
    expect(row?.tags ?? []).toEqual([]);
    expect(a.tasteEvidenceForTest().informative).toBe(0);
  });

  it('never overwrites what a row already recorded about the song it was', async () => {
    const store = await Store.open(new MemoryBackend());
    const a = await api(store);
    await a.handle('POST', '/api/feedback', {
      kind: 'complete', event_id: 'own-1', medium: 'full', origin: 'queue', listened: 170, duration: 170, coverage: 170,
      track: { ...rich, bpm: 90, tags: [{ name: 'soul', label: 'Soul', source: 'Deezer', scope: 'genre', confidence: 0.9 }] },
    });
    await a.handle('POST', '/api/queue/add', { item: { track: rich } });
    const row = a.tasteRowsForTest().find((r) => r.key === rich.key);
    expect(row?.bpm, 'the song as it was when it played is what the row says').toBe(90);
    expect((row?.tags ?? []).map((t) => t.name)).toEqual(['soul']);
  });
});
