// @vitest-environment happy-dom
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {Job} from './pipeline';
import {LocalApi} from './local-api';
import {serverDiscovery} from './server-discovery';
import {Store,MemoryBackend} from './store';
import {nativeHttpPort} from './native-http';
import {FLOW_KEY} from './queue-data-flow';
import {QUEUE_STARTED_KEY,rememberStarted} from './shuffle-order';
import type {Dict} from './shape';

const {hubRequest}=vi.hoisted(()=>({hubRequest:vi.fn()}));
vi.mock('./downloads',async original=>({...await original<typeof import('./downloads')>(),hubRequest}));
const link={connected:true,library:'phone',automatic:true,preload:true};
const row=(key:string)=>({track:{key,title:key,artists:['Artist'],provider:'deezer',kind:'song'}});
const offer={done:true,version:1,result:{phase:'final',items:[row('new')]}};
const key='jplay.auto-sync.phone';
const accept=()=>()=>false;
let store:Store;
beforeEach(async()=>{
  vi.stubGlobal('AirwaveNative',{hubAvailable:()=>true});
  vi.stubGlobal('fetch',vi.fn(()=>{throw Error('Unexpected browser transport')}));
  store=await Store.open(new MemoryBackend());
});
afterEach(()=>{
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  hubRequest.mockReset();
  localStorage.removeItem(key);
  localStorage.removeItem(QUEUE_STARTED_KEY);
});

it('uses a short local fallback deadline when the native link reader stalls',async()=>{
  vi.useFakeTimers();
  hubRequest.mockImplementation(()=>new Promise(()=>{}));
  const pending=serverDiscovery(store,new Job('test'),{},new Set(),vi.fn(),accept);
  await vi.advanceTimersByTimeAsync(1200);
  expect(await pending).toBe(false);
  expect(hubRequest.mock.calls).toEqual([['info']]);
});

it('uses the native clock to poll progress in the hidden Android playback service',async()=>{
  const delay=vi.fn(()=>true),cancelDelay=vi.fn();
  vi.stubGlobal('AirwaveNative',{hubAvailable:()=>true,delay,cancelDelay});
  vi.stubGlobal('__awDelay',undefined);
  vi.stubGlobal('__awHttp',undefined);
  vi.spyOn(document,'hidden','get').mockReturnValue(true);
  nativeHttpPort();
  hubRequest.mockResolvedValueOnce(link).mockResolvedValueOnce({response:{id:'fixture'}})
    .mockResolvedValueOnce({response:{done:false,version:1,progress:'Searching'}})
    .mockResolvedValueOnce({response:offer}).mockResolvedValue({response:{ok:true}});
  const job=new Job('test'),commit=vi.fn(async()=>true);
  const pending=serverDiscovery(store,job,{},new Set(),commit,accept);
  await vi.waitFor(()=>expect(job.progress).toBe('Searching'));
  expect(delay).toHaveBeenCalledTimes(2);
  expect(cancelDelay).toHaveBeenCalledOnce();
  const [id,ms]=delay.mock.calls[1] as unknown as [number,number];
  expect(ms).toBe(1200);
  window.__awDelay!(id);
  expect(await pending).toBe(true);
  expect(commit).toHaveBeenCalledOnce();
  expect(hubRequest.mock.calls[3]?.[1].request).toMatchObject({action:'status',version:1});
});

it.each([{...link,connected:false},{...link,preload:false},{...link,automatic:false},{...link,library:''}])(
  'never sends discovery data for disabled or missing Android links %j',async info=>{
    hubRequest.mockResolvedValue(info);
    expect(await serverDiscovery(store,new Job('test'),{},new Set(),vi.fn(),accept)).toBe(false);
    expect(hubRequest.mock.calls).toEqual([['info']]);
    expect(fetch).not.toHaveBeenCalled();
  });

it('checks device sync opt-out before collecting or sending user data',async()=>{
  localStorage.setItem(key,'off');
  hubRequest.mockResolvedValue(link);
  const read=vi.spyOn(store,'feedback');
  expect(await serverDiscovery(store,new Job('test'),{},new Set(),vi.fn(),accept)).toBe(false);
  expect(read).not.toHaveBeenCalled();
  expect(hubRequest.mock.calls).toEqual([['info']]);
});

it('scopes the request to catalog metadata and merges server picks into the latest local queue',async()=>{
  const original={track:{...row('original').track,artwork:'private-art',url:'private-url'},extra:'private'};
  const imported={track:{key:'imported:private-file',provider:'imported',title:'private-title'}};
  await store.put('last_result',{items:[original,row('removed'),imported]});
  await store.put('settings',{adventurous:.7,apiKey:'private-key',audio:true});
  await store.put('mood_log',[{kind:'similar',ts:42,track:original.track},{kind:'similar',ts:43,track:imported.track}]);
  await store.put('favourite_artists',{'airwave-default':[{name:'Artist',picture:'https://private.invalid'}],unused:[{name:'private artist'}]});
  await store.put('queue_playlist',{id:'playlist',name:'private-list'});
  await store.setSeeds([original.track,imported.track]);
  await store.addFeedback('event','original','like','Artist',original.track,null,1);
  await store.addFeedback('event2','imported:private-file','like','Artist',null,null,2);
  hubRequest.mockImplementation(async(action,data)=>{
    if(action==='info')return link;
    expect(data.library).toBe('phone');
    if(data.request.action==='start')return {response:{id:'fixture'}};
    if(data.request.action==='status'){
      await store.put('last_result',{items:[{...row('manual'),origin:'search'},original,imported]});
      return {response:{...offer,result:{items:[row('manual'),row('original'),row('removed'),row('new'),row('refused')]}}};
    }
    return {response:{ok:true}};
  });
  const commit=vi.fn(async()=>true),job=new Job('test');
  const result=await serverDiscovery(store,job,{trigger:'queue',current_key:'original',played:['imported:private-file','played'],
    token:'private-token'},new Set(['imported:private-file','skip']),commit,()=>t=>t.key==='refused');
  expect(result).toBe(true);
  const payload=hubRequest.mock.calls[1]![1].request;
  expect(JSON.stringify(payload)).not.toContain('private');
  expect(payload).toMatchObject({action:'start',body:{trigger:'queue',current_key:'original',played:['played']},
    avoid:['skip'],fields:{settings:{adventurous:.7,audio:false}}});
  expect(payload.feedback).toHaveLength(1);
  expect(payload.seeds).toHaveLength(1);
  expect(payload.fields.mood_log).toHaveLength(1);
  expect(payload.fields.favourite_artists).toMatchObject([{name:'Artist',picture:null}]);
  expect(commit).toHaveBeenCalledOnce();
  expect(job.result?.items.map((r:Dict)=>r.track.key)).toEqual(['manual','original','imported:private-file','new']);
  expect(job.result?.items[0].origin).toBe('search');
  expect(job.result?.items[1].track.url).toBe('private-url');
  expect(hubRequest).toHaveBeenLastCalledWith('discovery',{library:'phone',request:{action:'finish',id:'fixture'}});
  expect(fetch).not.toHaveBeenCalled();
});

it('persists the next artist cursor and rejects old starts in a delayed server refill',async()=>{
  const port={metered:async()=>false,request:vi.fn(async()=>{throw Error('Unexpected fallback')})};
  const api=new LocalApi({store,port,encoder:null});
  await store.put(FLOW_KEY,{cursor:4,dry:1,private:'extra'});
  await store.put('last_result',{items:[row('playing')]});
  rememberStarted('before');
  hubRequest.mockImplementation(async(action,data)=>{
    if(action==='info')return link;
    if(data.request.action==='start')return {response:{id:'fixture'}};
    if(data.request.action==='status'){
      rememberStarted('during');
      await store.addFeedback('listen','partial','partial','Artist',row('partial').track,45);
      return {response:{...offer,queue_flow:{cursor:8,dry:0,unused:true},
        result:{items:['playing','before','during','partial','car','new'].map(row)}}};
    }
    return {response:{ok:true}};
  });
  const {body}=await api.handle('POST','/api/recommend',{trigger:'queue',played:['car'],current_key:'playing',dry:true});
  const job=(body as Dict).job;
  expect(job).toBeTruthy();
  await vi.waitFor(async()=>expect(((await api.handle('GET','/api/jobs/'+job)).body as Dict).done).toBe(true));
  const payload=hubRequest.mock.calls[1]![1].request;
  expect(payload.fields.queue_flow).toEqual({cursor:4,dry:1});
  expect(payload.avoid).toEqual(expect.arrayContaining(['car','playing','before']));
  expect(store.get(FLOW_KEY)).toEqual({cursor:8,dry:0});
  expect(store.get<Dict>('last_result')?.items.map((r:Dict)=>r.track.key)).toEqual(['playing','new']);
  expect(port.request).not.toHaveBeenCalled();
});

it('forwards Stop once even when a late status contains playable results',async()=>{
  const job=new Job('test'),commit=vi.fn();
  hubRequest.mockImplementation(async (action,data)=>{
    if(action==='info')return link;
    if(data.request.action==='start')return {response:{id:'fixture'}};
    if(data.request.action==='status')job.token.cancel();
    return {response:offer};
  });
  expect(await serverDiscovery(store,job,{},new Set(),commit,accept)).toBe(true);
  expect(commit).not.toHaveBeenCalled();
  expect(hubRequest.mock.calls.slice(1).map(([,data])=>data.request.action)).toEqual(['start','status','stop']);
});

it('discards in-flight results after the phone opts out and closes the worker',async()=>{
  const commit=vi.fn();
  hubRequest.mockImplementation(async(action,data)=>{
    if(action==='info')return link;
    if(data.request.action==='start')return {response:{id:'fixture'}};
    if(data.request.action==='status')localStorage.setItem(key,'off');
    return {response:offer};
  });
  expect(await serverDiscovery(store,new Job('test'),{},new Set(),commit,accept)).toBe(false);
  expect(commit).not.toHaveBeenCalled();
  expect(hubRequest).toHaveBeenLastCalledWith('discovery',{library:'phone',request:{action:'finish',id:'fixture'}});
});

it.each(['ok','offline','busy'])('routes an actual Android recommendation job and falls back locally on %s',async mode=>{
  const port={metered:async()=>false,request:vi.fn(async()=>({status:200,headers:{},body:new TextEncoder().encode('{"data":[]}')}))};
  const api=new LocalApi({store,port,encoder:null});
  hubRequest.mockImplementation(async (action,data)=>{
    if(action==='info')return link;
    if(mode==='offline')throw Error('Offline');
    if(mode==='busy')return {response:{busy:true}};
    return {response:data.request.action==='start'?{id:'fixture'}:offer};
  });
  const {body}=await api.handle('POST','/api/recommend',{});
  const job=(body as Dict).job;
  expect(job).toBeTruthy();
  await vi.waitFor(async()=>{
    const status=(await api.handle('GET','/api/jobs/'+job)).body as Dict;
    expect(status.done).toBe(true);
  });
  expect(hubRequest).toHaveBeenCalledWith('discovery',expect.objectContaining({library:'phone'}));
  if(mode==='ok'){
    expect(store.get<Dict>('last_result')?.items[0].track.key).toBe('new');
    expect(port.request).not.toHaveBeenCalled();
  }else expect(port.request).toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
