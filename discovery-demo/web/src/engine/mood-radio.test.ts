/**
 * MOOD-RADIO-001 (audit, 2026-11-30): the listening mood could not see radio listening or a part-heard song. Its
 * signal map listed complete/replay/like/dislike/hide/skip/save only, while radio stores a finished listen it cannot
 * verify as `qualified` (RADIO-TASTE-001) and a Next press part-way through a song stores `partial`.
 *
 * So half an hour of radio, or an evening of half-heard songs, shaped the mood not at all and the plan was built from
 * whatever had been played an hour earlier. A `qualified` listen is weaker evidence than a verified full play, and a
 * `partial` is weaker still, but neither is silence.
 */
import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

const port = { async request() { return { status: 404, headers: {}, body: new TextEncoder().encode('{}') }; } };
const api = async () => new LocalApi({ store: await Store.open(new MemoryBackend()), port: port as never, encoder: null, spotifySearch: () => async () => [] });
const tags = [{ name: 'hip-hop', label: 'Hip-Hop', source: 'Deezer', scope: 'genre', confidence: 1 }];
const track = (key: string) => ({ key, title: key, artists: ['OsamaSon'], tags, bpm: 140, duration: 170, provider: 'deezer', platform_id: key.slice(-3) });

describe('the mood reads radio and part-heard songs (MOOD-RADIO-001)', () => {
  it('counts a radio listen it could not verify', async () => {
    const a = await api();
    const res = await a.handle('POST', '/api/feedback', {
      kind: 'qualified', event_id: 'radio-1', medium: 'radio', origin: 'radio', listened: 150, duration: 170, coverage: 150, track: track('deezer:401'),
    });
    expect(res.status).toBe(200);
    expect(a.moodSignalsForTest()).toEqual([{ key: 'deezer:401', kind: 'complete' }]);
  });

  it('counts a song heard most of the way through, as its own kind of signal', async () => {
    const a = await api();
    await a.handle('POST', '/api/feedback', {
      kind: 'partial', event_id: 'part-1', medium: 'full', origin: 'queue', listened: 110, duration: 170, coverage: 110, track: track('deezer:402'),
    });
    expect(a.moodSignalsForTest()).toEqual([{ key: 'deezer:402', kind: 'partial' }]);
  });

  it('still ignores an imported play and anything the mood has no reading for', async () => {
    const a = await api();
    await a.handle('POST', '/api/import/history', {
      events: [{ event_id: 'imp-1', key: 'deezer:403', kind: 'qualified', ts: Math.floor(Date.now() / 1000) - 60, origin: 'import:listenbrainz', title: 'x', artist: 'OsamaSon', confidence: 0.6 }],
    });
    expect(a.moodSignalsForTest()).toEqual([]);
  });
});
