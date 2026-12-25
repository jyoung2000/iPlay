/**
 * QUEUE-RUNWAY-001 (owner, 2026-12-17): "a system or math to ensure the user never reaches the end of queue ... so they
 * aren't waiting on anything to download".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../api';
import { BackgroundFill } from './background-fill';
import { LISTENING_LOW_WATER, needsListeningDiscovery } from './discovery';
import { preloadOrder, RUNWAY, runwayLowWater, unheardCount } from './runway';

const t = (key: string) => ({ key, title: key }) as Track;

describe('the runway in songs', () => {
  it('is the skip-proof lead: (find + first download) / a skip, 20 songs at the measured figures', () => {
    expect(runwayLowWater(100)).toBe(Math.ceil((RUNWAY.findSeconds + RUNWAY.downloadSeconds) / RUNWAY.skipSeconds));
    expect(runwayLowWater(100)).toBe(20);
  });
  it('never drops below the old five, and never asks past half of a small preload count', () => {
    expect(runwayLowWater(12)).toBe(6);
    expect(runwayLowWater(8)).toBe(LISTENING_LOW_WATER);
    expect(runwayLowWater(0)).toBe(20);
    expect(runwayLowWater(Number.NaN)).toBe(20);
  });
  it("never asks before the owner's 60% rule would for the queue's size", () => {
    // 20 rows: 55% played (9 left) is refused, 60% (8 left) admitted — the runway sits exactly at 8.
    expect(runwayLowWater(100, 20)).toBe(8);
    expect(runwayLowWater(100, 50)).toBe(20);
    expect(runwayLowWater(100, 49)).toBe(19);
    expect(runwayLowWater(100, 100)).toBe(20);
    expect(runwayLowWater(100, 150)).toBe(20);
    // Small queues keep the old five.
    expect(runwayLowWater(100, 12)).toBe(LISTENING_LOW_WATER);
    expect(runwayLowWater(100, 10)).toBe(LISTENING_LOW_WATER);
  });
  it('is what the listening guard reads as its low water', () => {
    expect(needsListeningDiscovery(true, 'skip', true, 20, runwayLowWater(100))).toBe(true);
    expect(needsListeningDiscovery(true, 'skip', true, 21, runwayLowWater(100))).toBe(false);
    // Without a runway the old five still holds for callers that pass none.
    expect(needsListeningDiscovery(true, 'skip', true, 6)).toBe(false);
  });
});

describe('the preload order follows the listener', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'].map(t);
  it('puts the song playing first, the unheard rows next in play order, the heard rows last', () => {
    const out = preloadOrder(rows, (x) => x.key, { currentKey: 'c', heard: new Set(['a', 'b', 'c']) });
    expect(out.map((x) => x.key)).toEqual(['c', 'd', 'e', 'a', 'b']);
  });
  it('a hundred heard starting songs do not occupy the preload window ahead of fresh top-up rows', () => {
    const seeds = Array.from({ length: 100 }, (_, i) => t(`seed-${i}`));
    const fresh = Array.from({ length: 25 }, (_, i) => t(`fresh-${i}`));
    const heard = new Set(seeds.map((x) => x.key));
    // This is the UI's input: starting songs first, then the queue in play order. Order the WHOLE input once.
    const ordered = preloadOrder([...seeds, ...fresh], (x) => x.key, { currentKey: 'seed-99', heard });
    expect(ordered.slice(0, 26).map((x) => x.key)).toEqual(['seed-99', ...fresh.map((x) => x.key)]);
    expect(ordered.slice(0, 100).filter((x) => x.key.startsWith('fresh-'))).toHaveLength(25);
  });
  it('prioritizes a previously heard first visible song while idle, without disturbing the active song',()=>{
    const heard = new Set(['a','b']);
    const order=(currentKey:string|null)=>preloadOrder(rows,t=>t.key,{heard,currentKey,visibleHead:true}).map(t=>t.key);
    expect(order(null)[0]).toBe('a');
    expect(order('c')[0]).toBe('c');
    expect(order(null).filter(k=>k==='a')).toHaveLength(1);
  });
  it('drops duplicate keys and keeps the order given when nothing is heard', () => {
    const out = preloadOrder([...rows, t('a')], (x) => x.key, { currentKey: null, heard: new Set() });
    expect(out.map((x) => x.key)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
  it('follows the playhead across a manual jump without letting previous holes or history displace Next',()=>{
    const schedule=(currentKey:string|null)=>preloadOrder([...rows,t('b')],x=>x.key,{currentKey,heard:new Set(['a','d']),sequential:true}).map(x=>x.key);
    expect(schedule('c')).toEqual(['c','d','e','a','b']);
    expect(schedule(null)).toEqual(['a','b','c','d','e']);
    expect(schedule('removed')).toEqual(schedule(null));
  });
  it('counts the unheard rows ahead, the song playing excluded', () => {
    expect(unheardCount(rows, (x) => x.key, new Set(['a']), 'b')).toBe(3);
  });
});

describe('the hidden fill judges unheard songs, not rows', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  function scenario(heard: () => ReadonlySet<string>) {
    const queue = {
      backgroundQueue: vi.fn(),
      hasWork: vi.fn(() => false),
      // The real loader: enough distinct candidates means no refill.
      needsMoreCandidates: vi.fn((tracks: readonly Track[], minimum: number) => tracks.length > 0 && tracks.length < minimum),
      mayFill: vi.fn(() => true),
      subscribe: () => () => {},
    };
    const refill = vi.fn(async () => ({}));
    const fill = new BackgroundFill(queue, 4, refill, vi.fn(), heard);
    return { fill, queue, refill };
  }
  it('a queue of four rows with three heard asks for more; before this it read as full', async () => {
    const { fill, queue, refill } = scenario(() => new Set(['a', 'b', 'c']));
    fill.commit(['a', 'b', 'c', 'd'].map(t));
    fill.visibility(true);
    // The hidden loader is given the unheard row first, so the download window is on it.
    expect(queue.backgroundQueue.mock.lastCall?.[0].map((x: Track) => x.key)).toEqual(['d', 'a', 'b', 'c']);
    await vi.advanceTimersByTimeAsync(3000);
    expect(refill).toHaveBeenCalledOnce();
    expect(queue.needsMoreCandidates.mock.lastCall?.[0].map((x: Track) => x.key)).toEqual(['d']);
  });
  it('a queue heard to the end asks too, when the loader may fill at all', async () => {
    const { fill, queue, refill } = scenario(() => new Set(['a', 'b', 'c', 'd']));
    fill.commit(['a', 'b', 'c', 'd'].map(t));
    fill.visibility(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(refill).toHaveBeenCalledOnce();
    queue.mayFill.mockReturnValue(false);
    fill.poke();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(refill).toHaveBeenCalledOnce();
  });
  it('four unheard rows of four is enough, as before', async () => {
    const { fill, refill } = scenario(() => new Set());
    fill.commit(['a', 'b', 'c', 'd'].map(t));
    fill.visibility(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(refill).not.toHaveBeenCalled();
  });
  it('a song heard while hidden (poke) is what makes the next ask', async () => {
    let heard = new Set<string>();
    const { fill, refill } = scenario(() => heard);
    fill.commit(['a', 'b', 'c', 'd'].map(t));
    fill.visibility(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(refill).not.toHaveBeenCalled();
    heard = new Set(['a']);
    fill.poke();
    await vi.advanceTimersByTimeAsync(3000);
    expect(refill).toHaveBeenCalledOnce();
  });
});
