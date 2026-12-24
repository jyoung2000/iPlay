import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { exchange } from './hub-sync';
import { MemoryBackend, Store } from './store';
import { LocalApi } from './local-api';
import type { HttpPort } from './net';

const {State}=createRequire(import.meta.url)('../../../../docker-container/state.cjs');
const result=(key:string)=>({items:[{track:{key,title:key}}]});
const port={request:async()=>{throw Error('No network in queue sync tests')}} as HttpPort;
const api=(store:Store)=>new LocalApi({store,port,encoder:null});

for(const direction of ['Android to Docker','Docker to Android']){
  it('propagates '+direction+' across a restart and ignores stale changes made before the clear',async({onTestFinished})=>{
    const dir=mkdtempSync(join(tmpdir(),'jplay-clear-'));
    const server=new State(dir);
    onTestFinished(()=>{server.db.close();rmSync(dir,{recursive:true,force:true})});
    const backend=new MemoryBackend();
    const sender=await Store.open(backend),peer=await Store.open(new MemoryBackend());
    const sync=(store:Store)=>exchange(store,server.library,async d=>server.sync(d));
    await sender.put('last_result',result('before'));
    await sender.put('mood_manual',{names:['Rock']});
    await sender.setSeeds([{key:'seed'}]);
    await sync(sender);await sync(peer);
    if(direction==='Android to Docker'){
      await peer.put('last_result',result('unseen'));
      await sync(peer);
    }
    const cleared=await api(sender).handle('POST','/api/queue/clear',{hold:true});
    expect(cleared.status).toBe(200);
    expect(sender.export().user_data).not.toHaveProperty('hub_queue_clear');
    const reopened=await Store.open(backend);
    expect((await sync(reopened)).conflicts).toEqual([]);
    await peer.put('queue_saved',{previous:true});
    if(direction==='Docker to Android')await peer.put('last_result',result('stale-add'));
    expect(await sync(peer)).toMatchObject({changed:true,queueCleared:true,conflicts:[]});
    expect(peer.get('queue_saved')).toBeUndefined();
    for (const store of [peer,reopened]) {
      expect(store.get('last_result')).toBeUndefined();
      expect(store.seeds()).toEqual([]);
      expect(store.get('mood_manual')).toEqual({names:['Rock']});
      expect((await api(store).handle('POST','/api/recommend',{trigger:'open'})).body).toMatchObject({skip:'stopped'});
    }
    await peer.put('last_result',result('after'));
    await sync(peer);await sync(reopened);
    expect(reopened.get('last_result')).toEqual(result('after'));
  });
}

it('delivers an offline clear with its replacement and preserves a new song added during the acknowledgement',async()=>{
  const store=await Store.open(new MemoryBackend());
  const old={rev:2,records:{},feedback:[],deleted:[],conflicts:[]};
  await exchange(store,'one',async()=>old);
  await api(store).handle('POST','/api/queue/clear',{hold:true});
  await store.put('last_result',result('fresh'));
  await exchange(store,'one',async d=>{
    expect(d.queueCleared).toBe(true);
    expect(d.changes.queue).toMatchObject({result:result('fresh')});
    await store.put('last_result',result('later'));
    return {...old,rev:3,queueCleared:true,queueResetRev:3,records:d.changes};
  });
  await exchange(store,'one',async d=>{
    expect(d.queueCleared).toBe(false);
    expect(d.changes.queue).toMatchObject({result:result('later')});
    return {...old,rev:4};
  });
});

it('records a clear before the first sync and never applies the intent to a different sync code',async()=>{
  const store=await Store.open(new MemoryBackend());
  await api(store).handle('POST','/api/queue/clear',{hold:true,library:'one'});
  const ok={rev:2,records:{},feedback:[],deleted:[],conflicts:[]};
  await exchange(store,'other',async d=>{
    expect(d.queueCleared).toBe(false);
    expect(d.changes).not.toHaveProperty('queue');
    return ok;
  });
  await exchange(store,'one',async d=>{
    expect(d.queueCleared).toBe(true);
    expect(d.changes.queue).toBeNull();
    return {...ok,records:{queue:null},queueCleared:true,queueResetRev:2};
  });
});
