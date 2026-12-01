// ERA-FIT-001 in the scorer (owner, 2026-11-30): "finding artist in the similar genre niche, time period and size".
// The era twin of engine-size.test.ts: a period mismatch weighs a song down, an unknown year does nothing, and a run
// that carries no band scores exactly as before (so the v1 golden fixtures and the Python mirror are untouched).
import { describe, expect, it } from 'vitest';
import * as E from './engine';
import { DEFAULT_ENGINE as DEFAULT } from './config';
import { eraBand } from './era';

const NOW = new Date('2026-11-30T00:00:00Z');
const rel = (date: string, precision: 'day' | 'month' | 'year' = 'day') => ({ date, precision, kind: 'release', source: 'Deezer' });
const track = (key: string, over: Partial<E.Track> = {}): E.Track => ({ key, title: key, artists: [key.split('|')[0] ?? 'a'], tags: [], provenance: [], release: null, bpm: null, ...over });
const ctxOf = (over: Partial<E.Context> = {}): E.Context => ({
  seeds: [track('nas|illmatic', { release: rel('1994-04-19') })], vectors: new Map(), relatedArtists: new Map(),
  feedback: { track: {}, artist: {}, excluded: new Set(), hidden: new Set(), likedArtists: new Set(), events: 0 },
  impressions: {}, settings: { adventurous: 0.5, fresh: false, vocals: 'any' }, now: NOW, rankV2: true, ...over,
});

const seed = track('nas|illmatic', { release: rel('1994-04-19') });
const related = (key: string, release: E.Track['release']) =>
  track(key, { release, provenance: [{ seed: seed.key, relation: 'related_song', rank: 0, source: 'ytmusic-related' }] });

describe('the scorer matches the listener’s time period (ERA-FIT-001)', () => {
  const band = eraBand([1994, 1995, 1996, 1998]);
  const sameEra = related('mobb deep|shook ones', rel('1995-04-25'));
  const thisYear = related('new rapper|drop', rel('2026-10-01'));

  it('leaves every score untouched when the run carries no era band', () => {
    const plain = E.scoreOne(thisYear, ctxOf({ seeds: [seed] }));
    expect(plain.factors['era']).toBeUndefined();
    const withBand = E.scoreOne(thisYear, ctxOf({ seeds: [seed], eraBand: band }));
    expect(withBand.final).toBeLessThan(plain.final);
  });

  it('scales a song by how well its year fits, and says so in its factors', () => {
    const ctx = ctxOf({ seeds: [seed], eraBand: band });
    const near = E.scoreOne(sameEra, ctx);
    const far = E.scoreOne(thisYear, ctx);
    expect(near.factors['era']).toBe(1);
    expect(far.factors['era']).toBeLessThan(0.4);
    const plainFar = E.scoreOne(thisYear, ctxOf({ seeds: [seed] }));
    expect(far.final).toBeCloseTo(plainFar.final * (far.factors['era'] as number), 6);
  });

  it('a song from another period falls below an equally related song from the listener’s own', () => {
    const ctx = ctxOf({ seeds: [seed], eraBand: band });
    const ranked = E.scoreAll([thisYear, sameEra], ctx).map((x) => x.track.key);
    expect(ranked[0]).toBe('mobb deep|shook ones');
  });

  it('a year-only release date still counts, which is how old records are filed', () => {
    const ctx = ctxOf({ seeds: [seed], eraBand: band });
    const yearOnly = E.scoreOne(related('gang starr|dwyck', rel('1996', 'year')), ctx);
    expect(yearOnly.factors['era']).toBe(1);
    // `freshness` reads day/month only, so a year-only record must not be scored as if its date were missing.
    expect(yearOnly.factors['freshness']).toBeNull();
  });

  it('an unknown year is not a mismatch', () => {
    const ctx = ctxOf({ seeds: [seed], eraBand: band });
    const unknown = E.scoreOne(related('unknown|track', null), ctx);
    const plain = E.scoreOne(related('unknown|track', null), ctxOf({ seeds: [seed] }));
    expect(unknown.factors['era']).toBeUndefined();
    expect(unknown.final).toBeCloseTo(plain.final, 10);
  });

  it('tells the listener a song is from the years they play, and when it is not', () => {
    const ctx = ctxOf({ seeds: [seed], eraBand: band });
    const near = E.scoreOne(sameEra, ctx);
    const [reasons] = E.explain(near, ctx);
    expect(reasons.map((r) => r.factor)).toContain('era');
    expect(reasons.find((r) => r.factor === 'era')!.text).toMatch(/1995/);
    const far = E.scoreOne(thisYear, ctx);
    const [farReasons] = E.explain(far, ctx);
    expect(farReasons.find((r) => r.factor === 'era')!.text).toMatch(/outside|other|different/i);
  });

  it('an off-period new artist takes no reserved breadth slot, an on-period one does', () => {
    // DISCOVER-BREADTH-001 reserves slots for new artists that fit; a new artist from another decade does not fit.
    const base = { provenance: [{ seed: seed.key, relation: 'related_song' as const, rank: 0, source: 'ytmusic-related' }], tags: [] };
    const oldNew = track('new old head|cut', { ...base, release: rel('1996-05-01') });
    const modernNew = track('tiktok rapper|cut', { ...base, release: rel('2026-05-01') });
    // The modern artist is deliberately the better scorer on everything else (a perfect size fit against a poor one),
    // so only a period gate on the reserved slot can put the listener's own decade first.
    const sizes: Record<string, number> = { 'new old head': 0.2, 'tiktok rapper': 1 };
    const ctx = ctxOf({
      seeds: [seed], eraBand: band, moodGate: true, artistFit: (c) => sizes[c.artists[0] ?? ''] ?? 1,
      breadth: { familiar: new Set(['nas']), share: 1, minTaste: 0.4 },
      cfg: { ...DEFAULT, queueSize: 1, maxPerArtist: 2 },
    });
    const scored = E.scoreAll([modernNew, oldNew], ctx);
    expect(scored[0]!.track.artists[0], 'the modern pick must be the higher score for this test to prove anything').toBe('tiktok rapper');
    const picked = E.select(scored, ctx).map((x) => x.track.artists[0]);
    expect(picked[0]).toBe('new old head');
  });

  it('size and period both apply, and neither cancels the other', () => {
    const ctx = ctxOf({ seeds: [seed], eraBand: band, artistFit: () => 0.5 });
    const far = E.scoreOne(thisYear, ctx);
    const plain = E.scoreOne(thisYear, ctxOf({ seeds: [seed] }));
    expect(far.final).toBeCloseTo(plain.final * 0.5 * (far.factors['era'] as number), 6);
  });
});
