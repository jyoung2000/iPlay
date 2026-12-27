// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest';
import type { RecItem } from '../api';
import { beginOrderSync, editOrder, editRepeat, linkedRows, readOrder } from './linked-order';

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

it('carries idle controls in both directions, even before the queue has a first row',()=>{
  editOrder('phone',[],true,true);
  editRepeat('phone','twice');
  const first=beginOrderSync('phone');
  expect(first.delta).toEqual({version:0,keys:[],shuffle:true,repeat:'twice'});
  const shared={...first.delta,version:1};
  first.receive(shared);
  beginOrderSync('web').receive(shared);
  expect(readOrder('web').shuffle).toBe(true);
  editOrder('web',[]);
  editRepeat('web','off');
  const back=beginOrderSync('web');
  expect(back.delta).toEqual({version:1,keys:[],repeat:'off'});
  beginOrderSync('phone').receive({...back.delta,version:2});
  expect(readOrder('phone')).toEqual({version:2,keys:[],repeat:'off'});
  expect(readOrder('other')).toEqual({version:0,keys:[]});
});
