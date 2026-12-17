// AGE-SLIDER-001/-002 (owner, 2026-12-06): "a slider for newer to older realeses and this slider can replace the
// prefer new releases check box". newness 1.0 must reproduce the old checkbox exactly; 0.5 must change nothing.
import { describe, expect, it } from 'vitest';
import * as E from './engine';
import { AGE_FLOOR, DEFAULT_ENGINE, FRESH_WEIGHT_MULTIPLIER, UNKNOWN_LEAN_SHARE, leanFloor } from './config';
import { eraBand } from './era';

const NOW = new Date('2026-12-06T00:00:00Z');
const rel = (date: string, precision: 'day' | 'month' | 'year' = 'day') => ({ date, precision, kind: 'release', source: 'Deezer' });
const track = (key: string, over: Partial<E.Track> = {}): E.Track =>
  ({ key, title: key, artists: [key.split('|')[0] ?? 'a'], tags: [], provenance: [], release: null, ...over }) as E.Track;
const seed = track('nas|illmatic', { release: rel('1994-04-19') });
const related = (key: string, release: E.Track['release'] = null) =>
  track(key, { release, provenance: [{ seed: seed.key, relation: 'related_song', rank: 0, source: 'ytmusic-related' }] });
const ctxOf = (over: Partial<E.Context> = {}): E.Context => ({
  seeds: [seed], vectors: new Map(), relatedArtists: new Map(),
  feedback: { track: {}, artist: {}, excluded: new Set(), hidden: new Set(), likedArtists: new Set(), events: 0 },
  impressions: {}, settings: { adventurous: 0.5, vocals: 'any' }, now: NOW, rankV2: true, ...over,
});

describe('the Older↔Newer slider replaces the fresh checkbox (AGE-SLIDER-001)', () => {
  const oldie = related('gil scott-heron|pieces', rel('1975', 'year'));
  const current = related('new rapper|drop', rel('2025-11-20'));

  it('full Newer carries the exact weight the old checkbox did', () => {
    const w = DEFAULT_ENGINE.weights;
    expect(E.modeWeights(w, 0.5, 1.0).freshness).toBeCloseTo(w.freshness * FRESH_WEIGHT_MULTIPLIER, 12);
    expect(E.modeWeights(w, 0.5, true).freshness).toBeCloseTo(w.freshness * FRESH_WEIGHT_MULTIPLIER, 12); // legacy boolean
    expect(E.modeWeights(w, 0.5, 0.5).freshness).toBe(E.modeWeights(w, 0.5).freshness);
    expect(E.modeWeights(w, 0.5, 0).freshness).toBe(0); // full Older zeroes the new-release reward
  });

  it('in the middle it changes nothing, byte for byte', () => {
    const plain = E.scoreOne(current, ctxOf());
    const neutral = E.scoreOne(current, ctxOf({ settings: { adventurous: 0.5, newness: 0.5, vocals: 'any' } }));
    expect(neutral.final).toBe(plain.final);
    expect(neutral.factors['age']).toBeUndefined();
  });

  it('pulled to Older, a 1975 record outranks a 2025 one — a year-only date is enough', () => {
    const ctx = ctxOf({ settings: { adventurous: 0.5, newness: 0, vocals: 'any' } });
    expect(E.scoreAll([current, oldie], ctx).map((x) => x.track.key)[0]).toBe('gil scott-heron|pieces');
    expect(E.scoreOne(oldie, ctx).factors['age']).toBeGreaterThan(E.scoreOne(current, ctx).factors['age'] as number);
  });

  it('pulled to Newer, the 2025 release outranks the 1975 one', () => {
    const ctx = ctxOf({ settings: { adventurous: 0.5, newness: 1, vocals: 'any' } });
    expect(E.scoreAll([current, oldie], ctx).map((x) => x.track.key)[0]).toBe('new rapper|drop');
  });

  it('a song with no readable year is half a match at full lean (DISCOVER-LEAN-001), and the pull bottoms out at the floor', () => {
    const ctx = ctxOf({ settings: { adventurous: 0.5, newness: 0, vocals: 'any' } });
    const unknown = E.scoreOne(related('mystery|song'), ctx);
    expect(unknown.factors['age']).toBeUndefined();
    expect(unknown.factors['age_unknown']).toBeCloseTo(1 - UNKNOWN_LEAN_SHARE, 10);
    expect(unknown.final).toBeCloseTo(E.scoreOne(related('mystery|song'), ctxOf()).final * (1 - UNKNOWN_LEAN_SHARE), 10);
    expect(E.scoreOne(related('day one|fresh', rel('2026-12-01')), ctx).factors['age']).toBe(leanFloor(AGE_FLOOR, -1));
  });

  it('a full lean relaxes the automatic era band away (AGE-SLIDER-002)', () => {
    const band = eraBand([1994, 1995, 1996, 1998]);
    const banded = E.scoreOne(current, ctxOf({ eraBand: band }));
    expect(banded.factors['era']).toBeLessThan(1);
    const relaxed = E.scoreOne(current, ctxOf({ eraBand: band, settings: { adventurous: 0.5, newness: 1, vocals: 'any' } }));
    expect(relaxed.factors['era']).toBe(1);
  });

  it('legacy settings objects with only `fresh` still work through every path', () => {
    const es = E.normaliseSettings({ fresh: true });
    expect(es.newness).toBe(1.0);
    expect(E.normaliseSettings({ fresh: false }).newness).toBe(0.5);
    expect(E.normaliseSettings({ newness: 0.2, fresh: true }).newness).toBe(0.2); // explicit slider wins
  });
});
