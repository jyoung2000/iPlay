/**
 * QUEUE-RUNWAY-001 (owner, 2026-12-17): "a system or math to ensure the user never reaches the end of queue ... so they
 * aren't waiting on anything to download".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../api';
import { BackgroundFill } from './background-fill';
import { preloadOrder } from './runway';
import { preloadDiscover, countUnheard, REFILL_AT, UNHEARD_MINIMUM } from '../../../../docker-container/discovery-reserve.js';

const t = (key: string) => ({ key, title: key }) as Track;

describe('the Discover reserve', () => {
  it('leaves time to find more before reaching fifty', () => {
    expect(UNHEARD_MINIMUM).toBe(50);
    expect(REFILL_AT).toBe(70);
  });
  it('ignores duplicates, earlier copies of a rapid skip, unavailable songs and radio', () => {
    const rows = [
      {key:'alt', title:'Title', artist:'Bjork'}, {key:'played',title:'Title',artists:['Björk']},
      {key:'blocked'}, {key:'radio', radio_station:true}, {key:'a'}, {key:'a'},
      {key:'b', title:'Song',artist:'A'}, {key:'c',title:'Song',artist:'A'}
    ];
    expect(countUnheard(rows, r => r.key === 'played', r => r.key !== 'blocked')).toBe(2);
  });
});

describe('the preload order follows the listener', () => {
  it('keeps the current song and 50 fresh recordings ahead of aliases and prior listens', () => {
    const rows = Array.from({ length: 80 }, (_, i) => ({ ...t(String(i)), artist: 'Test' }));
    rows[2]!.title = rows[1]!.title;
    rows[68]!.title = rows[3]!.title;
    const ordered = preloadDiscover(rows, '0', row => row.key === '68');
    expect(ordered.slice(0,51)).toEqual([rows[0],rows[1],...rows.slice(4,53)]);
    expect(new Set(ordered)).toEqual(new Set(rows));
  });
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
    expect(countUnheard(rows, x => x.key === 'a' || x.key === 'b', () => true)).toBe(3);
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
