import { expect, it } from 'vitest';
import { artistKey, matchRecordings, parseTitle } from './identity';
import { parseItunes } from './apple';
import { classify } from './classify';
import { genreTags } from './genres';
import { collaboratorsOf, mergeSimilar } from './artist-circle';
import { partitionFeatures, type ArtistSummary } from './artists';
import { resolveHits } from './listen/identify';

it('keeps title words, separates guest-only overlaps and checks separate version fields even for the same ISRC', () => {
  const a = { title: 'With Or Without You', artist: 'D’Angelo - Topic', duration: 201 };
  expect(parseTitle(a.title).core).toBe('with or without you');
  expect(artistKey(a.artist)).toBe('dangelo');
  expect(matchRecordings(a, { ...a, artist: 'Dangelo' }).verdict).toBe('same');
  expect(matchRecordings({ ...a, artists: ['East', 'Guest'] }, { ...a, artists: ['West', 'Guest'] }).verdict).toBe('different');
  expect(matchRecordings({ ...a, artist: 'West & East' }, { ...a, artist: 'West & South' }).verdict).toBe('different');
  expect(matchRecordings({ ...a, version: 'South Remix' }, { ...a, version: 'North Remix' }).verdict).toBe('different');
  expect(matchRecordings({ ...a, isrc: 'US-AA1-22-00001' }, { ...a, isrc: 'usaa12200001', version: 'Live' }).verdict).toBe('different');
});

it('checks later catalogues for a confirmed recording before accepting a title match', async () => {
  const song = { title: 'Rain', artist: 'Sky', artists: ['Sky'], isrc: 'US-AA1-22-00001' };
  const result = await resolveHits([{ ...song, artwork: null, url: '', snippet: '', ranges: [], evidence: { kind: 'lyrics', snippet: '', ranges: [] } }], {
    deezer: { search: async () => [{ ...song, isrc: null, key: 'dz:1', provider: 'deezer' }] } as never,
    apple: { search: async () => [{ ...song, isrc: 'usaa12200001', key: 'apple:1', provider: 'apple' }] } as never,
  }, {});
  expect(result.results[0]?.key).toBe('apple:1');
});

it('keeps compound genres and prioritises explicit track evidence over inferred artist tags', () => {
  const tags = genreTags('Deep House / Techno, deep house; free download', 'Store', 'track', 0.7);
  expect(tags.map(t => t.name)).toEqual(['deep-house', 'techno']);
  const artist = { ...genreTags('Hip-Hop/Rap', 'Profile', 'artist', 1)[0]!, inferred: true };
  expect(artist.name).toBe('hip-hop');
  expect(classify([artist, ...tags], null)).toEqual(classify(tags, null));
  expect(classify(tags, null)).not.toBeNull();
  const [song] = parseItunes({ results: [{ wrapperType: 'track', kind: 'song', trackId: 1,
    trackName: 'Lost', artistName: 'Sky', primaryGenreName: 'R&B/Soul' }] });
  expect(song?.tags).toMatchObject([{ name: 'r&b', scope: 'track' }]);
});

it('finds guests in titles without counting a reissue twice or counting unrelated rows', () => {
  const songs = ['Rain (feat. D’Angelo)', 'Rain (Remastered) (feat. Dangelo)', 'Light (with D’Angelo)']
    .map(title => ({ title, artists: ['Sky'], artist: 'Sky' }));
  expect(collaboratorsOf('Sky', songs)).toMatchObject([{ name: 'D’Angelo', songs: 2 }]);
  expect(partitionFeatures(songs, 'Dangelo').features).toHaveLength(3);
});

it('merges artist spellings across services and promotes corroborated suggestions at the cutoff', () => {
  const row = (name: string, provider: ArtistSummary['provider'] = 'deezer') =>
    ({ id: provider + name, name, provider } as ArtistSummary);
  const list = mergeSimilar('Sky', [row('Sun'), row('D’Angelo'), row('Unknown')],
    [row('East', 'ytmusic'), row('Dangelo - Topic', 'ytmusic'), row('Sky - Topic', 'ytmusic')], 2);
  expect(list.map(x => x.name)).toEqual(['Sun', 'D’Angelo']);
  expect(list[1]?.from).toEqual(['deezer', 'ytmusic']);
});
