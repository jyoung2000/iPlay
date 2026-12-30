import { expect, it, vi } from 'vitest';
import { handoffHeard, HandoffClient, type HandoffReply } from './handoff';

it('preserves local skips on a partial handoff only in the same Discover session',()=>{
  const played=new Set(['short-skip','a']);
  const point={session:'same',key:'current',heard:['a','from-car']};
  expect([...handoffHeard(point,'same',null,played)]).toEqual(['short-skip','a','from-car','current']);
  expect(handoffHeard(point,'new',null,played).has('short-skip')).toBe(false);
  expect(handoffHeard({...point,list:'album'},'same',null,played).has('short-skip')).toBe(false);
  expect(handoffHeard(point,'same','album',played).has('short-skip')).toBe(false);
});

const order=()=>({session:'library_session',shuffle:true,repeat:'off' as const,order:['a','b'],heard:['x']});
const playing={key:'a',positionMs:42000,durationMs:160000,playing:true};
it('fetches a new remote song immediately even when the previous poll is still in flight',async()=>{
  const receive=vi.fn();
  let finish!:(r:HandoffReply)=>void;
  const send=vi.fn().mockImplementationOnce(()=>new Promise<HandoffReply>(r=>{finish=r}))
    .mockResolvedValueOnce(reply(3,false));
  const client=new HandoffClient('library','client123',order,send,receive);
  const pending=client.poll();
  client.remoteChanged(2);client.remoteChanged(3);
  finish(reply(1,false));
  await pending;
  await Promise.resolve();
  client.remoteChanged(3);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![0]).toMatchObject({action:'poll',since:1});
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({key:'a'}),false);
});
const reply=(rev:number,own:boolean):HandoffReply=>({ok:true,own,accepted:own,revision:rev,serverTime:4400,
  point:{...order(),...playing,updatedAt:1400}});
it('restores the account clock and yields on takeover without reclaiming from the next pause',async()=>{
  const receive=vi.fn();
  const send=vi.fn().mockResolvedValueOnce(reply(1,false)).mockResolvedValueOnce(reply(2,true))
    .mockResolvedValueOnce(reply(3,false));
  const relay=new HandoffClient('member','page123456',order,send,receive);
  await relay.poll();
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({positionMs:45000}),false);
  relay.observe(playing);
  await Promise.resolve();
  expect(send.mock.calls[1]?.[0]).toMatchObject({action:'claim',point:{...order(),...playing}});
  await relay.poll();
  expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({positionMs:45000}),true);
  relay.observe({...playing,playing:false});
  relay.clear();
  expect(send).toHaveBeenCalledTimes(3);
});
it('discards a poll racing a listener play and persists the exact pause after an outstanding claim',async()=>{
  const receive=vi.fn();
  let complete!:(r:HandoffReply)=>void;
  const send=vi.fn(()=>new Promise<HandoffReply>(resolve=>{complete=resolve}));
  const relay=new HandoffClient('member','page123456',order,send,receive);
  const started=relay.poll();
  relay.observe(playing);
  complete(reply(9,false));
  await started;
  expect(receive).not.toHaveBeenCalled();
  relay.observe({...playing,playing:false,positionMs:47654});
  complete(reply(10,true));
  await Promise.resolve();
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({action:'update',point:expect.objectContaining({positionMs:47654,playing:false})}));
  complete(reply(11,true));
  await Promise.resolve();
  relay.clear();
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({action:'clear'}));
});
it('retries a lost Play against its original revision and only yields to a newer listener',async()=>{
  const receive=vi.fn();
  const send=vi.fn().mockResolvedValueOnce({...reply(4,false),point:null})
    .mockRejectedValueOnce(Error('offline')).mockRejectedValueOnce(Error('still offline'))
    .mockResolvedValueOnce(reply(5,true)).mockResolvedValueOnce(reply(6,false));
  const relay=new HandoffClient('member','page123456',order,send,receive);
  await relay.poll();
  receive.mockClear();
  relay.observe(playing);
  await Promise.resolve();
  await relay.poll();
  await relay.poll();
  for(const [req] of send.mock.calls.slice(2,4))
    expect(req).toMatchObject({action:'update',recoverClaim:true,since:4,point:{key:'a',playing:true}});
  expect(receive).not.toHaveBeenCalled();
  await relay.poll();
  expect(send.mock.calls.at(-1)?.[0].recoverClaim).toBeUndefined();
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({key:'a'}),true);
});

it('drops late replies after account changes and never imports local device tracks', async()=>{
  const receive=vi.fn();
  const data=reply(1,false);
  data.point!.key='imported:private';
  const relay=new HandoffClient('member','page123456',order,async()=>data,receive);
  await relay.poll();
  expect(receive).toHaveBeenCalledWith(null,false);
  receive.mockClear();
  const pending=relay.poll();
  relay.dispose();
  await pending;
  expect(receive).not.toHaveBeenCalled();
});
