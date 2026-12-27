// Legacy placement helpers remain covered separately from the visible queue.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pinNext, placeMood } from './engine/mood-apply';
import type { RecItem } from './api';

const row = (key: string, rank: number, extra: Partial<RecItem> = {}): RecItem => ({ track: { key, title: key } as never, rank, reasons: [], playback: {} as never, ...extra }) as RecItem;
const keys = (xs: RecItem[]) => xs.map((x) => x.track.key);
const list = () => ['a', 'b', 'c', 'd', 'e'].map((k, i) => row(k, i + 1));

describe('pinNext', () => {
  it('moves the song that plays next to just after the song playing, ranks renumbered', () => {
    const out = pinNext(list(), 'b', 'e');
    expect(keys(out)).toEqual(['a', 'b', 'e', 'c', 'd']);
    expect(out.map((x) => x.rank)).toEqual([1, 2, 3, 4, 5]);
  });
  it('leaves the list exactly as it is when it already agrees (same array, no re-render)', () => {
    const xs = list();
    expect(pinNext(xs, 'b', 'c')).toBe(xs);
  });
  it('does nothing without a song playing in the list, without a next song, or when next is not in it', () => {
    const xs = list();
    expect(pinNext(xs, null, 'e')).toBe(xs);
    expect(pinNext(xs, 'zz', 'e')).toBe(xs);
    expect(pinNext(xs, 'b', null)).toBe(xs);
    expect(pinNext(xs, 'b', 'zz')).toBe(xs);
    expect(pinNext(xs, 'b', 'b')).toBe(xs);
  });
  it('never moves a song that already played above the song playing (a repeat round keeps history in place)', () => {
    const xs = list();
    expect(pinNext(xs, 'c', 'a')).toBe(xs);
  });
  it('a mood re-arrangement followed by pinNext keeps the committed next song next', () => {
    const moved = placeMood(pinNext(list(), 'b', 'e'), ['d', 'c', 'e']);
    expect(keys(pinNext(moved, 'b', 'e'))[2]).toBe('e');
  });
});

describe('stable Now playing rows', () => {
  const app = readFileSync(resolve(process.cwd(), 'src', 'App.tsx'), 'utf8');
  it('prioritizes the next track for preparation without moving its row', () => {
    expect(app).toContain('const pinned = requested.length ? requested.filter(x => x.track.key !== playingKey) : nextKey ? ordered.filter');
    expect(app).not.toContain('pinNext(');
  });
  it('retains the visible order when mood and feedback change', () => {
    expect(app).not.toContain('placeMood(');
    expect(app).toContain('mergeRerank(prev.items, r.items, playedRef.current, { keepPositions: true })');
  });
});
