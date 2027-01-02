import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceSync } from './service-sync';
import { readQueueOnLaunch, SyncRetry } from './sync-retry';
import { hubSource, requestSources } from './hub-sources';
import { publishWindow } from './shared-preload';
const { request } = vi.hoisted(()=>({ request: vi.fn() }));
vi.mock('./downloads',()=>({hubRequest: request}));
const info={library:'fixture',connected:true,preload:true,automatic:true};
describe('service playback sync',()=>{
  const changes={changed:true,conflicts:[]};
  const sync=vi.fn(async()=>changes), refresh=vi.fn(async()=>undefined);
  let service:ServiceSync;
  const storage=new Map<string,string>();
  beforeEach(()=>{
    storage.clear();
    vi.clearAllMocks();
    sync.mockReset().mockResolvedValue(changes);
    vi.stubGlobal('localStorage',{getItem:(k:string)=>storage.get(k),setItem:(k:string,v:string)=>storage.set(k,v)});
    request.mockReset().mockResolvedValue(info);
    service=new ServiceSync(sync,refresh);
  });
  afterEach(()=>{requestSources('');vi.unstubAllGlobals();vi.useRealTimers()});
  it('redelivers a moved cursor at equal queue revisions and ignores readiness-only changes',async()=>{
    requestSources(info.library);
    sync.mockResolvedValue({changed:false,conflicts:[],queueRev:5} as never);
    const plan={queueRev:5,current:null,keys:['a','b'],ready:0,target:2,orderVersion:0};
    publishWindow(info.library,plan);
    await service.tick();
    publishWindow(info.library,{...plan,ready:1});
    await service.tick();
    expect(refresh).toHaveBeenCalledOnce();
    publishWindow(info.library,{...plan,current:'b',keys:['c']});
    await service.tick();
    expect(refresh).toHaveBeenCalledTimes(2);
  });
  it('recovers a busy service at launch but treats an empty queue as final',async()=>{
    vi.useFakeTimers();
    const read=vi.fn().mockRejectedValueOnce(Object.assign(new Error('busy'),{status:503})).mockResolvedValueOnce(['a','b']);
    const restored=readQueueOnLaunch(read);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(restored).resolves.toEqual(['a','b']);
    read.mockRejectedValueOnce(Object.assign(new Error('empty'),{status:404}));
    await expect(readQueueOnLaunch(read)).rejects.toThrow('empty');
    expect(read).toHaveBeenCalledTimes(3);
  });
  it('bounds timeout recovery and never resends a rejected request on a 401',async()=>{
    vi.useFakeTimers();
    const retry=new SyncRetry();
    const run=vi.fn(()=>retry.schedule(new Error('timeout'),run));
    retry.schedule(new Error('HTTP 401'),run);
    await vi.runAllTimersAsync();
    expect(run).not.toHaveBeenCalled();
    retry.schedule(new Error('timeout'),run);
    await vi.runAllTimersAsync();
    expect(run).toHaveBeenCalledTimes(3);
  });
  it('does not replay a delayed clear after the foreground took ownership',async()=>{
    sync.mockImplementationOnce(async()=>{
      service.observe({pageLive:true});
      return {...changes,queueCleared:true};
    });
    await service.tick();
    service.observe({pageLive:false});
    await service.tick();
    expect(refresh).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledWith(false,[],info.library);
  });
  it('retries a missed queue delivery even when Docker already acknowledged the revision',async()=>{
    vi.useFakeTimers();
    await service.tick();
    refresh.mockRejectedValueOnce(new Error('The engine did not answer in time.'));
    sync.mockResolvedValueOnce({changed:true,queueCleared:true,queueRev:7,conflicts:[]} as never);
    await service.tick();
    sync.mockResolvedValue({changed:false,queueRev:7,conflicts:[]} as never);
    await vi.advanceTimersByTimeAsync(2500);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(refresh).toHaveBeenLastCalledWith(true,[],info.library);
    await service.tick();
    expect(refresh).toHaveBeenCalledTimes(3);
  });
  it('replaces a stale car queue on a locally acknowledged revision and ignores repeated hints',async()=>{
    sync.mockResolvedValueOnce({changed:false,queueRev:4,conflicts:[]} as never);
    await service.tick();
    sync.mockResolvedValueOnce({changed:false,queueRev:5,conflicts:[]} as never);
    await service.tick();
    expect(refresh).toHaveBeenCalledTimes(2);
    service.observe({pageLive:false,queueRev:5});
    expect(request).toHaveBeenCalledTimes(4);
  });
  it('backs off on a 503 and leaves retries to the foreground after a handoff',async()=>{
    vi.useFakeTimers();
    sync.mockRejectedValueOnce(new Error('Music server returned HTTP 503'));
    await service.tick();
    await vi.advanceTimersByTimeAsync(1999);
    expect(sync).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(sync).toHaveBeenCalledTimes(2);
    sync.mockRejectedValueOnce(new Error('timeout'));
    await service.tick();
    service.observe({pageLive:true});
    await vi.advanceTimersByTimeAsync(30000);
    expect(sync).toHaveBeenCalledTimes(3);
  });
  it('restores only the linked public cache hints before the first queue pass', async()=>{
    const page='https://music.youtube.com/watch?v=fixture0001';
    request.mockResolvedValueOnce(info).mockResolvedValueOnce({cachedSources:[['k',page],['p','file:///x']]});
    await service.bootstrap();
    expect(request).toHaveBeenCalledWith('session-control',expect.objectContaining({automatic:true,bootstrap:true,library:info.library}));
    expect(request).toHaveBeenCalledWith('queue-work',{library:'fixture',automatic:true,preload:true});
    expect(hubSource('k')).toBe(page);
    expect(hubSource('p')).toBeNull();
    expect(sync).not.toHaveBeenCalled();
  });
  it('does not reactivate a cached connection after automatic sync was disabled',async()=>{
    const page='https://music.youtube.com/watch?v=fixture0001';
    request.mockResolvedValueOnce(info).mockResolvedValueOnce({automatic:false,cachedSources:[['k',page]]});
    await service.bootstrap();
    expect(hubSource('k')).toBeNull();
    expect(request).not.toHaveBeenCalledWith('queue-work',expect.anything());
  });
  it('pulls an explicit clear immediately in the background even during unrelated conflicts',async()=>{
    sync.mockResolvedValueOnce({changed:true,queueCleared:true,conflicts:['playlist:test']} as never);
    service.observe({pageLive:false,queueResetRev:13});
    await vi.waitFor(()=>expect(refresh).toHaveBeenCalledWith(true,[],info.library));
    expect(sync).toHaveBeenCalledOnce();
  });
  it('updates the car on a shuffle-only change, even with no new queue rows',async()=>{
    await service.tick();
    sync.mockResolvedValueOnce({changed:false,conflicts:[]});
    storage.set('jplay.queue-order.fixture',JSON.stringify({version:7,keys:['b','a']}));
    service.observe({pageLive:false,queueOrderVersion:7});
    await vi.waitFor(()=>expect(refresh).toHaveBeenLastCalledWith(false,['b','a'],info.library));
  });
  it('reads the shared queue again on taking over from a page that already applied the server revision',async()=>{
    await service.tick();
    service.observe({pageLive:true});
    sync.mockResolvedValueOnce({changed:false,conflicts:['mood_manual'],queueRev:13} as never);
    expect(service.observe({pageLive:false})).toBe(true);
    await service.tick(true);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenLastCalledWith(false,[],info.library);
  });
  it('keeps the car session id and refreshes the native queue without a phone page',async()=>{
    service.observe({pageLive:false,handoff:{session:'cross-device'}});
    await Promise.all([service.tick(),service.tick()]);
    expect(storage.get('jplay.listening-id')).toBe('cross-device');
    expect(sync).toHaveBeenCalledOnce(); expect(refresh).toHaveBeenCalledOnce();
    service.observe({pageLive:true});
    await service.tick();
    expect(sync).toHaveBeenCalledOnce();
  });
  it('honors both native and local opt-outs and does not import a changed link',async()=>{
    storage.set('jplay.auto-sync.fixture','off');
    await service.tick();
    storage.clear();
    request.mockResolvedValueOnce({...info,automatic:false});
    await service.tick();
    expect(sync).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(info).mockResolvedValueOnce({...info,library:'other'});
    await service.tick();
    expect(sync).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
  });
});
