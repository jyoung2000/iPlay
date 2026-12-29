import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedSources, refreshLinkedSources, hubStream, hubSource, receiveSources, requestSources, sourceSnapshot } from './hub-sources';
import { applyPhoneUpdate } from './hub-sync';
import * as downloads from './downloads';
import { queueAudio } from './queue-audio';
import { MemoryBackend, Store } from './store';
import { readySources } from './ready-source';
import { localLibrary } from './local-audio';
import { resolveQueueSourceDetailed } from './queue-audio';
import { api, type Track } from '../api';

const url = 'https://music.youtube.com/watch?v=fixture0001';
const track = { provider: 'deezer', key: 'dz:1', title: 'First' } as Track;
afterEach(() => {
  requestSources('');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Docker cache matches', () => {
  it('checks native capability once across a queue scan but still honors offline, logout and a new bridge', () => {
    const hubAvailable = vi.fn(() => true);
    const phone = { AirwaveNative: {hubAvailable}, navigator: {onLine: true} };
    vi.stubGlobal('window', phone);
    requestSources('active');
    receiveSources('active', {cachedSources: Array.from({length: 500}, (_, i) => [String(i), url])});
    for (let i = 0; i < 500; i++) expect(hubStream(String(i))).toBe(url);
    expect(hubAvailable).toHaveBeenCalledTimes(1);
    phone.navigator.onLine = false;
    expect(hubStream('1')).toBeUndefined();
    phone.navigator.onLine = true;
    phone.AirwaveNative = {hubAvailable: vi.fn(() => false)};
    expect(hubStream('1')).toBeUndefined();
    phone.AirwaveNative = {hubAvailable};
    expect(hubStream('1')).toBe(url);
    requestSources('other');
    expect(hubStream('1')).toBeUndefined();
  });

  it('confirms only current Docker files and rechecks removed mappings without assuming eviction', () => {
    const accept = vi.spyOn(localLibrary, 'acceptServerFiles').mockImplementation(() => {});
    const probe = vi.spyOn(localLibrary, 'checkHeld').mockResolvedValue();
    vi.stubGlobal('window', { AirwaveNative: {docker:true,hubMode:'account'} });
    requestSources('active');
    const reply = {cachedSources:[[track.key,url],['bad',url+'&private=1']] as [string,string][], sourceVersion:'a'};
    receiveSources('old',reply);
    expect(accept).not.toHaveBeenCalled();
    receiveSources('active',reply);
    receiveSources('active',reply);
    expect(accept).toHaveBeenCalledTimes(1);
    expect([...accept.mock.calls[0]![0]]).toEqual([url]);
    receiveSources('active',{cachedSources:[],sourceVersion:'b'});
    expect(probe).toHaveBeenCalledWith([url]);
    requestSources('@guest');
    receiveSources('@guest',reply);
    expect(accept).toHaveBeenCalledTimes(2);
  });

  it('refreshes a linked file list on wake and never offers a missing hint or a late response after logout', () => {
    const shell={docker:true,linked:true,hubMode:'account',changingSession:false};
    vi.stubGlobal('window',{AirwaveNative:shell});
    const accept=vi.spyOn(localLibrary,'acceptServerFiles').mockImplementation(()=>{});
    const here=vi.spyOn(localLibrary,'verified').mockReturnValue(true);
    requestSources('active');
    const reply={cachedSources:[[track.key,url]] as [string,string][],sourceVersion:'v1'};
    receiveSources('active',reply);
    expect(hubSource(track.key)).toBe(url);
    expect(requestSources('active')).toEqual({wantSources:'v1',wantAllSources:true});
    here.mockReturnValue(false);
    expect(hubSource(track.key)).toBeNull();
    refreshLinkedSources();
    expect(requestSources('active')).toEqual({wantSources:true,wantAllSources:true});
    receiveSources('active',reply);
    expect(accept).toHaveBeenCalledTimes(2);
    shell.changingSession=true;
    here.mockReturnValue(true);
    receiveSources('active',{...reply,sourceVersion:'v2'});
    expect(accept).toHaveBeenCalledTimes(2);
    expect(hubSource(track.key)).toBeNull();
  });

  it('rehydrates a fresh Android foreground page from the service without confusing cache hints with local bytes', async()=>{
    const local=vi.spyOn(localLibrary,'status').mockReturnValue('missing');
    const info=vi.spyOn(downloads,'hubRequest').mockResolvedValue({library:'active',connected:true,preload:true});
    const direct = {...track,provider:'ytmusic',platform_id:'fixture0002'} as Track;
    requestSources('active');
    receiveSources('active',{cachedSources:[[track.key,url]],sourceVersion:'one'});
    const sources=sourceSnapshot('active');
    requestSources('');
    await applyPhoneUpdate({library:'active',sources});
    expect(queueAudio.sourceHint(direct)).toBe(url);
    expect(queueAudio.isReady(direct)).toBe(false);
    expect((await resolveQueueSourceDetailed(direct)).url).toBe(url);
    local.mockImplementation(link=>link.endsWith('2') ? 'ready':'missing');
    expect(queueAudio.readyUrl(direct)).toMatch(/fixture0002$/);
    info.mockResolvedValue({library:'another',connected:true,preload:true});
    await applyPhoneUpdate({library:'active',sources});
    expect(hubSource(track.key)).toBeNull();
  });
  it('accepts a full linked queue, bounds extra rows, and respects an explicit clear', () => {
    requestSources('large');
    const pairs = Array.from({length:10001}, (_, i):[string,string] => ['track'+i,url]);
    receiveSources('large',{sourceVersion:'latest',cachedSources:pairs});
    expect(hubSource('track9999')).toBe(url);
    expect(hubSource('track10000')).toBeNull();
    receiveSources('large',{sourceVersion:'latest'});
    expect(hubSource('track9999')).toBe(url);
    receiveSources('large',{sourceVersion:'latest',cachedSources:[]});
    expect(hubSource('track9999')).toBeNull();
  });
  it('publishes ready public matches for queue and playlist items only', async () => {
    const store = await Store.open(new MemoryBackend());
    await store.put('last_result', { items: [{ track }, { track: {key:'private'} }, { track: {key:'waiting'} }] });
    await store.put('list_tracks', { saved: {key:'saved'} });
    const saved = 'https://soundcloud.com/example/example-track';
    const sources = new Map([[track.key,url], ['saved',saved], ['private',url+'&token=private'],
      ['waiting',url.slice(0,-1)+'2']]);
    vi.spyOn(readySources, 'get').mockImplementation(key=>sources.get(key)??null);
    vi.spyOn(localLibrary, 'status').mockImplementation(link=>link.endsWith('2')?'running':'ready');
    expect(cachedSources(store)).toEqual([[track.key,url],['saved',saved]]);
  });

  it('shares a confirmed starting song absent from the discovery result',async()=>{
    const store=await Store.open(new MemoryBackend());
    await store.setSeeds([{...track}]);
    await store.put('last_result',{items:[]});
    vi.spyOn(readySources,'get').mockReturnValue(url);
    vi.spyOn(localLibrary,'status').mockReturnValue('ready');
    expect(cachedSources(store)).toEqual([[track.key,url]]);
  });

  it('opens a known match without a provider lookup and still honors a failed source', async () => {
    const lookup = vi.spyOn(api, 'fullSong').mockResolvedValue({id:'fixture0002'} as never);
    const mark = vi.spyOn(localLibrary,'markReady');
    expect(requestSources('one')).toEqual({wantSources:true,wantAllSources:true});
    receiveSources('one',{cachedSources:[[track.key,url]],sourceVersion:'v1'});
    expect(requestSources('one')).toEqual({wantSources:'v1',wantAllSources:true});
    expect(await resolveQueueSourceDetailed(track)).toEqual({url});
    expect(lookup).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
    await resolveQueueSourceDetailed(track,true,[url]);
    expect(lookup).toHaveBeenCalledOnce();
  });

  it('drops matches on disable or relink and ignores stale or private addresses', () => {
    requestSources('one');
    receiveSources('one',{cachedSources:[[track.key,url],['other',url+'&private=1']]});
    expect(hubSource('other')).toBeNull();
    requestSources('two');
    receiveSources('one',{cachedSources:[[track.key,url]]});
    expect(hubSource(track.key)).toBeNull();
    receiveSources('two',{cachedSources:[[track.key,url]]});
    expect(requestSources('')).toEqual({});
    expect(hubSource(track.key)).toBeNull();
  });
});
