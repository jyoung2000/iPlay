/**
 * CUSTOM-SIZE-001 (audit, 2026-11-30): Customize discovery had no artist-size rule at all. A listener who asks for
 * "underground rage" was ranked on taste, era and genre hit only, so the genre's biggest acts came back — exactly the
 * complaint ARTIST-SIZE-001 was written for ("if I'm playing underground hip hop ... dont recommend me a ken carson").
 *
 * Sizes are real Deezer follower counts: OsamaSon 21,296; Summrs 10,708; Ken Carson 113,248 (x10 here to make the
 * mainstream act unambiguous in the fixture).
 */
import { describe, expect, it } from 'vitest';
import { pickCustom, normaliseCriteria } from './custom-discovery';

const track = (artist: string, title: string, year = '2024-01-01') => ({
  key: `k:${artist}:${title}`, title, artists: [artist], artist, tags: [{ name: 'rage', label: 'Rage', source: 'Deezer', scope: 'subgenre', confidence: 1 }],
  bpm: 150, release: { date: year, precision: 'day', kind: 'release', source: 'Deezer' },
});
const cand = (artist: string, title: string) => ({ track: track(artist, title), from: artist, how: 'genre' as const, genre: 'rage', source: 'deezer' }) as never;

const FANS: Record<string, number> = { osamason: 21296, summrs: 10708, 'ken carson': 1_132_480 };
const opts = (over: Record<string, unknown> = {}) => ({
  exclude: new Set<string>(), known: new Set(['osamason']), taste: null, year: 2026, ...over,
});

describe('Customize discovery keeps to the listener’s scene (CUSTOM-SIZE-001)', () => {
  const crit = normaliseCriteria({ genres: ['rage'], count: 3, adventurous: 0.5, era: 0 });
  const pool = [cand('Ken Carson', 'Mainstream Hit'), cand('Summrs', 'Underground One'), cand('OsamaSon', 'Underground Two')];

  it('pushes a mainstream act below the listener’s own scene', () => {
    const picked = pickCustom(pool, crit, opts({ sizeFit: (t: { artists?: string[] }) => {
      const n = FANS[(t.artists?.[0] ?? '').toLowerCase()];
      return n === undefined ? null : n > 500_000 ? 0.1 : 1;
    } }) as never);
    expect(picked.map((x) => x.track.artists?.[0])).not.toEqual(['Ken Carson', 'Summrs', 'OsamaSon']);
    expect(picked[picked.length - 1]!.track.artists?.[0]).toBe('Ken Carson');
  });

  it('never removes the song, so a thin genre still fills the list', () => {
    const picked = pickCustom([cand('Ken Carson', 'Only Song')], crit, opts({ sizeFit: () => 0.05 }) as never);
    expect(picked.length).toBe(1);
  });

  it('changes nothing when no size is known, or when the caller passes no size reading', () => {
    const plain = pickCustom(pool, crit, opts() as never).map((x) => x.track.key);
    const unknown = pickCustom(pool, crit, opts({ sizeFit: () => null }) as never).map((x) => x.track.key);
    expect(unknown).toEqual(plain);
  });
});
