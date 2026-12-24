// @vitest-environment happy-dom
import { expect,it,vi } from 'vitest';
import type { Track } from '../api';
import { SavedCopy } from './saved-copy';
import { liveLog,report } from './diagnostics';

const tracks=Array.from({length:10},(_,n)=>({key:'private-'+n,title:'Private song',provider:'deezer'} as Track));
const url='https://music.youtube.com/watch?v=fixture0001';
const source=()=>({
  tracks:async()=>tracks, matches:async()=>({sources:[] as [string,string][]}),
  source:()=>url,
  send:vi.fn(async(pairs:[string,string][])=>({saved:pairs.map(([key])=>key),missing:[] as string[],full:false})),
});

it('uses the same library’s Docker matches first and reports unsupported and missing songs honestly',async()=>{
  liveLog.clear();
  const copy=new SavedCopy(),api=source();
  api.matches=async()=>({sources:[['private-0',url]]});
  api.send.mockResolvedValueOnce({saved:['private-0'],missing:['private-1'],full:false});
  await copy.start('test',{...api,source:t=>t.key==='private-1'?url:'file:///private'});
  expect(api.send.mock.calls[0]![0]).toEqual([['private-0',url],['private-1',url]]);
  expect(copy.snapshot()).toMatchObject({saved:1,missing:9,total:10,running:false});
  expect(report().events.at(-1)).toContain('saved-copy done 1 10 9');
  expect(JSON.stringify(report())).not.toMatch(/private|fixture0001/i);
});

it('preserves acknowledged progress on failure and retries in bounded batches',async()=>{
  const copy=new SavedCopy(),api=source();
  api.send.mockImplementationOnce(async pairs=>({saved:pairs.map(([key])=>key),missing:[],full:false}))
    .mockRejectedValueOnce(Error('HTTP 503'));
  await copy.start('linked',api);
  expect(api.send.mock.calls.map(([pairs])=>pairs.length)).toEqual([8,2]);
  expect(copy.snapshot()).toMatchObject({running:false,saved:8,error:expect.stringContaining('Retry')});
  await copy.start('linked',api);
  expect(copy.snapshot()).toMatchObject({running:false,saved:10,missing:0,error:undefined});
});

it('does not continue sending, or report completion in another library after re-pairing',async()=>{
  const copy=new SavedCopy(),api=source();
  api.send.mockImplementationOnce(async()=>{copy.linkChanged('other');return {saved:[],missing:[],full:false}});
  await copy.start('first',api);
  expect(api.send).toHaveBeenCalledOnce();
  expect(copy.snapshot()).toBeNull();
});

it('stops immediately for a full library, keeping the counts of successfully stored files',async()=>{
  const copy=new SavedCopy(),api=source();
  api.send.mockResolvedValueOnce({saved:['private-0'],missing:[],full:true});
  await copy.start('linked',api);
  expect(copy.snapshot()).toMatchObject({running:false,saved:1,error:expect.stringContaining('storage is full')});
  expect(api.send).toHaveBeenCalledOnce();
});
