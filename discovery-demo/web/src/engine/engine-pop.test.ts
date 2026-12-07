// POP-SLIDER-001/-002 (owner, 2026-12-06): "a slider for underground to mainstream songs / artist in that genre,
// so a user can pick to either hear songs / artist that have amount listens or low amount of listens".
// The neutral middle must change nothing at all — that pin protects every other scoring test.
import { describe, expect, it } from 'vitest';
import * as E from './engine';
import { POP_FLOOR } from './config';

const NOW = new Date('2026-12-06T00:00:00Z');
const track = (key: string, over: Partial<E.Track> = {}): E.Track =>
  ({ key, title: key, artists: [key.split('|')[0] ?? 'a'], tags: [], provenance: [], release: null, ...over }) as E.Track;
const seed = track('nas|illmatic');
const related = (key: string) =>
  track(key, { provenance: [{ seed: seed.key, relation: 'related_song', rank: 0, source: 'ytmusic-related' }] });
const ctxOf = (over: Partial<E.Context> = {}): E.Context => ({
  seeds: [seed], vectors: new Map(), relatedArtists: new Map(),
  feedback: { track: {}, artist: {}, excluded: new Set(), hidden: new Set(), likedArtists: new Set(), events: 0 },
  impressions: {}, settings: { adventurous: 0.5, vocals: 'any' }, now: NOW, rankV2: true, ...over,
});
/** Listen data keyed by track: 1 = everywhere, 0 = unheard of, missing = unknown. */
const signalOf = (m: Record<string, number>) => (c: E.Track) => (c.key in m ? m[c.key]! : null);

describe('the Underground↔Mainstream slider (POP-SLIDER-001)', () => {
  const big = related('drake|hit');
  const small = related('basement act|tape');
  const signal = signalOf({ 'drake|hit': 0.95, 'basement act|tape': 0.05 });

  it('in the middle it changes nothing, byte for byte', () => {
    const plain = E.scoreOne(big, ctxOf());
    const neutral = E.scoreOne(big, ctxOf({ settings: { adventurous: 0.5, popularity: 0.5, vocals: 'any' }, popSignal: signal }));
    expect(neutral.final).toBe(plain.final);
    expect(neutral.factors['listeners']).toBeUndefined();
  });

  it('pulled to Underground, the low-listen song outranks the widely played one', () => {
    const ctx = ctxOf({ settings: { adventurous: 0.5, popularity: 0, vocals: 'any' }, popSignal: signal });
    const ranked = E.scoreAll([big, small], ctx).map((x) => x.track.key);
    expect(ranked[0]).toBe('basement act|tape');
    expect(E.scoreOne(big, ctx).factors['listeners']).toBeLessThan(E.scoreOne(small, ctx).factors['listeners'] as number);
  });

  it('pulled to Mainstream, the widely played song outranks the low-listen one', () => {
    const ctx = ctxOf({ settings: { adventurous: 0.5, popularity: 1, vocals: 'any' }, popSignal: signal });
    expect(E.scoreAll([big, small], ctx).map((x) => x.track.key)[0]).toBe('drake|hit');
  });

  it('a song with no listen data is left alone at any slider position', () => {
    const unknown = related('mystery|song');
    const plain = E.scoreOne(unknown, ctxOf());
    const pulled = E.scoreOne(unknown, ctxOf({ settings: { adventurous: 0.5, popularity: 0, vocals: 'any' }, popSignal: signal }));
    expect(pulled.final).toBeCloseTo(plain.final, 10);
    expect(pulled.factors['listeners']).toBeUndefined();
  });

  it('the pull bottoms out at the floor instead of erasing a song', () => {
    const ctx = ctxOf({ settings: { adventurous: 0.5, popularity: 0, vocals: 'any' }, popSignal: signalOf({ 'drake|hit': 1 }) });
    expect(E.scoreOne(big, ctx).factors['listeners']).toBe(POP_FLOOR);
  });

  it('a full lean relaxes the automatic scene-size band away (POP-SLIDER-002)', () => {
    const halfFit = () => 0.5;
    const banded = E.scoreOne(big, ctxOf({ artistFit: halfFit }));
    expect(banded.factors['size']).toBe(0.5);
    const relaxed = E.scoreOne(big, ctxOf({ artistFit: halfFit, settings: { adventurous: 0.5, popularity: 1, vocals: 'any' }, popSignal: signal }));
    expect(relaxed.factors['size']).toBe(1); // 0.5 ** (1-|1|) = 1
  });

  it('says why, in the listener’s own words', () => {
    const ctx = ctxOf({ settings: { adventurous: 0.5, popularity: 0, vocals: 'any' }, popSignal: signal });
    const s = E.scoreOne(small, ctx);
    const [reasons] = E.explain(s, ctx);
    expect(reasons.find((r) => r.factor === 'listeners')?.text).toMatch(/Underground/);
  });
});
