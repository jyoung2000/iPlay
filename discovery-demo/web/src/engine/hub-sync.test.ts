import { describe, expect, it, vi } from 'vitest';
import { MemoryBackend, Store } from './store';
import { exchange } from './hub-sync';
import { BUILT_IN_ALGORITHM, BUILT_IN_ID, createFrom } from './algorithms';
import { LocalApi } from './local-api';
import { parseEq } from './eq';
import type { HttpPort } from './net';
import { liveLog, logFailure } from './diagnostics';

const mk=()=>Store.open(new MemoryBackend());
const reply={rev:1,records:{},feedback:[],deleted:[],conflicts:[]};

describe('jPlay music server',()=>{
  it('skips cloning and encoding unchanged library records while sending every actual edit',async()=>{
    const store=await mk();
    const tracks=Array.from({length:350},(_,i)=>({key:'k'+i,title:'Song '+i,notes:'x'.repeat(2800)}));
    await store.put('last_result',{items:tracks.map(track=>({track}))});
    await store.put('list_tracks',Object.fromEntries(tracks.map(track=>[track.key,track])));
    await store.put('playlists',[{id:'saved',name:'Saved',created:1,entries:tracks.map(t=>({key:t.key,added:1}))}]);
    await store.setSeeds([{key:'k0',emphasis:1}]);
    let rev=0;
    const sync=async()=>{
      let keys:string[]=[];
      await exchange(store,'library',async delta=>{
        keys=Object.keys(delta.changes).sort();
        if(keys.length)rev++;
        return {...reply,rev};
      });
      return keys;
    };
    const encode=vi.spyOn(TextEncoder.prototype,'encode'), get=vi.spyOn(store,'get');
    const large=()=>encode.mock.calls.filter(([text])=>(text?.length??0)>5000).length;
    try{
      expect(await sync()).toEqual(['list_tracks','playlist:saved','queue']);
      expect(large()).toBe(3);
      encode.mockClear();
      expect(await sync()).toEqual([]);
      await store.put('settings',{adventurous:0.8});
      expect(await sync()).toEqual(['preferences']);
      expect(large()).toBe(0);
      expect(get.mock.calls.map(([key])=>key)).not.toContain('last_result');
      expect(get.mock.calls.map(([key])=>key)).not.toContain('list_tracks');
      await store.setSeeds([{key:'k0',emphasis:2}]);
      expect(await sync()).toEqual(['queue']);
      await store.put('queue_playlist',{id:'saved'});
      expect(await sync()).toEqual(['queue']);
      await store.update<{items:{track:{title:string}}[]}>('last_result',value=>{
        value!.items[0]!.track.title='Edited';
        return value;
      });
      expect(await sync()).toEqual(['queue']);
      store.drop('list_tracks');
      expect(await sync()).toEqual(['list_tracks']);
      expect(large()).toBe(3);
    }finally{encode.mockRestore();get.mockRestore()}
  });

  it('isolates borrowed records from the sender and notices a concurrent queue edit',async()=>{
    const store=await mk();
    await store.put('last_result',{items:[{key:'first'}]});
    const status=await exchange(store,'library',async delta=>{
      const sent=delta.changes.queue as {result:{items:{key:string}[]}};
      sent.result.items[0]!.key='sender';
      expect(store.get('last_result')).toEqual({items:[{key:'first'}]});
      await store.put('last_result',{items:[{key:'local'}]});
      return {...reply,records:{queue:sent}};
    });
    expect(status.conflicts).toEqual(['queue']);
    await exchange(store,'library',async delta=>{
      expect(delta.changes.queue).toMatchObject({result:{items:[{key:'local'}]}});
      return reply;
    });
  });

  it('restores a 212-song library with 2,197 actions in bounded transactions, including HTTP LAN browsers', async () => {
    const backend = new MemoryBackend();
    const quota = vi.fn(async () => 100_000_000);
    const client = await Store.open(backend,{freeBytes:quota,freeFloor:50_000_000});
    const batch = vi.spyOn(backend,'putMany');
    const queue = {seeds:[],playlist:null,result:{items:Array.from({length:212},(_,i)=>({
      track:{key:'item'+i,title:'fixture',description:'x'.repeat(2700)},
    }))}};
    const feedback = Array.from({length:2197},(_,i)=>({event_id:'e'+i,key:'item'+(i%212),kind:'complete',
      artist:'fixture',track:{title:'t'.repeat(1550)},listened:150,ts:100+i}));
    const records = {queue,preferences:{mix:32,queue_auto_clear:false}};
    vi.stubGlobal('crypto',{});
    try {
      const result = await exchange(client,'one',async()=>({...reply,records,feedback,rev:2200}));
      expect(result).toMatchObject({changed:true,rev:2200,conflicts:[]});
      expect(client.feedback()).toHaveLength(2197);
      expect(batch.mock.calls.filter(([name])=>name==='feedback')).toHaveLength(9);
      expect(quota.mock.calls.length).toBeLessThan(20);
    } finally { vi.unstubAllGlobals(); }
    const reopened = await Store.open(backend);
    await exchange(reopened,'one',async delta=>{
      expect(delta).toMatchObject({since:2200,events:[],changes:{},removed:[]});
      return {...reply,rev:2200};
    });
  });

  it('logs sync failure categories without raw errors, addresses or account data',()=>{
    liveLog.clear();
    logFailure('/api/hub/sync',new Error('HTTP 413 https://private.invalid?code=secret'),500);
    logFailure('/api/hub/sync',new Error('Invalid or expired pairing. personal'),500);
    logFailure('/api/hub/sync',new Error('Timed out private'),500);
    expect(liveLog.snapshot().map(row=>row.split(' sync ')[1])).toEqual(['too-large 413','link-expired 500','timeout 500']);
    liveLog.clear();
  });
  it('syncs settings and transfer preferences in both directions while volume, mute and secrets stay local', async () => {
    const phone = await mk(), browser = await mk();
    const shared = { algorithms:[createFrom(BUILT_IN_ALGORITHM,'Drive','drive')], active_algorithm:'drive',
      queue_auto_clear:false, audio:false, local_mix:true, mix:37, play_through:100,
      daily_mb:88, request_mb:7, preload_count:8, cache_gb:2, dl_parallel:2, sample_mode:false,
      preload_target:'count', windows_preload:true, eq:parseEq({on:true,gains:[6,-2],limiter:false}) };
    const privateFields = { auto_sync:true, token:'secret', syncCode:'secret', email:'secret', volume:0.1, muted:true };
    await phone.put('settings',{...shared,...privateFields,eq:{...shared.eq,token:'secret'}});
    await browser.put('settings',{volume:0.8,muted:false});
    await exchange(phone,'server',async delta=>{
      expect(delta.changes).toEqual({preferences:shared});
      expect(JSON.stringify(delta)).not.toContain('secret');
      await exchange(browser,'server',async()=>({...reply,records:{preferences:{...shared,...privateFields}}}));
      return {...reply,records:delta.changes};
    });
    expect(browser.get('settings')).toEqual({...shared,volume:0.8,muted:false});
    const edited = {...shared,active_algorithm:BUILT_IN_ID,queue_auto_clear:true,mix:0,dj_intensity:37,local_mix:false,audio:true,daily_mb:40};
    await browser.put('settings',{...edited,volume:0.5});
    await exchange(browser,'server',async delta=>{
      expect(delta.changes.preferences).toEqual(edited);
      await exchange(phone,'server',async()=>({...reply,rev:2,records:delta.changes}));
      return {...reply,rev:2,records:delta.changes};
    });
    expect(phone.get('settings')).toMatchObject({...edited,...privateFields});
  });

  it('does not publish untouched factory settings when a new browser adjusts a device limit', async () => {
    const store = await mk();
    const port = { request: async () => { throw Error('No network in sync tests'); } } as HttpPort;
    const api = new LocalApi({store, port, encoder:null});
    expect((await api.handle('PUT','/api/settings',{daily_mb:20})).status).toBe(200);
    expect(api.settings().queue_auto_clear).toBe(false);
    await exchange(store,'server',async delta=>{
      expect(delta.changes).toEqual({preferences:{daily_mb:20}});
      return {...reply,records:{preferences:{daily_mb:20,queue_auto_clear:false,mix:12}}};
    });
    expect(api.settings()).toMatchObject({daily_mb:20,queue_auto_clear:false,mix:12});
    await api.handle('PUT','/api/settings',{mix:0});
    await exchange(store,'server',async delta=>{
      expect(delta.changes).toEqual({preferences:{daily_mb:20,queue_auto_clear:false,mix:0}});
      return {...reply,rev:2,records:delta.changes};
    });
  });

  it('rebases independent offline edits on the hub revision and sends no redundant edits afterward',async()=>{
    const store=await mk();
    const initial={adventurous:0.3,mix:40,queue_auto_clear:true};
    await store.put('settings',initial);
    await exchange(store,'server',async delta=>({...reply,records:delta.changes}));
    await store.put('settings',{...initial,mix:80});
    let requests=0;
    const merged={...initial,mix:80,queue_auto_clear:false};
    const result=await exchange(store,'server',async delta=>{
      requests++;
      if (requests===1) return {...reply,rev:2,records:{preferences:{...initial,queue_auto_clear:false}},conflicts:['preferences']};
      expect(delta).toMatchObject({since:2,changes:{preferences:merged},events:[],removed:[]});
      return {...reply,rev:3,records:delta.changes};
    });
    expect(requests).toBe(2);
    expect(result).toEqual({changed:true,rev:3,conflicts:[]});
    expect(store.get('settings')).toEqual(merged);
    await exchange(store,'server',async delta=>{
      expect(delta.changes).toEqual({});
      return {...reply,rev:3};
    });
  });

  it('resolves an edit to the same control without losing other settings from either side',async()=>{
    const store=await mk();
    await store.put('settings',{mix:30,queue_auto_clear:true,audio:true});
    await exchange(store,'server',async delta=>({...reply,records:delta.changes}));
    await store.put('settings',{mix:50,queue_auto_clear:true,audio:false});
    const conflict=async()=>({...reply,rev:2,conflicts:['preferences'],records:{preferences:{mix:70,queue_auto_clear:false,audio:true}}});
    expect((await exchange(store,'server',conflict)).conflicts).toEqual(['preferences']);
    await exchange(store,'server',async delta=>delta.since===1 ? conflict() : {...reply,rev:3,records:delta.changes},'server');
    expect(store.get('settings')).toEqual({mix:70,queue_auto_clear:false,audio:false});
  });

  it('preserves old-client omissions and edits made while the hub request was in flight',async()=>{
    const store=await mk();
    const initial={mix:45,queue_auto_clear:false,adventurous:0.5,prefer_explicit:true};
    await store.put('settings',initial);
    await exchange(store,'server',async delta=>({...reply,records:delta.changes}));
    const status=await exchange(store,'server',async()=>{
      await store.put('settings',{...initial,mix:8});
      return {...reply,rev:2,records:{preferences:{adventurous:0.8,prefer_explicit:true}}};
    });
    expect(status.conflicts).toEqual([]);
    const expected={...initial,mix:8,adventurous:0.8};
    expect(store.get('settings')).toEqual(expected);
    await exchange(store,'server',async delta=>{
      expect(delta.changes).toEqual({preferences:expected});
      return {...reply,rev:3,records:delta.changes};
    });
  });

  it('moves ordered music, playlists, feedback and preferences between clients without local secrets',async()=>{
    const phone=await mk(),web=await mk();
    await phone.put('settings',{adventurous:0.7,popularity:0.21,newness:1,mood_plan:'v1',genre_run_limit:5,mood_lead:false,queue_size:12,rank_v2:false,include_unofficial:true,discover_while_listening:false,cache_gb:2,windows_preload:true,apiKey:'private'});
    await phone.put('credentials','private');
    await phone.put('mood_manual',{leading:['pop']});
    await phone.put('favourite_artists',[{name:'artist'}]);
    await phone.put('playlists',[{id:'abc',name:'First',created:100,entries:[{key:'a',added:100}]}]);
    await phone.put('last_result',{items:[{track:{key:'b'}},{track:{key:'a'}}]});
    await phone.addFeedback('feedback1','a','like','artist',{key:'a'},null,1);
    await exchange(phone,'server',async delta=>{
      expect(JSON.stringify(delta)).not.toContain('private');
      expect(delta.changes['playlist:abc']).toBeTruthy();
      await exchange(web,'server',async()=>({...reply,records:delta.changes,feedback:delta.events}));
      return {...reply,records:delta.changes,feedback:delta.events};
    });
    expect(web.get('last_result')).toEqual(phone.get('last_result'));
    expect(web.get('playlists')).toEqual(phone.get('playlists'));
    expect(web.get('settings')).toEqual({adventurous:0.7,popularity:0.21,newness:1,mood_plan:'v1',genre_run_limit:5,mood_lead:false,queue_size:12,rank_v2:false,include_unofficial:true,discover_while_listening:false,cache_gb:2,windows_preload:true});
    expect(web.get('mood_manual')).toEqual(phone.get('mood_manual'));
    expect(web.get('favourite_artists')).toEqual(phone.get('favourite_artists'));
    expect(web.feedback()).toHaveLength(1);
    expect(web.export().user_data).not.toHaveProperty('hub_cursor_v1');
    await web.put('playlists',[]);
    web.dropSyncedEvents(new Set(['feedback1']));
    await exchange(web,'server',async delta=>{
      expect(delta.changes).toEqual({'playlist:abc':null});
      expect(delta.removed).toEqual(['feedback1']);
      await exchange(phone,'server',async d=>{
        expect(d.changes).toEqual({});
        expect(d.events).toEqual([]);
        return {...reply,rev:2,records:delta.changes,deleted:delta.removed};
      });
      return {...reply,rev:2};
    });
    expect(phone.feedback()).toEqual([]);
    expect(phone.get('playlists')).toEqual([]);
  });
  it('keeps edits made during a sync and asks before resolving a queue conflict',async()=>{
    const store=await mk();
    const newer={items:[{track:{key:'my edit'}}]};
    const incoming={items:[{track:{key:'other'}}]};
    const records={queue:{seeds:[],result:incoming,playlist:null}};
    const status=await exchange(store,'server',async()=>{
      await store.put('last_result',newer);
      return {...reply,records};
    });
    expect(status.conflicts).toEqual(['queue']);
    expect(store.get('last_result')).toEqual(newer);
    const conflict=async()=>({...reply,records,conflicts:['queue']});
    expect((await exchange(store,'server',conflict)).changed).toBe(false);
    await exchange(store,'server',conflict,'server');
    expect(store.get('last_result')).toEqual(incoming);
  });
});
