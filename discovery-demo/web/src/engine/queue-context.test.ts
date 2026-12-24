import { expect, it, vi } from 'vitest';
import { cachedStart, withQueueStart, savedTracks, playbackRows, preparationTracks, withGridPreloads, requestedRun, withRequestedNext } from './queue-context';
import { stepQueue } from '../util';
import type { Track, SavedItem, PlaylistSummary } from '../api';
vi.mock('./downloads', () => ({ downloadsAvailable: () => true }));
const a = { key: 'a', title: 'A', artist: 'X', provider: 'deezer', platform_id: '1' } as Track;
const b = { ...a, key: 'b', title: 'B' };
const c = { ...a, key: 'c', title: 'C' };
it('borrows just the earliest held row and keeps the entire queue intact for recovery', () => {
  const original = playbackRows(Array.from({length:260},(_,i)=>({...a,key:String(i)})));
  const head = cachedStart(original,t=>Number(t.key)>=60);
  expect(head).toBe('60');
  const order = withQueueStart(original,head);
  expect(order).toEqual([original[60],...original.slice(0,60),...original.slice(61)]);
  expect(withQueueStart(original, null)).toBe(original);
  expect(withQueueStart(original, 'removed')).toBe(original);
  expect(withQueueStart(original, cachedStart(original,()=>true))).toBe(original);
});
it('keeps manual first picks and never splits an explicit next sequence',()=>{
  const [x,y,z]=playbackRows([a,b,c]);
  const run = [x!, y!, {...z!,queuedAfter:'b'}];
  expect(cachedStart(run,t=>t.key==='c')).toBeNull();
  expect(withQueueStart(run, cachedStart(run,t=>t.key!=='a')).map(r=>r.track.key)).toEqual(['b','c','a']);
  const picked = [{...x!,pickedFirst:true},y!,z!];
  expect(cachedStart(picked,t=>t.key==='c')).toBeNull();
  expect(withQueueStart(picked,'c')).toBe(picked);
});
it('preloads both grids ahead of a long queue without changing playback order',()=>{
  const queue=Array.from({length:150},(_,i)=>({...a,key:'row'+i}));
  const before=queue.slice();
  const plan=withGridPreloads(queue,[a,queue[149]!,c],[b,c]);
  expect(plan.slice(0,14)).toEqual([...before.slice(0,10),a,b,before[149],c]);
  expect(plan).toHaveLength(153);
  const docker=withGridPreloads(queue,[a,queue[149]!,c],[b,c],true);
  expect(docker.filter(t=>t.key.startsWith('row'))).toEqual(before);
  expect(docker).toHaveLength(153);
  expect(queue).toEqual(before);
  expect(withGridPreloads([], [a], [b])).toEqual([a,b]);
  expect(withGridPreloads(queue,[],[])).toBe(queue);
});
it('keeps consecutive picks next across shuffle, an advance and a discovery append', () => {
  const [one, two, three, extra] = playbackRows([a, b, c, { ...c, key: 'd' }]);
  const rows = [one!, { ...two!, queuedAfter: 'a' }, { ...three!, queuedAfter: 'b' }, extra!];
  const run = requestedRun(rows, 'a');
  expect(withRequestedNext([extra!, three!, one!, two!], 'a', run).map(r => r.track.key)).toEqual(['d','a','b','c']);
  expect(requestedRun(rows, 'b').map(r => r.track.key)).toEqual(['c']);
  expect(requestedRun(rows, null)).toEqual([]);
  expect(requestedRun(rows, 'c')).toEqual([]);
  expect(requestedRun(rows, 'a', new Set(['b']))).toEqual([]);
  expect(withRequestedNext([extra!, three!, one!, two!], 'a', run).map(r => r.rank)).toEqual([1,2,3,4]);
});
const saved = [{ track: a }, { track: b }] as SavedItem[];
const lists = [{ id: 'p', items: [{ key: 'c', track: c }, { key: 'a', track: a }] }] as PlaylistSummary[];
it('keeps automatic preload top to bottom even when playing in the middle', () => {
  const list = ['a','b','c','d','e','f'].map(k => ({ ...a, key: k }));
  const got = preparationTracks(list[3]!, [list[4]!], list, []);
  expect(got.map(t => t.key)).toEqual(['a','b','c','d','e','f']);
});

it('uses saved playlist order (including engine-only tracks), never discovery order', () => {
  expect(savedTracks(saved, lists, 'p').map(t => t.key)).toEqual(['c', 'a']);
  expect(savedTracks(saved, lists, 'all').map(t => t.key)).toEqual(['a', 'b']);
});
it('next/previous includes every locally playable song without previews', () => {
  const rows = playbackRows([a,b,c]);
  const options = { shuffle: false, repeat: 'off' as const, heard: new Set<string>() };
  expect(stepQueue(rows, 'a', 1, new Set(), options)?.item.track.key).toBe('b');
  expect(stepQueue(rows, 'c', -1, new Set(), options)?.item.track.key).toBe('b');
});
it('prepares all lists without a four-row cap, preserving the first occurrence of each song', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ...a, key: `n${i}` }));
  const got = preparationTracks(b, [c], [...many, a, b], [a,c]);
  expect(got.map(t=>t.key)).toEqual([...many, a, b, c].map(t=>t.key));
  expect(got).toHaveLength(33);
  expect(new Set(got.map(t=>t.key)).size).toBe(got.length);
});
