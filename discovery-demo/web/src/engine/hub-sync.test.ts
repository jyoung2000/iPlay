import { describe, expect, it } from 'vitest';
import { MemoryBackend, Store } from './store';
import { exchange } from './hub-sync';

const mk=()=>Store.open(new MemoryBackend());
const reply={rev:1,records:{},feedback:[],deleted:[],conflicts:[]};

describe('jPlay music server',()=>{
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
    expect(web.get('settings')).toEqual({adventurous:0.7,popularity:0.21,newness:1,mood_plan:'v1',genre_run_limit:5,mood_lead:false,queue_size:12,rank_v2:false,include_unofficial:true,discover_while_listening:false});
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
