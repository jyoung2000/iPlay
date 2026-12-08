/**
 * QUEUE-PLAY-ALL-001 (owner, 2026-12-08): "I play songs from my queue and I feel like all songs aren't being played
 * in queue before running out songs and needing to wait to find more songs. Ensure this isn't the case."
 *
 * The Discover queue's shuffle chose only from songs whose download had finished, so a queue holding unplayed songs
 * that could stream reported itself dry: the listener waited for discovery with songs still unplayed in front of them.
 * Every unplayed song in the queue takes its turn before the round is over. Songs already held still go first.
 */
import { describe, expect, it } from 'vitest';
import type { RecItem, Track } from './api';
import { inOrderReady, resetShuffleNextForTests, stepQueue } from './util';

const yt = (id: string) => `https://music.youtube.com/watch?v=${id.padEnd(11, 'x')}`;
const row = (key: string, link: string | null): RecItem => ({
  rank: 1,
  track: { key, title: key, artist: `artist-${key}`, url: link ?? undefined },
  playback: { open: link ? [{ url: link, label: 'Open' }] : [], preview: `/api/preview/deezer/${key}`, embed: null },
}) as unknown as RecItem;
const held = (...keys: string[]) => {
  const set = new Set(keys);
  return (t: Track) => set.has(t.key);
};

/** The Discover queue as the app drives it: shuffled order already in the list, so playback walks it (inOrder). */
const queueOpts = (o: Partial<Parameters<typeof stepQueue>[4]>) =>
  ({ shuffle: true, inOrder: true, repeat: 'off' as const, heard: new Set<string>(), ...o }) as Parameters<typeof stepQueue>[4];

/** Walk the queue the way the app does: play, mark heard, step again, until nothing follows. */
function walk(rows: RecItem[], o: Parameters<typeof stepQueue>[4]): string[] {
  resetShuffleNextForTests();
  const heard = new Set<string>([rows[0]!.track.key]);
  const order = [rows[0]!.track.key];
  for (let guard = 0; guard < rows.length * 3; guard++) {
    const step = stepQueue(rows, order[order.length - 1]!, 1, new Set(), { ...o, heard });
    if (!step || step.wrapped) break;
    order.push(step.item.track.key);
    heard.add(step.item.track.key);
  }
  return order;
}

describe('QUEUE-PLAY-ALL-001: the queue plays every song it holds before it needs more', () => {
  // Ten songs in the queue; four finished downloading, six are still coming down but carry a streamable link.
  const rows = [row('a', yt('a')), row('b', yt('b')), row('c', yt('c')), row('d', yt('d')), row('e', yt('e')),
    row('f', yt('f')), row('g', yt('g')), row('h', yt('h')), row('i', yt('i')), row('j', yt('j'))];
  const ready = held('a', 'b', 'c', 'd');

  it('plays all ten, not just the four already downloaded', () => {
    const played = walk(rows, queueOpts({ ready, readyLater: inOrderReady(ready, rows) }));
    expect(played).toHaveLength(10);
    expect(new Set(played)).toEqual(new Set(rows.map((x) => x.track.key)));
  });

  it('takes the songs already held first, so the queue never waits on a download while a held song is unplayed', () => {
    const played = walk(rows, queueOpts({ ready, readyLater: inOrderReady(ready, rows) }));
    expect(played.slice(0, 4).sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('still reports nothing to follow once every song really has been played', () => {
    resetShuffleNextForTests();
    const heard = new Set(rows.map((x) => x.track.key));
    expect(stepQueue(rows, 'j', 1, new Set(), queueOpts({ ready, readyLater: inOrderReady(ready, rows), heard }))).toBeNull();
  });

  it('still passes over a song no platform can give, held or streamable', () => {
    const withDud = [row('a', yt('a')), row('dud', null), row('c', yt('c'))];
    const r = held('a');
    const played = walk(withDud, queueOpts({ ready: r, readyLater: inOrderReady(r, withDud) }));
    expect(played).toEqual(['a', 'c']);
  });

  it('without the looser test (a plain browser holds no files) the walk is unchanged', () => {
    const played = walk(rows, queueOpts({ ready: undefined, readyLater: undefined }));
    expect(played).toHaveLength(10);
  });
});

describe('the stall this fixes', () => {
  it('with the held-files-only test alone, the queue stops after the four downloaded songs', () => {
    const rows = [row('a', yt('a')), row('b', yt('b')), row('c', yt('c')), row('d', yt('d')), row('e', yt('e')), row('f', yt('f'))];
    const played = walk(rows, queueOpts({ ready: held('a', 'b', 'c', 'd') }));
    expect(played).toEqual(['a', 'b', 'c', 'd']);
  });
});
