/**
 * UNOFFICIAL-SONGS-001: the mashup channel source — reading a producer's channel and keeping the
 * uploads that name one of the listener's artists. The fixture below is a trimmed copy of a real
 * browse of Blaccmass's channel (UCJcfXkbW4cd0BP5qiEeCQFg, recorded 2026-12-05), not an invented
 * shape: a "Top songs" shelf of song rows and a "Videos" carousel of two-row items.
 */
import { describe, expect, it } from 'vitest';
import { isUnofficialChannelUpload } from './unofficial';
import { parseYtChannelUploads } from './ytmusic';

const twoRow = (title: string, artist: string, videoId: string) => ({
  musicTwoRowItemRenderer: {
    title: { runs: [{ text: title }] },
    subtitle: { runs: [{ text: artist }, { text: ' • ' }, { text: '318K views' }] },
    navigationEndpoint: { watchEndpoint: { videoId } },
    thumbnailRenderer: { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` }] } } },
  },
});

const channel = {
  contents: {
    singleColumnBrowseResultsRenderer: {
      tabs: [
        {
          tabRenderer: {
            content: {
              sectionListRenderer: {
                contents: [
                  {
                    musicShelfRenderer: {
                      title: { runs: [{ text: 'Top songs' }] },
                      contents: [
                        {
                          musicResponsiveListItemRenderer: {
                            flexColumns: [
                              { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'DRAGON BALL (FREESTYLE)', navigationEndpoint: { watchEndpoint: { videoId: 'Aeczu8uDJTc' } } }] } } },
                              { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Blaccmass' }, { text: ' • ' }, { text: '4.1M views' }, { text: ' • ' }, { text: '2:38' }] } } },
                            ],
                          },
                        },
                      ],
                    },
                  },
                  {
                    musicCarouselShelfRenderer: {
                      header: { musicCarouselShelfBasicHeaderRenderer: { title: { runs: [{ text: 'Videos' }] } } },
                      contents: [
                        twoRow('Playboi Carti - Ur The Moon (Produced by blaccmass)', 'Blaccmass', '8h_7yHGsiq8'),
                        twoRow('Lil Uzi Vert - Bankteller (produced by blaccmass)', 'Blaccmass', 'AbWQw0TRCKY'),
                        twoRow('Siete Statues', 'Blaccmass', 'QgUhWoCyYiA'),
                        // An album in the same carousel: a browse id, not a video, so it must fall out.
                        { musicTwoRowItemRenderer: { title: { runs: [{ text: 'Up Now' }] }, subtitle: { runs: [{ text: 'Single' }, { text: ' • ' }, { text: '2021' }] }, navigationEndpoint: { browseEndpoint: { browseId: 'MPREb_PXGu4odk0tE' } } } },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    },
  },
};

describe('parseYtChannelUploads', () => {
  it('reads a producer channel’s songs shelf and Videos carousel, and skips albums', () => {
    const items = parseYtChannelUploads(channel);
    expect(items.map((x) => x.title)).toEqual([
      'DRAGON BALL (FREESTYLE)',
      'Playboi Carti - Ur The Moon (Produced by blaccmass)',
      'Lil Uzi Vert - Bankteller (produced by blaccmass)',
      'Siete Statues',
    ]);
    const bank = items.find((x) => x.videoId === 'AbWQw0TRCKY')!;
    expect(bank.artists.map((a) => a.name)).toEqual(['Blaccmass']);
  });
});

const carti = { key: 'c|sky', title: 'Sky', artists: ['Playboi Carti'], provider: 'ytmusic', platform_id: 'c1', duration: 197 };
const uzi = { key: 'u|xo', title: 'XO Tour Llif3', artists: ['Lil Uzi Vert'], provider: 'ytmusic', platform_id: 'u1', duration: 189 };
const up = (title: string, artists: string[], duration: number | null = 180) => ({ provider: 'ytmusic', kind: 'song', platform_id: title.slice(0, 11), title, artists, duration });

describe('isUnofficialChannelUpload', () => {
  it('keeps a producer upload that names a starting artist, with no marker needed', () => {
    expect(isUnofficialChannelUpload(up('Playboi Carti - Ur The Moon (Produced by blaccmass)', ['Blaccmass'], 318), [carti])).toBe(true);
    expect(isUnofficialChannelUpload(up('Lil Uzi Vert - Bankteller (produced by blaccmass)', ['Blaccmass'], 160), [uzi])).toBe(true);
  });
  it('keeps a producer upload that repeats a starting song’s title', () => {
    expect(isUnofficialChannelUpload(up('Sky', ['Some Producer'], 200), [carti])).toBe(true);
  });
  it('drops a producer upload that names nobody in the run', () => {
    expect(isUnofficialChannelUpload(up('Siete Statues', ['Blaccmass'], 90), [carti, uzi])).toBe(false);
  });
  it('still drops the seed recording, live and non-music uploads', () => {
    expect(isUnofficialChannelUpload(up('Sky', ['Playboi Carti'], 197), [carti])).toBe(false);
    expect(isUnofficialChannelUpload(up('Playboi Carti - Sky (Live)', ['Blaccmass'], 300), [carti])).toBe(false);
    expect(isUnofficialChannelUpload(up('Playboi Carti - mixtape 2026', ['Blaccmass'], 300), [carti])).toBe(false);
  });
});
