/**
 * Manual Next at an exhausted shuffled round. Android's PlayQueue.findNext(wrap, manual): automatic advance stops at
 * the end of an exhausted play-once round, while an explicit Next (manual) opens the next round and plays a song.
 */
import { describe, expect, it } from 'vitest';
import { row } from './engine/quality/fixtures';
import { stepQueue } from './util';

const items = ['a', 'b', 'c', 'd'].map((k) => row(k, `Artist ${k}`));
const everyHeard = new Set(['a', 'b', 'c', 'd']);
const base = { shuffle: true, repeat: 'off' as const, heard: everyHeard, rand: () => 0.1 };

describe('shuffled round exhausted (repeat off)', () => {
  it('automatic advance stops at the end of the round', () => {
    expect(stepQueue(items, 'd', 1, new Set(), base)).toBeNull();
  });

  it('an explicit Next opens a new round and plays a different song', () => {
    const step = stepQueue(items, 'd', 1, new Set(), { ...base, manual: true });
    expect(step).not.toBeNull();
    expect(step!.wrapped).toBe(true);
    expect(step!.item.track.key).not.toBe('d');
  });
});
