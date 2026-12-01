/**
 * TASTE-EVIDENCE-001 (audit, 2026-11-30): the taste blend's weight grew with the NUMBER of judgements, not with what
 * they taught. An imported history carries no genres and no tempo (local-api's import writes key/title/artists only,
 * because Spotify and ListenBrainz files hold nothing else), so 2,500 imported plays pushed the taste share to its
 * 0.25 ceiling while the profile knew almost no genres — a quarter of every score claimed by a blank profile.
 *
 * A judgement is evidence of taste only when it carries something to learn from: a genre tag or a tempo.
 */
import { describe, expect, it } from 'vitest';
import { buildTaste } from './taste';
import { buildTasteBlend, TASTE2_MAX_WEIGHT } from './taste2';

const NOW = 1_800_000_000;
const tag = (name: string) => ({ name, label: name, source: 'Deezer', scope: 'genre', confidence: 1 });
const row = (key: string, track: Record<string, unknown> | null) => ({ key, kind: 'complete', ts: NOW - 3600, track });
/** What an imported Spotify/ListenBrainz play really looks like once stored. */
const imported = (n: number) => row(`imp-${n}`, { key: `imp-${n}`, title: `Song ${n}`, artists: ['Some Artist'] });
const real = (n: number) => row(`live-${n}`, { key: `live-${n}`, title: `Song ${n}`, artists: ['OsamaSon'], tags: [tag('hip-hop')], bpm: 140 });

describe('taste counts evidence, not row count (TASTE-EVIDENCE-001)', () => {
  it('a profile built only from tagless imports has no evidence and claims no weight', () => {
    const rows = Array.from({ length: 300 }, (_, i) => imported(i));
    const t = buildTaste(rows, NOW);
    expect(t.events, 'the rows are still counted, for reporting').toBe(300);
    expect(t.informative, 'none of them taught a genre or a tempo').toBe(0);
    expect(Object.keys(t.genres)).toEqual([]);
    expect(buildTasteBlend(rows as never, NOW, null).weight).toBe(0);
  });

  it('real plays with genres do claim weight, and imports cannot inflate it', () => {
    const live = Array.from({ length: 12 }, (_, i) => real(i));
    const alone = buildTasteBlend(live as never, NOW, null).weight;
    expect(alone).toBeGreaterThan(0);
    expect(alone).toBeLessThanOrEqual(TASTE2_MAX_WEIGHT);
    const padded = buildTasteBlend([...live, ...Array.from({ length: 2000 }, (_, i) => imported(i))] as never, NOW, null).weight;
    expect(padded).toBeCloseTo(alone, 6);
  });

  it('a tempo alone is still something learned', () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(`b-${i}`, { key: `b-${i}`, title: 'x', artists: ['a'], bpm: 170 }));
    const t = buildTaste(rows, NOW);
    expect(t.informative).toBe(20);
    expect(t.bpm).toBeCloseTo(170, 6);
    expect(buildTasteBlend(rows as never, NOW, null).weight).toBeGreaterThan(0);
  });
});
