/**
 * CUSTOM-UNKNOWN-001 (audit follow-up, 2026-11-30): the Customize scorer read unknowns as half a match. A song with
 * no genre tags scored 0.5 on taste fit and an undated song scored 0.5 on the Older/Newer slider, so songs nobody
 * knows anything about sat in the middle of the list — ahead of songs the listener's taste genuinely half-matched,
 * and treated as if the slider had been obeyed.
 *
 * The engine's own rule everywhere else: an unknown leaves BOTH sides of the comparison out and the rest is
 * re-weighted (genres.ts returns null, NOVELTY-UNKNOWN-001, the coverage ratio). Customize now does the same.
 */
import { describe, expect, it } from 'vitest';
import { pickCustom, normaliseCriteria, eraFit } from './custom-discovery';
import { buildTaste } from './taste';

const tag = (name: string) => ({ name, label: name, source: 'Deezer', scope: 'subgenre', confidence: 1 });
const track = (key: string, over: Record<string, unknown> = {}) => ({
  key, title: key, artists: ['Nobody'], artist: 'Nobody', tags: [tag('rage')], bpm: 150,
  release: { date: '2024-01-01', precision: 'day', kind: 'release', source: 'Deezer' }, ...over,
});
const cand = (t: Record<string, unknown>) => ({ track: t, from: 'Nobody', how: 'genre', genre: 'rage', source: 'deezer' }) as never;
const opts = (over: Record<string, unknown> = {}) => ({ exclude: new Set<string>(), known: new Set<string>(), taste: null, year: 2026, ...over });
const scoreOf = (picks: { track: { key: string }; score: number }[], key: string) => picks.find((p) => p.track.key === key)!.score;

// A real taste profile: this listener plays rage, nothing else.
const taste = buildTaste([
  { key: 'x', kind: 'complete', ts: Math.floor(Date.now() / 1000) - 3600, track: { tags: [tag('rage')], bpm: 150 } },
], Math.floor(Date.now() / 1000));

describe('Customize treats an unknown as unknown (CUSTOM-UNKNOWN-001)', () => {
  const undated = track('undated', { release: null });
  const untagged = track('untagged', { tags: [] });
  const pool = [cand(track('known')), cand(undated), cand(untagged)];

  it('an undated song is scored as if the era slider had not been asked', () => {
    const newer = pickCustom(pool, normaliseCriteria({ genres: ['rage'], count: 3, adventurous: 0.5, era: 1 }), opts({ taste }) as never);
    const anyEra = pickCustom(pool, normaliseCriteria({ genres: ['rage'], count: 3, adventurous: 0.5, era: 0 }), opts({ taste }) as never);
    expect(scoreOf(newer as never, 'undated')).toBeCloseTo(scoreOf(anyEra as never, 'undated'), 9);
    // ...while a dated song does move with the slider.
    expect(scoreOf(newer as never, 'known')).not.toBeCloseTo(scoreOf(anyEra as never, 'known'), 6);
  });

  it('a song with no genres is scored as if there were no taste profile to compare it to', () => {
    const withTaste = pickCustom(pool, normaliseCriteria({ genres: ['rage'], count: 3, adventurous: 0.5, era: 0 }), opts({ taste }) as never);
    const noTaste = pickCustom(pool, normaliseCriteria({ genres: ['rage'], count: 3, adventurous: 0.5, era: 0 }), opts({ taste: null }) as never);
    expect(scoreOf(withTaste as never, 'untagged')).toBeCloseTo(scoreOf(noTaste as never, 'untagged'), 9);
  });

  it('a song the taste genuinely matches still outranks one nobody knows anything about', () => {
    const picks = pickCustom(pool, normaliseCriteria({ genres: ['rage'], count: 3, adventurous: 0, era: 0 }), opts({ taste }) as never);
    expect(scoreOf(picks as never, 'known')).toBeGreaterThan(scoreOf(picks as never, 'untagged'));
  });

  it('eraFit still answers 0.5 for the no-lean case it is asked about directly', () => {
    expect(eraFit(2024, 0, 2026)).toBe(0.5);
    expect(eraFit(null, 1, 2026)).toBeNull();
  });
});
