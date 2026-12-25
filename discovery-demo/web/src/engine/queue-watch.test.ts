// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from 'vitest';
import {watchLinkedQueue} from './queue-watch';

const hint={ok:true,own:false,queueRev:5,queueOrderVersion:1,revision:2};
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks()});
it('notifies the current library of order-only edits and remote clears without a playback loop',async()=>{
  vi.useFakeTimers();
  const events:unknown[]=[];
  const capture=(event:Event)=>{events.push((event as CustomEvent).detail)};
  const send=vi.fn().mockResolvedValueOnce(hint).mockResolvedValueOnce({...hint,queueOrderVersion:2})
    .mockResolvedValueOnce({...hint,queueRev:0,queueOrderVersion:3,queueResetRev:6,own:true,revision:3});
  const wake=vi.fn();
  window.addEventListener('jplay-queue-revision',capture);
  const stop=watchLinkedQueue('member','client-id',send,wake,()=>false);
  try{
    await vi.advanceTimersByTimeAsync(520);
    expect(send.mock.calls[1]?.[0]).toMatchObject({action:'poll',compact:true,watchQueue:{rev:5,order:1,playback:2}});
    expect(events).toEqual([
      {library:'member',revision:5,orderVersion:1,resetRevision:0},
      {library:'member',revision:5,orderVersion:2,resetRevision:0},
      {library:'member',revision:6,orderVersion:3,resetRevision:6},
    ]);
    expect(wake).toHaveBeenCalledExactlyOnceWith(2);
  }finally{stop();window.removeEventListener('jplay-queue-revision',capture)}
});
it('requests a library refresh for a cache-only change exactly once',async()=>{
  vi.useFakeTimers();
  const capture=vi.fn(),wake=vi.fn();
  const send=vi.fn().mockResolvedValue({...hint,revision:0,queueRev:0,queueOrderVersion:0,syncVersion:17});
  window.addEventListener('jplay-queue-revision',capture);
  const stop=watchLinkedQueue('member','client-id',send,wake,()=>false);
  try {
    await vi.advanceTimersByTimeAsync(600);
    expect(capture).toHaveBeenCalledOnce();
    expect(capture.mock.calls[0]![0].detail).toMatchObject({library:'member',refresh:true});
    expect(send.mock.calls[1]![0].watchQueue.sync).toBe(17);
    expect(wake).not.toHaveBeenCalled();
  } finally { stop();window.removeEventListener('jplay-queue-revision',capture); }
});
it('leaves watching to the attached Android service and drops late responses after unlink',async()=>{
  vi.useFakeTimers();
  let native=true;
  const wake=vi.fn(),send=vi.fn().mockResolvedValue(hint);
  const stop=watchLinkedQueue('member','client-id',send,wake,()=>native);
  expect(send).not.toHaveBeenCalled();
  native=false;window.dispatchEvent(new Event('online'));
  expect(send).toHaveBeenCalledOnce();
  stop();
  await vi.advanceTimersByTimeAsync(60000);
  expect(wake).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
});
