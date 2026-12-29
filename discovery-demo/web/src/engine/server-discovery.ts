import { algorithmHistory } from './listening-targets';
import type { Store } from './store';
import type { Job } from './pipeline';
import type { Dict } from './shape';
import { appendDiscovery } from './discovery';
import { hubRequest } from './downloads';
import { phoneTimer } from './native-http';
import { activeAlgorithm, validateAlgorithmList } from './algorithms';
import { normaliseFavs } from './fav-artists';
import { readMoodManual } from './mood-manual';
import { FLOW_KEY, flowState } from './queue-data-flow';

type Row={track:Dict};
export function mergeServerBatch(current:Row[], incoming:Row[], seen:Set<string>, refused:(t:Dict)=>boolean) {
  const fresh=incoming.filter(x=>x.track?.key&&!seen.has(x.track.key)&&!refused(x.track));
  const byKey=new Map(incoming.map(x=>[x.track.key,x]));
  const next=appendDiscovery(current.map(x=>byKey.get(x.track.key)??x),fresh,fresh.length);
  for (const x of incoming) if(x.track?.key)seen.add(x.track.key);
  return next;
}

async function browserPost(data:Dict):Promise<Dict>{
  const controller=new AbortController();
  const deadline=setTimeout(()=>controller.abort(),15000);
  try {
    const res=await fetch('/hub/discovery',{method:'POST',credentials:'same-origin',
      headers:{'Content-Type':'application/json','X-jPlay':window.AirwaveNative?.hubMode ?? (window.AirwaveNative?.linked?'web':'guest')},
      body:JSON.stringify(data),signal:controller.signal,keepalive:data.action==='stop'});
    if(!res.ok)throw Error('Discovery server unavailable');
    return await res.json();
  } finally { clearTimeout(deadline); }
}

type PhoneLink={connected:boolean;library?:string;preload?:boolean;automatic?:boolean};
function automatic(library:string){
  try{return localStorage.getItem('jplay.auto-sync.'+library)!=='off'}catch{return false}
}

/** Android's engine and activity share an origin. The native side rechecks the saved
 * library, credentials and switches on each request, including after a response. */
async function phoneEndpoint(){
  if(window.AirwaveNative?.musicPaused?.())return;
  // Reading the saved link requires no network. A busy bridge should not hold up a local search.
  let cancel=()=>{};
  const timeout=new Promise<undefined>(resolve=>{cancel=phoneTimer(()=>resolve(undefined),1200)});
  const link=await Promise.race([hubRequest<PhoneLink>('info'),timeout]).finally(cancel);
  if(!link)return;
  const {library}=link;
  if(!link.connected || !library || link.preload!==true || link.automatic===false || !automatic(library))return;
  return async (request:Dict):Promise<Dict>=>{
    const cleanup=request.action==='stop'||request.action==='finish';
    if(!cleanup&&!automatic(library))return {missing:true};
    const {response}=await hubRequest<{response:Dict}>('discovery',{library,request});
    if(!cleanup&&!automatic(library)){
      if(request.action==='start'&&response?.id){
        void hubRequest('discovery',{library,request:{action:'finish',id:response.id}}).catch(()=>undefined);
      }
      return {missing:true};
    }
    if(!response)throw Error('Discovery server unavailable');
    return response;
  };
}

function wait(signal:AbortSignal,delay:number){
  return new Promise<void>(resolve=>{
    const wake=()=>{if(!document.hidden||signal.aborted)finish()};
    const cancel=phoneTimer(finish,delay);
    function finish(){cancel();signal.removeEventListener('abort',wake);document.removeEventListener('visibilitychange',wake);resolve()}
    signal.addEventListener('abort',wake,{once:true});
    document.addEventListener('visibilitychange',wake);
  });
}

// The worker uses an ephemeral, scoped subset. Never send settings for unrelated
// features, arbitrary storage, device credentials or imported local files.
export function searchInput(store:Store,body:Dict,avoid:Set<string>,phone=false){
  const prefs=store.get<Dict>('settings')??{};
  const keys=['adventurous','popularity','newness','active_algorithm','algorithms','genre_run_limit','mood_queue',
    'mood_lead','mood_plan','audio','request_mb','similar_percent','prefer_explicit','include_unofficial','queue_size','rank_v2','discover_while_listening'];
  const settings=Object.fromEntries(keys.filter(k=>k in prefs&&typeof prefs[k]!=='object').map(k=>[k,prefs[k]]));
  if(Array.isArray(prefs.algorithms)){
    try{settings.algorithms=validateAlgorithmList(prefs.algorithms)}catch{ /* ignore malformed presets */ }
  }
  if(phone)settings.audio=false;
  const allowed=(key:unknown)=>typeof key==='string'&&!/^(?:imported|file|content|local):/i.test(key);
  const clean=(t:Dict)=>t && t.provider!=='imported' && allowed(t.key);
  const metadata=(track:Dict)=>Object.fromEntries(['id','key','title','artist','artists','artist_ids','album','album_id',
    'provider','platform_id','kind','duration','release','explicit','version','versions','tags','isrc','bpm']
    .filter(k=>k in track).map(k=>[k,track[k]]));
  const rows:Row[]=(store.get<Dict>('last_result')?.items??[]).filter((r:Row)=>clean(r.track));
  const items=phone?rows.map(r=>({track:metadata(r.track)})):rows;
  const criteria:Dict={};
  for(const k of ['trigger','event_id','list_id','current_key'])if(allowed(body[k]))criteria[k]=body[k];
  for(const k of ['played','exclude'])if(Array.isArray(body[k]))criteria[k]=body[k].filter(allowed);
  for(const k of ['refresh','dry'])if(typeof body[k]==='boolean')criteria[k]=body[k];
  const feedback=algorithmHistory(store.feedback(),prefs).filter(e=>allowed(e.key)&&(!e.track||clean(e.track))).slice(-2500);
  const seeds=store.seeds().filter(clean);
  const fields:Dict=Object.fromEntries(['mood_manual','mood_log','favourite_artists','queue_playlist','seed_cursor']
    .filter(k=>store.peek(k)!=null).map(k=>[k,store.get(k)]));
  if(store.peek(FLOW_KEY))fields[FLOW_KEY]=flowState(store.get(FLOW_KEY));
  if(phone){
    // The listening mood can contain imported songs too. Never forward their paths,
    // signed preview URLs, inactive artist lists or local playlist metadata.
    if(fields.mood_manual)fields.mood_manual=readMoodManual(fields.mood_manual);
    if(Array.isArray(fields.mood_log))fields.mood_log=fields.mood_log.filter((e:Dict)=>clean(e.track))
      .map((e:Dict)=>({kind:e.kind,ts:e.ts,track:metadata(e.track)}));
    const favorites=fields.favourite_artists;
    if(favorites)fields.favourite_artists=normaliseFavs(Array.isArray(favorites)?favorites:favorites[activeAlgorithm(settings).id])
      .map(artist=>({...artist,picture:null}));
    delete fields.queue_playlist;
  }
  return {action:'start',body:criteria,avoid:[...avoid].filter(allowed),seeds:phone?seeds.map(metadata):seeds,
    feedback:phone?feedback.map(e=>({...e,track:e.track?metadata(e.track):null})):feedback,
    fields:{...fields,settings,last_result:{items,count:items.length}}};
}

export async function serverDiscovery(store:Store,job:Job,body:Dict,avoid:Set<string>,
  commit:(result:Dict)=>Promise<boolean>,refused:()=>((t:Dict)=>boolean)):Promise<boolean>{
  const signal=job.token.signal;
  const phone=!window.AirwaveNative?.docker;
  const post=phone?await phoneEndpoint():browserPost;
  if(signal.aborted)return true;
  if(!post)return false;
  const input=searchInput(store,body,avoid,phone);
  if(phone && body.current_key && !input.body.current_key)return false;
  const original=new Set<string>(input.fields.last_result.items.map((x:Row)=>x.track.key));
  const seen=new Set(original);
  const {id}=await post(input);
  if(!id)return false;
  const stop=()=>{void post({action:'stop',id}).catch(()=>undefined)};
  if(signal.aborted){stop();return true}
  signal.addEventListener('abort',stop,{once:true});
  let version=0,failures=0;
  try{
    while(!signal.aborted){
      let status;
      try{
        status=await post({action:'status',id,version});
        failures=0;
      }catch{
        if(signal.aborted)return true;
        if(++failures>=(phone?2:5))return false;
        await wait(signal,phone?600:2500);continue;
      }
      if(signal.aborted)return true;
      if(status.missing)return false;
      job.phase=status.phase??job.phase;
      job.progress=status.progress??job.progress;
      job.sources=status.sources??{};
      job.found=status.found??null;
      if(status.result?.items){
        const current:Row[]=store.get<Dict>('last_result')?.items??[];
        // The phone submits a compact copy. Never overwrite the original local
        // rows (including manual picks, artwork or playback metadata) with it.
        if(phone)for(const item of current)if(!seen.has(item.track.key))original.add(item.track.key);
        const incoming=phone?status.result.items.filter((r:Row)=>r.track?.key&&!original.has(r.track.key)):status.result.items;
        const blocked=refused();
        const items=mergeServerBatch(current,incoming,seen,t=>avoid.has(t.key)||blocked(t));
        const result={...status.result,items,count:items.length};
        if(!await commit(result)||signal.aborted)return true;
        job.result=result;
      }
      version=status.version;
      if(status.done){
        if(!job.result && (status.error||phone))return false;
        // Worker stores are disposable. Carry the artist cursor and dry-run count into the next top-up.
        if(!status.error && status[FLOW_KEY])await store.put(FLOW_KEY,flowState(status[FLOW_KEY]));
        job.error=status.error??null;
        return true;
      }
      await wait(signal,!phone&&document.hidden?12000:1200);
    }
    return true;
  }finally{
    signal.removeEventListener('abort',stop);
    if(!signal.aborted)void post({action:'finish',id}).catch(()=>undefined);
  }
}
