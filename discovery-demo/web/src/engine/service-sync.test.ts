import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceSync } from './service-sync';
import { hubSource, requestSources } from './hub-sources';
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
    vi.stubGlobal('localStorage',{getItem:(k:string)=>storage.get(k),setItem:(k:string,v:string)=>storage.set(k,v)});
    request.mockReset().mockResolvedValue(info);
    service=new ServiceSync(sync,refresh);
  });
  afterEach(()=>{requestSources('');vi.unstubAllGlobals()});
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
