/** UNOFFICIAL-YT-001: the persisted checkbox reaches real jobs and their output, not just a search helper.
 * Only HTTP responses are fixtures; parsing, gathering, filtering, ranking and queue serialization are production code. */
import { describe, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { Job } from './pipeline';
import { MemoryBackend, Store } from './store';
import type { HttpPort } from './net';
import type { Dict } from './shape';
import type { PublicYouTubeSearch } from './public-youtube';

const seed = { key: 'lil uzi vert|just wanna rock|', title: 'Just Wanna Rock', artists: ['Lil Uzi Vert'], artist: 'Lil Uzi Vert', provider: 'ytmusic', platform_id: 'seed0000001', duration: 180, kind: 'song', tags: [] };
const id = 'remix000001';
const video = (videoId: string, title: string) => ({ videoRenderer: {
  videoId, title: { runs: [{ text: title }] }, ownerText: { runs: [{ text: 'blaccmass' }] }, lengthText: { simpleText: '3:00' },
  thumbnail: { thumbnails: [{ url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` }] },
} });
function transport(asks: string[], catalog?: string[]): HttpPort {
  const json = (o: unknown) => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(o)) });
  return {
    async delay() {},
    async request(req) {
      const u = new URL(req.url);
      if (catalog && u.hostname === 'music.youtube.com' && u.pathname === '/youtubei/v1/search') {
        const {query}=JSON.parse(req.body!);
        if(query)catalog.push(query);
      }
      if (u.hostname === 'www.youtube.com' && u.pathname === '/youtubei/v1/search') {
        const body = JSON.parse(req.body!);
        expect(body.context.client.clientName).toBe('WEB');
        asks.push(body.query);
        return json({ contents: [video(id, 'Lil Uzi Vert - Just Wanna Rock (Blaccmass Remix)'), video('wrong000001', 'Unrelated Artist - Other Song (Remix)'), video('orig0000001', 'Lil Uzi Vert - Just Wanna Rock (Official Music Video)')] });
      }
      // No catalogue contains the fan upload: a music.youtube.com search cannot make this test pass.
      return json({ data: [], contents: [] });
    },
  };
}
async function fixture(enabled: boolean, catalog?: string[], publicYouTube?: PublicYouTubeSearch) {
  const store = await Store.open(new MemoryBackend());
  const asks: string[] = [];
  const api = new LocalApi({ store, port: transport(asks,catalog), encoder: null, spotifySearch: () => async () => [], catalogVariantsOnly:!!catalog, publicYouTube });
  await api.handle('PUT', '/api/settings', { include_unofficial: enabled, audio: false, queue_size: 5 });
  await store.setSeeds([seed]);
  return { store, api, asks };
}
async function finish(api: LocalApi, route: string, body: Dict) {
  const start = await api.handle('POST', route, body);
  expect(start.status).toBe(200);
  const job = (start.body as Dict)['job'];
  expect(job).toBeTruthy();
  for (let i = 0; i < 1000; i++) {
    const state = (await api.handle('GET', `/api/jobs/${job}`)).body as Dict;
    if (state['done']) { expect(state['error']).toBeFalsy(); return state; }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('Job did not finish');
}
function uploads(store: Store) {
  return ((store.get<Dict>('last_result')?.['items'] ?? []) as { track: Dict }[]).map((r) => r.track).filter((t) => t['unofficial']);
}

describe('Docker catalog discovery',()=>{
  const mashup = { id: 'mashup00001', channelTitle: seed.artist + ' - Topic', channelId: 'UC'+'A'.repeat(22),
    title:'Synthetic Mashup', duration:171, publishedAt:'2025-06-25T00:00:00Z', thumbnail:'https://invalid.example/image' };
  it('uses the Docker web bridge for guests, sending only the public query once per job',async()=>{
    const requests:unknown[]=[];
    const browser:{AirwaveNative:object; __awDl?:(id:number,data:string)=>void}={
      AirwaveNative:{docker:true,account:false,downloads(id:number,request:string){
        requests.push(JSON.parse(request));
        browser.__awDl!(id,JSON.stringify({items:[mashup]}));
      }},
    };
    vi.stubGlobal('window',browser);
    try{
      const {api}=await fixture(true,[]);
      const job=new Job('test'),query=seed.artist+' mashup';
      const rows=await api.pipeline.searchVariants(job,query,{});
      await api.pipeline.searchVariants(job,query,{});
      expect(rows.map(row=>row.platform_id)).toEqual([mashup.id]);
      expect(requests).toEqual([{op:'hub',action:'youtube-public',payload:{query,limit:8,background:true}}]);
    }finally{vi.unstubAllGlobals()}
  });
  for (const custom of [false,true]) it(`public metadata reaches ${custom?'artist discovery':'the queue'} only for opted-in listeners`,async()=>{
    for (const enabled of [false,true]) {
      const queries:string[]=[];
      const {api,asks,store}=await fixture(enabled,[],async(query,limit)=>{
        queries.push(query);
        if(limit>10||!query.endsWith('mashup'))return [];
        return [mashup,{...mashup,id:'nomatch0001',channelTitle:'Unrelated Artist'},
          {...mashup,id:'badlink0001',channelId:'bad'},{...mashup,id:'bootleg0001',title:'Unauthorized bootleg remix'}];
      });
      await finish(api,custom?'/api/discover/custom':'/api/recommend',
        custom?{criteria:{artists:[{name:seed.artist,own:true}],count:5}}:{});
      expect(asks).toEqual([]);
      expect(queries.length).toBeLessThanOrEqual(4);
      expect(queries.every(q=>/ (remix|mashup)$/.test(q))).toBe(true);
      if (!enabled) { expect(queries).toEqual([]);expect(uploads(store)).toEqual([]);continue }
      expect(queries).toContain(seed.artist+' mashup');
      const found=uploads(store);
      expect(found.map(t=>t['platform_id'])).toEqual([mashup.id]);
      expect(found[0]).toMatchObject({kind:'song',artist:seed.artist,provider:'ytmusic',
        artwork:'https://i.ytimg.com/vi/'+mashup.id+'/hqdefault.jpg',
        release:{kind:'upload',date:'2025-06-25'}});
    }
  });
  it('keeps the artist catalog available if public search fails or is out of quota',async()=>{
    const catalog:string[]=[];
    const {api,asks}=await fixture(true,catalog,async()=>{throw Error('offline')});
    await finish(api,'/api/recommend',{});
    expect(catalog).toContain(seed.artist+' mashup');
    expect(asks).toEqual([]);
  });
  for(const custom of [false,true])it(`filters the saved preference through the catalog (${custom?'custom':'normal'})`, async()=>{
    for(const enabled of [false,true]){
      const catalog:string[]=[];
      const {api,asks}=await fixture(enabled,catalog);
      await finish(api,custom?'/api/discover/custom':'/api/recommend',
        custom?{criteria:{artists:[{name:'Lil Uzi Vert',own:true}],count:5}}:{});
      expect(asks).toEqual([]);
      const variants=catalog.filter(q=>/^Lil Uzi Vert (preview|demo|remix|mashup)$/.test(q));
      expect(variants.sort()).toEqual(enabled?['Lil Uzi Vert demo','Lil Uzi Vert mashup','Lil Uzi Vert preview','Lil Uzi Vert remix']:[]);
      expect(catalog.some(q=>/\b(leak|unreleased)\b/i.test(q))).toBe(false);
    }
  });
});

describe('checkbox → youtube.com → discovery/recommendation queue', () => {
  for (const mode of ['manual', 'active', 'queue', 'custom'] as const) {
    for (const enabled of [false, true]) it(`${mode}: checkbox ${enabled ? 'on admits a YouTube-only remix' : 'off performs no unofficial search'}`, { timeout: 30_000 }, async () => {
      const { store, api, asks } = await fixture(enabled);
      if (mode === 'active' || mode === 'queue') await store.put('last_result', { phase: 'final', items: [{ track: seed }], count: 1 });
      const route = mode === 'active' ? '/api/recommend/active' : mode === 'custom' ? '/api/discover/custom' : '/api/recommend';
      const body = mode === 'active' ? { current_key: seed.key } : mode === 'queue' ? { trigger: 'queue', current_key: seed.key, played: [seed.key], dry: true } : mode === 'custom' ? { criteria: { artists: [{ name: 'Lil Uzi Vert', own: true }], count: 5 } } : {};
      await finish(api, route, body);
      if (!enabled) { expect(asks).toEqual([]); expect(uploads(store)).toEqual([]); return; }
      expect(asks).toContain('Lil Uzi Vert unreleased');
      const found = uploads(store);
      expect(found.map((t) => t['platform_id'])).toEqual([id]);
      expect(found[0]).toMatchObject({ kind: 'song', provider: 'ytmusic', url: `https://www.youtube.com/watch?v=${id}`, artists: ['blaccmass'] });
      const resolve = await api.handle('POST', '/api/full-song', { track: found[0] });
      expect(resolve.body).toMatchObject({ id, source: 'own' });
    });
  }
  for (const enabled of [false, true]) it(`Find similar forwards checkbox ${enabled} and labels unmeasured results honestly`, { timeout: 30_000 }, async () => {
    const { api, asks, store } = await fixture(enabled);
    await api.handle('PUT', '/api/settings', { audio: true });
    await finish(api, '/api/similar', { track: seed });
    expect(asks.length > 0).toBe(enabled);
    // SIMILAR-MIN-001 permits related fallback songs, but never claims a measured audio match.
    const rows = (store.get<Dict>('last_result')?.['items'] ?? []) as Dict[];
    expect(rows).toHaveLength(enabled ? 1 : 0);
    if (enabled) expect(rows[0]).toMatchObject({ sound_unmeasured: true, sound_match: null, track: { platform_id: id } });
  });
});
