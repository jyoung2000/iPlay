import { afterEach, expect, it, vi } from 'vitest';
import { LocalApi } from './local-api';
import { Store, MemoryBackend } from './store';
import { YouTubeMusic } from './ytmusic';
const row={id:'abcdefghijk',channelId:'UC'+'a'.repeat(22),channelTitle:'River - Topic',title:'Downstream',duration:149,thumbnail:'',publishedAt:'2023-01-01'};
async function setup(){
  const publicYouTube=vi.fn(async()=>[row,{...row,id:'bad'}]);
  const store=await Store.open(new MemoryBackend());
  const api=new LocalApi({store,encoder:null,catalogVariantsOnly:true,publicYouTube,
    port:{request:vi.fn(async()=>({status:403,headers:{},body:new Uint8Array()})),delay:async()=>{}}});
  const query=async(path:string)=>(await api.handle('GET',path)).body as any;
  return {api,query,publicYouTube};
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals()});
it('hands a timed-out foreground music search to the configured catalog without repeated direct reads',async()=>{
 const request=vi.fn(async(_req: {timeoutMs?:number})=>{throw new Error('Socket timed out')});
 const publicYouTube=vi.fn(async()=>[row]);
 const local=new LocalApi({store:await Store.open(new MemoryBackend()),encoder:null,publicYouTube,
   port:{request,delay:async()=>{}}});
 const answer:any=(await local.handle('GET','/api/search?sources=ytmusic&q=River')).body;
 expect(answer.results[0].platform_id).toBe(row.id);
 expect(request).toHaveBeenCalledOnce();
 expect(request.mock.calls[0]![0].timeoutMs).toBeLessThanOrEqual(5000);
 expect(publicYouTube).toHaveBeenCalledOnce();
});
it('shows catalog hits separately, coalesces queries and never spends catalog quota on health reads',async()=>{
 const {query,publicYouTube}=await setup();
 const h=await query('/api/health');expect(publicYouTube).not.toHaveBeenCalled();
 expect(h.providers.ytmusic.search.state).toBe('unavailable');
 for(const k of ['playback_link','related_candidates','artist_candidates','resolve_link']) expect(h.providers.ytmusic[k].state).toBe('not_tested');
 expect(h.providers.youtube.search.state).toBe('unavailable');
 expect(h.providers.youtube.playback_link.state).toBe('not_tested');
 const denied=await query('/api/search?q=River&sources=ytmusic');expect(denied.results.map((t:any)=>t.platform_id)).toEqual([row.id]);
 const [a,b]=await Promise.all(['River','river'].map(q=>query('/api/youtube/catalog?q='+q)));
 expect(a.items.map((r:any)=>r.id)).toEqual([row.id]);expect(b.items).toEqual(a.items);
 expect((await query('/api/youtube/catalog?q=River')).cached).toBe(true);
 expect((await query('/api/health')).providers.youtube.catalog.state).toBe('working');
 expect(publicYouTube).toHaveBeenCalledOnce();
});
it('uses a server catalog result only for matching the seed after a denied search',async()=>{
 const {api,publicYouTube}=await setup();
 const t={id:'dz:1',provider:'deezer',title:'Downstream',artists:['River'],duration:149,platform_id:'1'};
 const match=await api.ytm.findMatch(t as never);expect(match.match?.platform_id).toBe(row.id);
 expect(publicYouTube).toHaveBeenCalledOnce();
 expect((await api.ytm.findMatch({...t,title:'Different song'} as never)).match).toBeNull();
});
it('never sends a URL or returns untrusted item IDs to catalog navigation',async()=>{
 const {query,publicYouTube}=await setup();await query('/api/youtube/catalog?q=https%3A%2F%2Fprivate.example%2F');expect(publicYouTube).not.toHaveBeenCalled();
});
it('does not label metadata lookup as verified playback or a working artist service',async()=>{
 vi.spyOn(YouTubeMusic.prototype,'search').mockResolvedValue([{platform_id:row.id}] as never);
 vi.spyOn(YouTubeMusic.prototype,'radio').mockResolvedValue([{}] as never);
 const {query}=await setup();const h=await query('/api/health');expect(h.providers.ytmusic.related_candidates.state).toBe('working');
 expect(h.providers.ytmusic.playback_link.state).toBe('not_tested');expect(h.providers.ytmusic.artist_candidates.state).toBe('not_tested');
});

it('force refresh verifies a shared catalog once after both searches fail without claiming direct playback',async()=>{
 const {query,publicYouTube}=await setup();
 const h=await query('/api/health?refresh=1');
 for(const name of ['ytmusic','youtube']){
   expect(h.providers[name].search.state).toBe('degraded');
   expect(h.providers[name].search.detail).toMatch(/403.*catalog/i);
   expect(h.providers[name].playback_link.state).toBe('not_tested');
 }
 expect(publicYouTube).toHaveBeenCalledOnce();
});

it('recovers the video search host with its own watch URL and shares the public lookup with Music',async()=>{
 const {query,publicYouTube}=await setup();
 const site=await query('/api/search?q=River&sources=youtube');
 expect(site.results[0].url).toBe('https://www.youtube.com/watch?v='+row.id);
 const music=await query('/api/search?q=River&sources=ytmusic');
 expect(music.results[0].url).toBe('https://music.youtube.com/watch?v='+row.id);
 expect(publicYouTube).toHaveBeenCalledOnce();
});

it('stops direct traffic on both hosts during a denial and coalesces public lookups',async()=>{
 const request=vi.fn(async()=>({status:403,headers:{},body:new Uint8Array()}));
 const publicYouTube=vi.fn(async()=>[row]);
 const api=new LocalApi({store:await Store.open(new MemoryBackend()),encoder:null,publicYouTube,
   port:{request,delay:async()=>{}}});
 for(const q of ['River','Downstream']) {
   const response:any=(await api.handle('GET','/api/search?sources=youtube,ytmusic&q='+q)).body;
   expect(response.results[0].platform_id).toBe(row.id);
 }
 expect(request).toHaveBeenCalledTimes(2);
 expect(publicYouTube).toHaveBeenCalledTimes(2);
});
