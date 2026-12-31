/** One in-memory catalogue per active mobile search. Only the session holding its id
 * can poll it. Never open the owner's database from a guest worker. */
import {parentPort, workerData} from 'node:worker_threads';
import {Store, MemoryBackend} from '../discovery-demo/web/src/engine/store';
import {FLOW_KEY,flowState} from '../discovery-demo/web/src/engine/queue-data-flow';
import {LocalApi,type PublicYouTubeVideo} from '../discovery-demo/web/src/engine/local-api';
import {SpotifySearch} from '../discovery-demo/web/src/engine/spotify-anon';
const bridge = require('./bridge.cjs');
const {publicLookup} = require('./access.cjs');
// This is a dedicated worker thread. Sleeping here never blocks playback or the HTTP server.
function idle(){
  const gate=workerData.gate;
  if(gate)while(Atomics.load(gate,0))Atomics.wait(gate,0,1,1000);
}
// Multiplex replies without adding a separate event listener per query.
let nextQuery=0;
const pendingQueries=new Map<number,(rows:PublicYouTubeVideo[])=>void>();
if(workerData.publicCatalog)parentPort!.on('message',({catalogId,items})=>{
  pendingQueries.get(catalogId)?.(Array.isArray(items)?items:[]);
});
async function publicYouTube(query:string,limit:number,fallback=false){
  if(!workerData.publicCatalog||pendingQueries.size>=8)return [];
  return new Promise<PublicYouTubeVideo[]>(resolve=>{
    const catalogId=++nextQuery;
    const finish=(items:PublicYouTubeVideo[])=>{clearTimeout(timer);pendingQueries.delete(catalogId);resolve(items)};
    const timer=setTimeout(()=>finish([]),workerData.catalogWaitMs);
    pendingQueries.set(catalogId,finish);
    parentPort!.postMessage({catalogId,query,limit,fallback});
  });
}
async function run(){
  idle();
  const {seeds,feedback,fields,body,avoid}=workerData;
  const store=await Store.open(new MemoryBackend(),{cacheBudget:24_000_000});
  await store.setSeeds(seeds);
  // Each search has a disposable store. Resume the caller's artist walk
  // instead of asking the first two artists again after every dry batch.
  if(fields[FLOW_KEY])await store.put(FLOW_KEY,flowState(fields[FLOW_KEY]));
  for(const [key,value] of Object.entries(fields)){
    if(['last_result','settings','mood_manual','mood_log','favourite_artists','queue_playlist','seed_cursor'].includes(key))
      await store.put(key,value);
  }
  await store.addSyncedEvents(feedback);
  const health=require('./catalog-health.cjs').catalogHealth();
  const music=require('./catalog-health.cjs').musicSearch({shared:workerData.musicHold});
  const api=new LocalApi({store,encoder:null,catalogVariantsOnly:true,publicYouTube:workerData.publicCatalog?publicYouTube:undefined,
    spotifySearch:(http,s)=>{const search=new SpotifySearch(http,s);return (q,n)=>search.searchTracks(q,n)},
    port:{
      metered: async()=>false,
      async request(req,signal){
        idle();
        const url=new URL(req.url);
        if(url.protocol!=='https:'||url.port||url.username||url.password)throw Error('Invalid source address');
        const response=await music.request(req,()=>health.request(url.hostname,()=>bridge.request(
          JSON.stringify({...req,maxBytes:4_000_000,timeoutMs:workerData.resolveTracks?20000:12000}),signal,publicLookup)));
        if(response.error)throw Error(response.error);
        return {status:response.status,headers:response.headers,body:Buffer.from(response.body,'base64'),wireBytes:response.wire};
      }
    }
  });
  if(workerData.resolveTracks){
    const targets=workerData.resolveTracks.slice();
    await Promise.all(Array.from({length:Math.min(targets.length,workerData.parallel||3)},async()=>{
      while(targets.length){
        const {track,exclude}=targets.shift();
        // Isolate lookup failures. A rejected row must never terminate
        // concurrent workers or leave the rest of the batch unanswered.
        let url:string|null=null;
        try{
          const r=await api.handle('POST','/api/full-song',{track,exclude,retry:exclude.length>0});
          const match=r.body as {url?:string;id?:string};
          url=match.url || (match.id?'https://music.youtube.com/watch?v='+match.id:null);
        }catch{ /* the scheduler applies retry delays per song */ }
        parentPort!.postMessage({key:track.key,url});
      }
    }));
    parentPort!.postMessage({done:true});return;
  }
  api.excludeClearedTracks(avoid);
  const started=await api.handle('POST',body.current_key&&!body.trigger?'/api/recommend/active':'/api/recommend',body);
  const id=(started.body as {job?:string}).job;
  if(!id)throw Error('Could not start a new catalogue search.');
  let previous='';
  for(;;){
    const status=(await api.handle('GET','/api/jobs/'+id)).body as {done:boolean;result?:unknown};
    const serialized=JSON.stringify(status.result);
    const changed=previous!==serialized;
    previous=serialized;
    const walk=status.done&&store.get(FLOW_KEY);
    parentPort!.postMessage({...status,result:changed?status.result:undefined,...(walk?{[FLOW_KEY]:flowState(walk)}:{})});
    if(status.done)return;
    await new Promise(resolve=>setTimeout(resolve,1200));
  }
}
run().catch(()=>parentPort!.postMessage({done:true,error:'The server could not complete discovery.'}));
