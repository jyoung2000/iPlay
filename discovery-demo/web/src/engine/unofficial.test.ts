/**
 * UNOFFICIAL-SONGS-001: the filter that turns YouTube's videos listing into related unreleased songs,
 * remixes and mashups. Pure functions - no network, no store.
 */
import { describe, expect, it } from 'vitest';
import { isUnofficialCandidate, unofficialQueries, unofficialRelation } from './unofficial';

const seed = { key: 'a|song', title: 'Song', artists: ['A'], provider: 'deezer', platform_id: '1', duration: 200 };
const vid = (over: Record<string, unknown>) => ({ provider: 'ytmusic', kind: 'video', duration: 200, ...over });

describe('unofficialQueries', () => {
  it('names the song and its artist, bounded to a couple of questions', () => {
    const qs = unofficialQueries(seed);
    expect(qs.length).toBeGreaterThan(0);
    expect(qs.length).toBeLessThanOrEqual(2);
    expect(qs.every((q) => q.includes('A') && q.includes('Song'))).toBe(true);
  });

  it('drops decorations, so a live version still asks about the song itself', () => {
    expect(unofficialQueries({ title: 'Song (Live at Wembley)', artists: ['A'] })[0]).toBe('A Song remix');
  });

  it('no title and no artist asks nothing', () => {
    expect(unofficialQueries({ title: '', artists: [] })).toEqual([]);
  });
});

describe('unofficialRelation', () => {
  it('a remix keeping the starting artist is a different recording, not the seed', () => {
    expect(unofficialRelation({ title: 'Song (DJ X Remix)', artists: ['A'], duration: 200 }, seed)).toBe('artist');
  });
  it('a remix credited to the remixer but keeping the song title is a variant', () => {
    expect(unofficialRelation({ title: 'Song (DJ X Remix)', artists: ['DJ X'], duration: 200 }, seed)).toBe('variant');
  });
  it('the seed compared with itself is the seed (dropped)', () => {
    expect(unofficialRelation(seed, seed)).toBeNull();
  });
});

describe('isUnofficialCandidate', () => {
  it('keeps a remix of a starting song (a different recording, its own id)', () => {
    expect(isUnofficialCandidate(vid({ platform_id: 'r1', title: 'Song (DJ X Remix)', artists: ['A'] }), [seed])).toBe(true);
  });
  it('keeps unreleased music by the same artist (a different title)', () => {
    expect(isUnofficialCandidate(vid({ platform_id: 'u1', title: 'Brand New', artists: ['A'] }), [seed])).toBe(true);
  });
  it('keeps a mashup credited to another artist that keeps the song title', () => {
    expect(isUnofficialCandidate(vid({ platform_id: 'm1', title: 'Song (Mashup)', artists: ['DJ Q'], duration: 180 }), [seed])).toBe(true);
  });
  it('drops the original recording again (another upload of the seed)', () => {
    expect(isUnofficialCandidate(vid({ platform_id: 's1', title: 'Song', artists: ['A'] }), [seed])).toBe(false);
  });
  it('drops an unrelated upload', () => {
    expect(isUnofficialCandidate(vid({ platform_id: 'x1', title: 'Other Track', artists: ['Z'], duration: 180 }), [seed])).toBe(false);
  });
  it('drops a live recording (a different performance)', () => {
    expect(isUnofficialCandidate(vid({ platform_id: 'l1', title: 'Song (Live at Wembley)', artists: ['A'], duration: 260 }), [seed])).toBe(false);
  });
  it('drops compilations and spoken-word uploads', () => {
    for (const title of ['Song [Full Album]', 'Song mixtape 2026', 'Song reaction video', 'Song interview', 'Song podcast']) {
      expect(isUnofficialCandidate(vid({ platform_id: 'c1', title, artists: ['A'] }), [seed])).toBe(false);
    }
  });
  it('drops a stub clip and a very long upload', () => {
    expect(isUnofficialCandidate(vid({ platform_id: 'p1', title: 'Song (Remix)', artists: ['A'], duration: 20 }), [seed])).toBe(false);
    expect(isUnofficialCandidate(vid({ platform_id: 'p2', title: 'Song (Remix)', artists: ['A'], duration: 3600 }), [seed])).toBe(false);
  });
  it('drops an upload with no artist at all', () => {
    expect(isUnofficialCandidate(vid({ platform_id: 'n1', title: 'Song (Remix)', artists: [] }), [seed])).toBe(false);
  });
});

/**
 * Measured 2026-12-05 against real videos-search rows for a "HUMBLE." / Kendrick Lamar seed: a fan
 * upload is titled "Kendrick Lamar - HUMBLE. (WELLS Remix) TikTok Edit Remix" and credited to the
 * uploader's channel ("Chill Melodies"), so an exact-core comparison kept 0 of 16 rows and the setting
 * recommended nothing. The song is recognised by its words instead.
 */
describe('unofficialRelation on real YouTube uploads', () => {
  const humble = { key: 'h|humble', title: 'HUMBLE.', artists: ['Kendrick Lamar'], provider: 'ytmusic', platform_id: 'H4RELGc9su8', duration: 177 };
  const up = (title: string, artists: string[], duration: number | null = 180) => ({ provider: 'ytmusic', kind: 'video', platform_id: title.slice(0, 11), title, artists, duration });
  it('keeps a fan remix titled after the song but credited to the uploader', () => {
    expect(unofficialRelation(up('Kendrick Lamar - HUMBLE. (WELLS Remix) TikTok Edit Remix', ['Chill Melodies'], 181), humble)).toBe('variant');
    expect(unofficialRelation(up('Kendrick Lamar - Humble | DJ Discretion Remix', ['DJ Discretion'], 186), humble)).toBe('variant');
  });
  it('keeps a mashup of the song and another act', () => {
    expect(unofficialRelation(up('Linkin Park vs. Kendrick Lamar - HUMBLE FROM YOU. (mashup)', ['Ma2shups'], 172), humble)).toBe('variant');
  });
  it('keeps the official remix credited to the artist', () => {
    expect(unofficialRelation(up('HUMBLE. (SKRILLEX REMIX)', ['Kendrick Lamar', 'Skrillex'], 157), humble)).toBe('artist');
  });
  it('drops an upload of another song that merely names the artist', () => {
    expect(unofficialRelation(up('Kendrick Lamar - Not Like Us (Remix)', ['Some Channel'], 260), humble)).toBeNull();
  });
  it("drops a stranger's upload whose title is only common words", () => {
    const intro = { key: 'i|intro', title: 'Intro', artists: ['The Band'], provider: 'deezer', platform_id: '2', duration: 90 };
    expect(unofficialRelation(up('The Other Band - Intro (Remix)', ['The Other Band'], 95), intro)).toBeNull();
    expect(unofficialRelation(up('The Band - Intro (Remix)', ['The Band'], 95), intro)).toBe('artist');
  });
});
