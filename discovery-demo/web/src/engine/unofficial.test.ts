/**
 * UNOFFICIAL-SONGS-001: the filter that turns YouTube's videos listing into related unreleased songs,
 * remixes and mashups. Pure functions - no network, no store.
 */
import { describe, expect, it } from 'vitest';
import { isUnofficialCandidate, unofficialArtistQueries, unofficialQueries, unofficialRelation, UNOFFICIAL_ARTIST_BUDGET } from './unofficial';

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
    expect(unofficialRelation({ title: 'Song (DJ X Remix)', artists: ['A'], duration: 200 }, seed)).toBe('variant');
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
  it('keeps unreleased music by the same artist (a different title) when it is marked as such', () => {
    expect(isUnofficialCandidate(vid({ platform_id: 'u1', title: 'Brand New (Unreleased)', artists: ['A'] }), [seed])).toBe(true);
    // Unmarked, it is most likely the artist's own official release: not unofficial music.
    expect(isUnofficialCandidate(vid({ platform_id: 'u2', title: 'Brand New', artists: ['A'] }), [seed])).toBe(false);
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
    expect(unofficialRelation(up('HUMBLE. (SKRILLEX REMIX)', ['Kendrick Lamar', 'Skrillex'], 157), humble)).toBe('variant');
  });
  it('drops an upload of another song that merely names the artist', () => {
    // Owner, 2026-12-05: remix is one of the terms, so another song's remix by a starting artist is found.
    expect(unofficialRelation(up('Kendrick Lamar - Not Like Us (Remix)', ['Some Channel'], 260), humble)).toBe('remix');
    expect(unofficialRelation(up('Not Like Us (Remix)', ['Some Channel'], 260), humble)).toBeNull(); // artist not named
  });
  it("drops a stranger's upload whose title is only common words", () => {
    const intro = { key: 'i|intro', title: 'Intro', artists: ['The Band'], provider: 'deezer', platform_id: '2', duration: 90 };
    expect(unofficialRelation(up('The Other Band - Intro (Remix)', ['The Other Band'], 95), intro)).toBeNull();
    expect(unofficialRelation(up('The Band - Intro (Remix)', ['The Band'], 95), intro)).toBe('variant');
  });
});

describe('unofficialArtistQueries (rule A: one unreleased ask per artist)', () => {
  it('asks once per distinct lead artist, not per seed', () => {
    const qs = unofficialArtistQueries([
      { title: 'Song', artists: ['Playboi Carti'] },
      { title: 'Other', artists: ['playboi carti'] },
      { title: 'X', artists: ['Lil Uzi Vert'] },
    ]);
    expect(qs.map((q) => q.query)).toEqual([
      'Playboi Carti unreleased', 'Playboi Carti remix', 'Playboi Carti mashup', 'Playboi Carti leak',
      'Lil Uzi Vert unreleased', 'Lil Uzi Vert remix', 'Lil Uzi Vert mashup', 'Lil Uzi Vert leak',
    ]);
    expect(qs[0]!.seed.title).toBe('Song');
  });

  it('is bounded to a handful of artists', () => {
    const seeds = ['A', 'B', 'C', 'D', 'E', 'F'].map((a, i) => ({ title: `S${i}`, artists: [a] }));
    expect(UNOFFICIAL_ARTIST_BUDGET).toBe(4);
    const qs = unofficialArtistQueries(seeds);
    // Four artists, four terms each (unreleased, remix, mashup, leak): 16 small searches at most.
    expect(new Set(qs.map((q) => q.artist))).toEqual(new Set(['A', 'B', 'C', 'D']));
    expect(qs).toHaveLength(16);
  });

  it('asks nothing without an artist', () => {
    expect(unofficialArtistQueries([{ title: 'Song', artists: [] }])).toEqual([]);
    expect(unofficialArtistQueries([])).toEqual([]);
  });
});

/**
 * UNOFFICIAL-SONGS-001: the owner's real rows (measured 2026-12-05) through the new rules. A row is a
 * YouTube upload as the videos search returns it: its title, the uploader's channel and its seconds.
 * Rows 9-11 are the ones already kept today and must stay kept.
 */
describe('the owner’s real uploads (measured 2026-12-05)', () => {
  const carti = { key: 'c|sky', title: 'Sky', artists: ['Playboi Carti'], provider: 'ytmusic', platform_id: 'c1', duration: 197 };
  const uzi = { key: 'u|xo', title: 'XO Tour Llif3', artists: ['Lil Uzi Vert'], provider: 'ytmusic', platform_id: 'u1', duration: 189 };
  const travis = { key: 't|sicko', title: 'SICKO MODE', artists: ['Travis Scott'], provider: 'ytmusic', platform_id: 't1', duration: 312 };
  const don = { key: 'd|smoke', title: 'Smoke', artists: ['Don Toliver'], provider: 'ytmusic', platform_id: 'd1', duration: 200 };
  const humble = { key: 'k|humble', title: 'HUMBLE.', artists: ['Kendrick Lamar'], provider: 'ytmusic', platform_id: 'H1', duration: 177 };
  const row = (title: string, channel: string, duration: number) => ({ provider: 'ytmusic', kind: 'video', platform_id: title.slice(0, 11), title, artists: [channel], duration });

  it('keeps the leaks and unreleased cuts by naming the artist and marking it', () => {
    expect(unofficialRelation(row('Playboi Carti - One Day (unreleased)', 'VibeCupcake', 170), carti)).toBe('leak');
    expect(unofficialRelation(row('Playboi carti - "Slatt Family" (UNRELEASED). Visuals', 'UndergroundWrld', 173), carti)).toBe('leak');
    expect(unofficialRelation(row('Playboi Carti - Push up (BBY BOI LEAK)', 'Brayy', 120), carti)).toBe('leak');
    expect(unofficialRelation(row('Lil Uzi Vert - Chosen One (Unreleased)', 'Bakin', 85), uzi)).toBe('leak');
    expect(unofficialRelation(row('Lil Uzi Vert - What You Doing (UNRELEASED)', 'UNRELEASED FEED', 200), uzi)).toBe('leak');
  });

  it('keeps a producer’s blend by the “x” marker', () => {
    const sweet = row('blaccmass - Sweet Wrap [Travis Scott x Don Toliver]', 'MoneyUnderseas', 180);
    expect(unofficialRelation(sweet, travis)).toBe('mashup');
    expect(unofficialRelation(sweet, don)).toBe('mashup');
  });

  it('drops a producer’s title that names the artist but carries no marker (that is the channel source’s job)', () => {
    expect(unofficialRelation(row('blaccmass - MEXIKODRO 2024 (Playboi Carti)', 'MoneyUnderseas', 82), carti)).toBeNull();
    expect(unofficialRelation(row('Lil Uzi Vert - Bankteller (produced by blaccmass)', 'blaccmass', 160), uzi)).toBeNull();
  });

  it("drops a starting artist's own official song: credited is not a marker (measured in the app, 2026-12-05)", () => {
    const yachty = { key: 'y|free', title: 'free xone', artists: ['Lil Yachty'], provider: 'soundcloud', platform_id: 'y1', duration: 100 };
    expect(unofficialRelation({ ...row('I LUV IT', 'Camila Cabello', 214), artists: ['Camila Cabello', 'Playboi Carti'] }, carti)).toBeNull();
    expect(unofficialRelation(row('Hate Me (feat. ian)', 'Lil Yachty', 132), yachty)).toBeNull();
    // ...while their own upload that IS marked is still found.
    expect(unofficialRelation(row('Kid Cudi (Unreleased)', 'Playboi Carti', 150), carti)).toBe('leak');
  });

  it('keeps the rows already kept today as a variant of the song', () => {
    expect(unofficialRelation(row('Playboi Carti - Sky ft.Yeat (Mashup)', 'Freitas', 259), carti)).toBe('variant');
    expect(unofficialRelation(row('Lil Uzi Vert - XO Tour Llif3 ft. 21 Savage (Mashup)', 'Freitas', 180), uzi)).toBe('variant');
    expect(unofficialRelation(row('Kendrick Lamar - HUMBLE. (WELLS Remix) TikTok Edit Remix', 'Chill Melodies', 181), humble)).toBe('variant');
  });
});
