/**
 * DISCOVER-LEAN-001: the listening-focus filter keeps an untagged row only through a direct connection to a
 * compatible starting song. The dials' lanes (a less-followed related act, a deep cut, an album of the asked period)
 * are such connections. Measured before this: every deep cut a run gathered vanished before the bench, because the
 * artist's own catalogue listing carries no genre and `deep_cut` was not on the list.
 */
import { describe, expect, it } from 'vitest';
import { discoveryFilter } from './listener-preferences';
import { makeTag } from './genres';
import type { Scored } from './engine';
import type { Dict } from './shape';

const focus = { mains: new Set(['pop']), subs: [] as { name: string; label: string; score: number }[] };
const seed: Dict = { key: 'seed|hit', title: 'Hit', artists: ['Star'], tags: [makeTag('Pop', 'test', 'album', 0.9)] };
const tagsFor = (t: Dict) => ((t['tags'] as ReturnType<typeof makeTag>[] | undefined) ?? []).filter((x): x is NonNullable<typeof x> => !!x);
const row = (key: string, relation: string, tags: unknown[] = []): Scored => ({
  track: { key, title: key, artists: ['Someone'], tags, provenance: [{ seed: 'seed|hit', relation, source: 'deezer-underground', rank: 0, via: null }] } as never,
  final: 0.5, coverage: 0.5, tier: 'related', factors: {}, weightsUsed: {}, reasons: [], uncertainty: [], newRelease: false, bestSeed: 'seed|hit',
} as unknown as Scored);

describe('DISCOVER-LEAN-001: the focus filter treats the dials\' lanes as direct connections', () => {
  const keep = discoveryFilter(focus, tagsFor, [seed]);
  it('an untagged deep cut, less-followed act or period album row survives the final pass', () => {
    const rows = [row('cut', 'deep_cut'), row('ug', 'underground_artist_top'), row('era', 'era_album')];
    expect(keep(rows, true).map((r) => r.track.key)).toEqual(['cut', 'ug', 'era']);
  });
  it('an untagged plain search hit still does not', () => {
    expect(keep([row('search', 'search_match')], true)).toEqual([]);
  });
});
