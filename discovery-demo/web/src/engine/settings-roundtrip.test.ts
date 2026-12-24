import { describe, expect, it } from 'vitest';
import { LocalApi } from './local-api';
import { MemoryBackend, Store } from './store';

async function setup(backend = new MemoryBackend()) {
  const store = await Store.open(backend);
  const api = new LocalApi({ store, encoder: null, port: { request: async () => { throw Error('unexpected network'); } } });
  return { api, store, backend };
}

describe('installed settings round-trip', () => {
  it('keeps concurrent changes to independent settings and the latest slider value after reopening', async () => {
    const { api, store, backend } = await setup();
    // AGE-SLIDER-001: a legacy checkbox body is accepted and lands as the slider position it means.
    const patches = [{ adventurous: 0.22, fresh: true }, { queue_size: 12, cache_gb: 2.5, dl_parallel: 2 },
      { windows_preload: true, preload_target: 'count', preload_count: 17, discover_while_listening: false, queue_auto_clear: false },
      { mood_queue: false, mood_lead: false, mood_plan: 'v1', genre_run_limit: 3 },
      { similar_percent: 87, audio: false, rank_v2: false, sample_mode: true },
      { daily_mb: 140, request_mb: 24, mix: 25, local_mix: false, popularity: 0, prefer_explicit: true, include_unofficial: true, play_through: 100, adventurous: 0.68 }];
    const answers = await Promise.all(patches.map(p => api.handle('PUT', '/api/settings', p)));
    expect(answers.map(a => a.status)).toEqual(patches.map(() => 200));
    await store.flush();
    const fresh = await setup(backend);
    const want = Object.assign({}, ...patches) as Record<string, unknown>;
    delete want['fresh']; // AGE-SLIDER-001: the checkbox key is gone; its meaning rides the slider
    want['newness'] = 1.0;
    expect((await fresh.api.handle('GET', '/api/settings')).body).toMatchObject(want);
  });

  it('rejects invalid numeric settings without poisoning the slider or allowances', async () => {
    const { api } = await setup();
    const before = (await api.handle('GET', '/api/settings')).body;
    for (const key of ['adventurous', 'daily_mb', 'request_mb']) {
      const response = await api.handle('PUT', '/api/settings', { [key]: 'not a number' });
      expect(response.status).toBe(400);
    }
    expect((await api.handle('GET', '/api/settings')).body).toEqual(before);
  });
});


it('exports the installed database rather than linking to a missing server endpoint', async () => {
 const { api } = await setup();
 await api.handle('PUT', '/api/settings', { adventurous: 0.37, queue_size: 11 });
 const res = await api.handle('GET', '/api/export');
 expect(res.status).toBe(200);
 expect(res.body).toMatchObject({ format: 'airwave-discovery-export/1', settings: { adventurous: 0.37, queue_size: 11 }, seeds: [], feedback: [] });
});


it('keeps concurrent artist additions and waits for them before exporting', async () => {
 const { api } = await setup();
 const both = await Promise.all(['Sade', 'Prince'].map(name => api.handle('POST', '/api/fav-artists', {op:'add',artist:{name}})));
 expect(both.map(x=>x.status)).toEqual([200,200]);
 expect(((await api.handle('GET', '/api/fav-artists')).body as any).artists.map((x:any)=>x.name).sort()).toEqual(['Prince','Sade']);
 const exported=(await api.handle('GET', '/api/export')).body as any;
 expect(JSON.stringify(exported.user_data.favourite_artists)).toContain('Sade');
 expect(JSON.stringify(exported.user_data.favourite_artists)).toContain('Prince');
 await api.handle('POST','/api/reset',{clear_cache:true});
 expect(((await api.handle('GET','/api/fav-artists')).body as any).artists).toEqual([]);
});

it('does not claim a missing audio model was installed', async () => {
 const { api }=await setup();
 const r=await api.handle('POST','/api/model/install',{});
 expect(r.status).toBe(503);
 expect(JSON.stringify(r.body)).toContain('complete jPlay build');
});

it('retries the bundled model loader and updates the live pipeline', async () => {
 const store=await Store.open(new MemoryBackend());
 const model={analyse:async()=>({tooShort:false,bpm:null,vector:null,inferMs:0})};
 let calls=0;
 const api=new LocalApi({store,encoder:null,loadEncoder:async()=>{calls++;return model;},port:{request:async()=>{throw Error('no network');}}});
 const results=await Promise.all([api.handle('POST','/api/model/install',{}),api.handle('POST','/api/model/install',{})]);
 expect(calls).toBe(1);
 expect(results.map(x=>x.status)).toEqual([200,200]);
 expect(api.pipeline.installed()).toBe(true);
 expect(results[0]!.body).toMatchObject({installed:true,downloaded:0});
});
