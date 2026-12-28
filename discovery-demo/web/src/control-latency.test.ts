import { expect, it, vi } from 'vitest';
import type { RecItem } from './api';
import { stepQueue, cueWindow } from './util';
import { decodeToMono48k } from './engine/decode';
import { int16RoundTrip } from './engine/audio';

import { arrangeShuffle } from './engine/shuffle-order';

it('normalizes artist credits only once per row while dealing a large queue', () => {
  let reads = 0;
  const rows = Array.from({length:128}, (_, i) => ({track:{key:`a${i}`, get artists(){reads++;return [`Artist ${i%13}`];}}} as unknown as RecItem));
  const {order} = arrangeShuffle(rows,{heard:new Set(),order:[],playingKey:null,reshuffle:true,rand:()=>0.42});
  expect(new Set(order).size).toBe(rows.length);
  expect(reads).toBeLessThanOrEqual(3 * rows.length);
});

it('reads only the first eligible ready song when moving forward, even on a long Discover queue', () => {
  const rows = Array.from({length:1020}, (_, i) => ({track:{key:`t${i}`},playback:{preview:'test'}} as RecItem));
  const ready = vi.fn(() => true);
  const step = stepQueue(rows, 't0', 1, new Set(['t1']), {shuffle:false,repeat:'off',heard:new Set(['t2']),discover:true,ready});
  expect(step?.item.track.key).toBe('t3');
  expect(ready).toHaveBeenCalledTimes(1);
});

it('Back stops at the first available preceding track, without probing the rest of the queue', () => {
  const rows = Array.from({length:1020}, (_, i) => ({track:{key:`t${i}`},playback:{preview:'test'}} as RecItem));
  const ready = vi.fn(() => true);
  const step = stepQueue(rows, 't500', -1, new Set(['t499']), {shuffle:false,repeat:'off',heard:new Set(),discover:true,ready});
  expect(step?.item.track.key).toBe('t498');
  expect(ready).toHaveBeenCalledTimes(1);
});

it('only probes enough songs for the cue window, keeping pinned and held rows ahead of streams', () => {
  const all = Array.from({length:1020}, (_,i) => ({ track:{key:`t${i}`},playback:{preview:'p'} } as RecItem));
  const tier = vi.fn((r: RecItem)=>r.track.key === 't1' ? 1 : 0);
  expect(cueWindow([all[0]!],all.slice(1),tier,4)).toEqual([all[0],all[2],all[3],all[4]]);
  expect(tier).toHaveBeenCalledTimes(4);
  expect(cueWindow([],all.slice(0,3),tier,4)).toEqual([all[0],all[2],all[1]]);
});

it('allows queued input during a long mixdown without changing model samples', async () => {
  const left = Float32Array.from({length:480000}, (_, i) => Math.sin(i)*1.3);
  const right = left.slice().reverse();
  const expected = int16RoundTrip(left.map((x,i)=>x/2+right[i]!/2));
  let input = false;
  vi.stubGlobal('OfflineAudioContext', class {
    async decodeAudioData(){
      setTimeout(()=>{ input=true; },0);
      return { length:left.length, numberOfChannels:2, getChannelData:(i:number)=>i ? right : left };
    }
  });
  try {
    const out = await decodeToMono48k(new Uint8Array(16));
    expect(input).toBe(true);
    expect(out.length).toBe(expected.length);
    expect(out.every((value,i)=>value===expected[i])).toBe(true);
  } finally { vi.unstubAllGlobals(); }
});
