// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest';
import type { RecItem } from '../api';
import { beginOrderSync, editOrder, linkedRows, readOrder } from './linked-order';

const rows=(s:string)=>[...s].map((key,i)=>({track:{key},rank:i+1} as RecItem));
beforeEach(()=>localStorage.clear());

it('receives an idle shuffle across devices and never publishes a follower’s download order',()=>{
  editOrder('linked',['b','a','d','c']);
  const sender=beginOrderSync('linked');
  expect(sender.delta).toEqual({version:0,keys:['b','a','d','c']});
  const reply={version:1,keys:sender.delta.keys!};
  sender.receive(reply);
  expect(beginOrderSync('linked').delta).toEqual({version:1});
  localStorage.clear();
  beginOrderSync('linked').receive(reply);
  expect(readOrder('other').keys).toEqual([]);
  expect(linkedRows(rows('acde'),readOrder('linked').keys).map(r=>[r.track.key,r.rank]))
    .toEqual([['a',1],['d',2],['c',3],['e',4]]);
  expect(beginOrderSync('linked').delta).toEqual({version:1});
  beginOrderSync('linked').receive({version:2,keys:[]});
  expect(readOrder('linked').keys).toEqual([]);
});
it('keeps a reshuffle made during sync and skips malformed replies',()=>{
  editOrder('a',['a','b']);
  const sync=beginOrderSync('a');
  editOrder('a',['b','a']);
  sync.receive({version:1,keys:['a','b']});
  expect(beginOrderSync('a').delta).toEqual({version:1,keys:['b','a']});
  beginOrderSync('a').receive({version:2,keys:['a','a']});
  expect(readOrder('a').keys).toEqual(['b','a']);
});
it('preserves explicit pick placement regardless of the local current track',()=>{
  const base=rows('xabcyz');
  base[0]!.pickedFirst=true;
  base[4]!.queuedAfter='b';base[5]!.queuedAfter='y';
  expect(linkedRows(base,['c','b','a']).map(x=>x.track.key).join('')).toBe('xcbyza');
});
