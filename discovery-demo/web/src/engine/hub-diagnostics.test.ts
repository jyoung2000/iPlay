// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import * as downloads from './downloads';
import { liveLog, logEvent, logFailure, monitorRuntime } from './diagnostics';
import { playbackReportStatus, relayDiagnostics, takeSyncDiagnostics } from './hub-diagnostics';
import { syncHub } from './hub-sync';
import { MemoryBackend, Store } from './store';

vi.mock('./radio-library',()=>({beginRadioSync:async()=>undefined}));

afterEach(()=>{
  localStorage.clear();
  liveLog.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('batches new guest events without archive history, search terms or raw provider errors',async()=>{
  vi.useFakeTimers();
  const shell={docker:true,hubMode:'guest'};
  vi.stubGlobal('AirwaveNative',shell);
  const send=vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch',send);
  logEvent('playback','playing');
  const stop=monitorRuntime();
  try {
    logFailure('/api/search?q=private',new Error('Sensitive provider detail'),503);
    logEvent('queue','ready',18);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3200);
    expect(send).toHaveBeenCalledOnce();
    const [url,request]=send.mock.calls[0]!;
    expect(url).toBe('/hub/diagnostics');
    expect(request.headers['X-jPlay']).toBe('guest');
    expect(JSON.parse(request.body).events.map((line:string)=>line.slice(25))).toEqual(['app started','search failed 503','queue ready 18']);
    expect(takeSyncDiagnostics()).toBeUndefined();
    logEvent('playback','paused');
    shell.hubMode='account-another';
    await vi.advanceTimersByTimeAsync(30000);
    expect(send).toHaveBeenCalledOnce();
  } finally { stop(); }
});

it('binds the playback report to its page and reveals delivery failures without secret data',async()=>{
  vi.useFakeTimers();
  vi.stubGlobal('AirwaveNative',{docker:true,hubMode:'guest'});
  const script=document.createElement('script');
  script.dataset.session='session-value';
  script.dataset.mode='guest';
  document.head.append(script);
  const fetcher=vi.fn().mockResolvedValueOnce({status:403}).mockRejectedValueOnce(Error('private'));
  vi.stubGlobal('fetch',fetcher);
  const stop=monitorRuntime();
  try {
    logEvent('playback','request',2,3);
    expect(playbackReportStatus()).toContain('queued');
    await vi.advanceTimersByTimeAsync(3100);
    expect(fetcher.mock.calls[0]![1].headers['X-jPlay-Page']).toBe('session-value');
    expect(playbackReportStatus()).toBe('Playback report HTTP 403');
    logEvent('playback','timeout',0,0,0,0);
    await vi.advanceTimersByTimeAsync(3100);
    expect(playbackReportStatus()).toBe('Playback report network error');
  } finally { stop();script.remove(); }
});

it.each(['windows','android'])('sends only fresh %s diagnostics for the same linked library during sync',async platform=>{
  vi.stubGlobal('AirwaveNative',{desktopHub:platform==='windows',hubAvailable:()=>platform==='android'});
  let library='one';
  const hub=vi.spyOn(downloads,'hubRequest').mockImplementation(async action=>action==='info'?
    {connected:true,library}:{rev:1,records:{},feedback:[],deleted:[],conflicts:[]});
  const store=await Store.open(new MemoryBackend());
  logEvent('sync','started');
  expect(takeSyncDiagnostics()).toBeUndefined();
  const stop=relayDiagnostics('one');
  try {
    for(let i=0;i<55;i++)logEvent('queue','ready',i);
    const batch=takeSyncDiagnostics();
    expect(batch?.events).toHaveLength(50);
    expect(batch?.events[0]).toMatch(/queue ready 5$/);
    expect(takeSyncDiagnostics()).toBeUndefined();
    await syncHub(store,undefined,false,batch);
    expect(hub).toHaveBeenLastCalledWith('sync',expect.objectContaining({diagnosticsPlatform:platform,diagnostics:batch!.events}));
    localStorage.setItem('jplay.auto-sync.one','off');
    await syncHub(store,undefined,false,batch);
    expect(hub.mock.calls.at(-1)?.[1]).not.toHaveProperty('diagnostics');
    library='two';
    await syncHub(store,undefined,false,batch);
    expect(hub.mock.calls.at(-1)?.[1]).not.toHaveProperty('diagnostics');
    logEvent('downloads','active',12);
    liveLog.clear();
    expect(takeSyncDiagnostics()).toBeUndefined();
    logEvent('playback','failed');
  } finally { stop?.(); }
  expect(takeSyncDiagnostics()).toBeUndefined();
});
