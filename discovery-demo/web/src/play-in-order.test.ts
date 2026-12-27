/**
 * PLAY-IN-ORDER-001 (owner, 2026-12-05: "let the song play in order while it downloads from the selected platform").
 *
 * In order, the next and previous songs are the list's own: a song whose download has not finished takes its turn
 * when it carries a link the shells can stream (the player streams it while the file downloads). A row no platform
 * can give is still passed over, and shuffle still steps between songs already held.
 */
import { describe, expect, it } from 'vitest';
import type { RecItem, Track } from './api';
import { followReady, inOrderReady, resetShuffleNextForTests, stepQueue, streamableNow } from './util';
import { orderedHistory, preloadOrder } from './engine/runway';

const yt = (id: string) => `https://music.youtube.com/watch?v=${id.padEnd(11, 'x')}`;
const row = (key: string, link: string | null): RecItem => ({
  rank: 1,
  track: { key, title: key, artist: 'A', url: link ?? undefined },
  playback: { open: link ? [{ url: link, label: 'Open' }] : [], preview: `/api/preview/deezer/${key}`, embed: null },
}) as unknown as RecItem;
const held = (...keys: string[]) => {
  const set = new Set(keys);
  return (t: Track) => set.has(t.key);
};
const opts = (o: Partial<Parameters<typeof stepQueue>[4]> = {}) => ({ shuffle: false, repeat: 'off' as const, heard: new Set<string>(), ...o });

it('replays the selected suffix in order without clearing discovery or shuffle history', () => {
  const rows = ['a','b','c','d','e'].map(k => row(k, yt(k)));
  const played = new Set(['a','b','c','d']);
  const walk = ['b','c','d','e'];
  const next = (key:string) => stepQueue(rows, key, 1, new Set(), opts({
    discover:true, heard:orderedHistory(played, walk, key)
  }))?.item.track.key;
  expect(next('b')).toBe('c');
  expect(next('c')).toBe('d');
  expect(next('d')).toBe('e');
  expect(next('e')).toBeUndefined();
  expect(preloadOrder(['a',...walk], k=>k, {currentKey:'b', sequential:true, skipHeard:true,
    heard:orderedHistory(played, walk, 'b')})).toEqual([...walk,'a']);
  expect([...played]).toEqual(['a','b','c','d']);
});

it('prefers the next held song over a stale source hint in a browser, then falls back before wrapping', () => {
  const rows = [row('a', null), row('b', null), row('c', null), row('d', yt('d'))];
  const ready = held('a', 'c');
  const options = opts({ ready, readyLater: inOrderReady(ready, rows, t => t.key === 'b' ? yt('b') : null) });
  expect(stepQueue(rows, 'a', 1, new Set(), options)?.item.track.key).toBe('c');
  expect(stepQueue(rows, 'c', 1, new Set(), options)?.item.track.key).toBe('d');
  expect(stepQueue(rows, 'a', 1, new Set(['c']), options)?.item.track.key).toBe('b');
  expect(stepQueue(rows, 'd', 1, new Set(), options)).toBeNull();
});

describe('streamableNow', () => {
  it('is true for a song with a YouTube or SoundCloud link, false for one with only a catalogue page', () => {
    expect(streamableNow({ url: yt('abc') }, null)).toBe(true);
    expect(streamableNow({ url: 'https://www.deezer.com/track/1' }, { open: [{ url: 'https://soundcloud.com/someone/a-song' }] } as never)).toBe(true);
    expect(streamableNow({ url: 'https://www.deezer.com/track/1' }, { open: [] } as never)).toBe(false);
    expect(streamableNow({ url: 'https://open.spotify.com/track/1' }, null)).toBe(false);
  });
});

describe('in order, a song that is still downloading takes its turn', () => {
  const rows = [row('a', yt('a')), row('b', yt('b')), row('c', null), row('d', yt('d'))];

  it('plays the next song in the list while it downloads, instead of jumping to one already held', () => {
    const ready = inOrderReady(held('a', 'd'), rows);
    expect(stepQueue(rows, 'a', 1, new Set(), opts({ ready }))?.item.track.key).toBe('b');
  });

  it('passes over a row no platform can give (no streamable link and not held)', () => {
    const ready = inOrderReady(held('a', 'd'), rows);
    expect(stepQueue(rows, 'b', 1, new Set(), opts({ ready }))?.item.track.key).toBe('d');
  });

  it('steps back to the previous song in the list even while it downloads', () => {
    const ready = inOrderReady(held('a', 'd'), rows);
    expect(stepQueue(rows, 'd', -1, new Set(), opts({ ready }))?.item.track.key).toBe('b');
  });

  it("takes a catalogue-only row in its turn once the preloader has found its full song's link", () => {
    const deezerOnly = [row('a', yt('a')), row('z', 'https://www.deezer.com/track/9'), row('d', yt('d'))];
    const hint = (t: Track) => (t.key === 'z' ? yt('zcopy') : null);
    expect(stepQueue(deezerOnly, 'a', 1, new Set(), opts({ ready: inOrderReady(held('a', 'd'), deezerOnly, hint) }))?.item.track.key).toBe('z');
    expect(stepQueue(deezerOnly, 'a', 1, new Set(), opts({ ready: inOrderReady(held('a', 'd'), deezerOnly) }))?.item.track.key).toBe('d');
  });

  it('is no filter at all where the shell holds no files (a plain browser)', () => {
    expect(inOrderReady(undefined, rows)).toBeUndefined();
  });
});

describe('followReady: one test for Next, the song ending and the Up Next row the player blends into', () => {
  // Phone, 0.20.63 diagnostic: Up Next kept the held-files test, so the engine blended from "Forever Ever" into a held
  // song two places later instead of "News or Something" (SoundCloud, still downloading).
  const rows = [row('forever', 'https://soundcloud.com/a/forever'), row('news', 'https://soundcloud.com/futureisnow/news'), row('six', yt('six'))];
  const ready = held('forever', 'six');
  it('in order, the first Up Next song is the list\'s next song even while it downloads', () => {
    const follow = followReady(false, ready, inOrderReady(ready, rows));
    expect(rows.slice(1).filter((x) => !follow || follow(x.track))[0]?.track.key).toBe('news');
  });
  it('under shuffle, Up Next keeps to songs already held', () => {
    const follow = followReady(true, ready, inOrderReady(ready, rows));
    expect(rows.slice(1).filter((x) => !follow || follow(x.track)).map((x) => x.track.key)).toEqual(['six']);
  });
});

describe('shuffle is unchanged', () => {
  it('still only picks songs already held (App passes the plain readiness test under shuffle)', () => {
    const rows = [row('a', yt('a')), row('b', yt('b')), row('c', yt('c'))];
    const picks = new Set<string>();
    for (let i = 0; i < 30; i++) {
      resetShuffleNextForTests();
      const step = stepQueue(rows, 'a', 1, new Set(), opts({ shuffle: true, ready: held('a', 'c'), rand: () => i / 30 }));
      if (step) picks.add(step.item.track.key);
    }
    expect([...picks]).toEqual(['c']);
  });
});

it('ordered Discover skips linked history, collects missed rows and never wraps into a replay', () => {
  const rows = ['late','now','heard','fresh'].map(key=>row(key,yt(key)));
  const heard = new Set(['now','heard']);
  const next = (key:string, discover=true) => stepQueue(rows,key,1,new Set(),opts({heard,discover,manual:true}))?.item.track.key;
  expect(next('now')).toBe('fresh');
  expect(next('now',false)).toBe('heard');
  heard.add('fresh');
  expect(next('fresh')).toBe('late');
  heard.add('late');
  expect(next('late')).toBeUndefined();
});
