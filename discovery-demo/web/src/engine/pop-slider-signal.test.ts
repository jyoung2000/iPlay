/**
 * POP-SLIDER-001 fix (owner, 2026-12-08: "ensure the 3 sliders ... accurately affect the find my next favorites
 * button").
 *
 * The Underground↔Mainstream slider reads how widely played a song is. Its best signal is the song's OWN listen
 * figure — Deezer's track rank, or a SoundCloud play count — which providers hand over as `extra.popularity` /
 * `extra.plays`. `makeTrack` (track.ts) flattens `extra` ONTO the track, so `track.extra` does not exist on any song
 * the app builds, and both readers (`popSignal`, `characteristicsOf`) found nothing. The slider was left with only the
 * artist's follower count: the same reading for every song by one artist, so songs could not be told apart at all.
 *
 * These tests pin the signal reaching the scorer from either shape, flattened or nested.
 */
import { describe, expect, it } from 'vitest';
import { Deezer } from './deezer';
import { makeTrack } from './track';
import { characteristicsOf, extraField } from './local-api';

const dzTrack = (rank: number) =>
  new Deezer(null as never).toTrack({ id: 1, title: 'x', artist: { id: 2, name: 'a' }, rank, album: { id: 3 } } as never) as unknown as Record<string, unknown>;

describe('extraField: a provider extra, read from wherever makeTrack left it', () => {
  it('reads the flattened shape makeTrack actually produces', () => {
    const t = makeTrack({ id: 'k', title: 't', artists: ['a'], extra: { popularity: 1000, plays: null } } as never) as unknown as Record<string, unknown>;
    expect(t['extra'], 'makeTrack flattens extra onto the track').toBeUndefined();
    expect(t['popularity']).toBe(1000);
    expect(extraField(t, 'popularity')).toBe(1000);
  });

  it('still reads a nested extra, for a song stored or built that way', () => {
    expect(extraField({ extra: { popularity: 2000 } }, 'popularity')).toBe(2000);
  });

  it('prefers a real top-level value over a nested one, and skips null/undefined', () => {
    expect(extraField({ popularity: 5, extra: { popularity: 9 } }, 'popularity')).toBe(5);
    expect(extraField({ popularity: null, extra: { popularity: 9 } }, 'popularity')).toBe(9);
    expect(extraField({ popularity: 0, extra: { popularity: 9 } }, 'popularity'), 'zero is a real reading').toBe(0);
    expect(extraField({}, 'popularity')).toBeUndefined();
    expect(extraField(null, 'popularity')).toBeUndefined();
  });
});

describe("POP-SLIDER-001: a song's own listen figure reaches the slider", () => {
  it('a Deezer song carries its rank where the popularity reader looks', () => {
    expect(extraField(dzTrack(1_000_000), 'popularity')).toBe(1_000_000);
    expect(extraField(dzTrack(1000), 'popularity')).toBe(1000);
  });

  it('a 1000x rank difference is a real difference in the reading, not one flat value', () => {
    const obscure = characteristicsOf(dzTrack(1000) as never, null)['popularity'];
    const chartTopper = characteristicsOf(dzTrack(1_000_000) as never, null)['popularity'];
    expect(obscure).toBe(1000);
    expect(chartTopper).toBe(1_000_000);
    expect(Number(chartTopper)).toBeGreaterThan(Number(obscure));
  });

  it('a SoundCloud play count is read the same way', () => {
    const t = makeTrack({ id: 'sc', title: 't', artists: ['a'], extra: { license: null, plays: 250_000 } } as never) as unknown as Record<string, unknown>;
    expect(extraField(t, 'plays')).toBe(250_000);
  });

  it("an Apple song's named genre is read the same way, so it still becomes the song's tag", () => {
    const t = makeTrack({ id: 'ap', title: 't', artists: ['a'], extra: { genre: 'Hip-Hop/Rap' } } as never) as unknown as Record<string, unknown>;
    expect(extraField(t, 'genre')).toBe('Hip-Hop/Rap');
    const genres = characteristicsOf(t as never, null)['genres'] as string[];
    expect(genres.length, 'the Apple genre must survive as a tag').toBeGreaterThan(0);
  });

  it('a song with nothing known keeps a null reading, so the scorer leaves it alone', () => {
    const t = makeTrack({ id: 'n', title: 't', artists: ['a'] } as never) as unknown as Record<string, unknown>;
    expect(extraField(t, 'popularity')).toBeUndefined();
    expect(characteristicsOf(t as never, null)['popularity']).toBeNull();
  });
});
