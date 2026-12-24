import type { Store } from './store';
import type { Job } from './pipeline';
import type { Dict } from './shape';
import { appendDiscovery } from './discovery';

type Row={track:Dict};
export function mergeServerBatch(current:Row[], incoming:Row[], seen:Set<string>, refused:(t:Dict)=>boolean) {
  const fresh=incoming.filter(x=>x.track?.key&&!seen.has(x.track.key)&&!refused(x.track));
  const byKey=new Map(incoming.map(x=>[x.track.key,x]));
  const next=appendDiscovery(current.map(x=>byKey.get(x.track.key)??x),fresh,fresh.length);
  for (const x of incoming) if(x.track?.key)seen.add(x.track.key);
  return next;
}

async function post(data:Dict, signal?:AbortSignal):Promise<Dict>{
  const res=await fetch('/hub/discovery',{method:'POST',credentials:'same-origin',
    headers:{'Content-Type':'application/json','X-jPlay':window.AirwaveNative?.hubMode ?? (window.AirwaveNative?.linked?'web':'guest')},
    body:JSON.stringify(data),...(signal?{signal}:{}),keepalive:data.action==='stop'});
  if(!res.ok)throw Error('Discovery server unavailable');
  return res.json();
}

function wait(signal:AbortSignal,delay:number){
  return new Promise<void>(resolve=>{
    const wake=()=>{if(!document.hidden||signal.aborted)finish()};
    const timer=setTimeout(finish,delay);
    function finish(){clearTimeout(timer);signal.removeEventListener('abort',wake);document.removeEventListener('visibilitychange',wake);resolve()}
    signal.addEventListener('abort',wake,{once:true});
    document.addEventListener('visibilitychange',wake);
  });
}

// The worker uses an ephemeral, scoped subset. Never send settings for unrelated
// features, arbitrary storage, device credentials or imported local files.
export function searchInput(store:Store,body:Dict,avoid:Set<string>){
  const prefs=store.get<Dict>('settings')??{};
  const keys=['adventurous','popularity','newness','active_algorithm','algorithms','genre_run_limit','mood_queue',
    'mood_lead','mood_plan','audio','request_mb','similar_percent','prefer_explicit','include_unofficial','queue_size','rank_v2','discover_while_listening'];
  const settings=Object.fromEntries(keys.filter(k=>k in prefs).map(k=>[k,prefs[k]]));
  const clean=(t:Dict)=>t && t.provider!=='imported' && !String(t.key).startsWith('imported:');
  const items=(store.get<Dict>('last_result')?.items??[]).filter((r:Row)=>clean(r.track));
  return {action:'start',body,avoid:[...avoid],seeds:store.seeds().filter(clean),
    feedback:store.feedback().filter(e=>!e.track||clean(e.track)).slice(-2500),
    fields:{settings,last_result:{items,count:items.length},
      ...Object.fromEntries(['mood_manual','mood_log','favourite_artists','queue_playlist','seed_cursor']
        .filter(k=>store.peek(k)!=null).map(k=>[k,store.get(k)]))}};
}

export async function serverDiscovery(store:Store,job:Job,body:Dict,avoid:Set<string>,
  commit:(result:Dict)=>Promise<boolean>,refused:()=>((t:Dict)=>boolean)):Promise<boolean>{
  const input=searchInput(store,body,avoid);
  const seen=new Set<string>(input.fields.last_result.items.map((x:Row)=>x.track.key));
  const signal=job.token.signal;
  const {id}=await post(input,AbortSignal.timeout(15000));
  if(!id)return false;
  const stop=()=>{void post({action:'stop',id}).catch(()=>undefined)};
  if(signal.aborted){stop();return true}
  signal.addEventListener('abort',stop,{once:true});
  let version=0,failures=0;
  try{
    while(!signal.aborted){
      let status;
      try{
        status=await post({action:'status',id,version},AbortSignal.timeout(15000));
        failures=0;
      }catch{
        if(signal.aborted)return true;
        if(++failures>=5)throw Error('Connection to discovery lost');
        await wait(signal,2500);continue;
      }
      if(signal.aborted)return true;
      if(status.missing)return false;
      job.phase=status.phase??job.phase;
      job.progress=status.progress??job.progress;
      job.sources=status.sources??{};
      job.found=status.found??null;
      if(status.result?.items){
        const current=store.get<Dict>('last_result')?.items??[];
        const items=mergeServerBatch(current,status.result.items,seen,refused());
        const result={...status.result,items,count:items.length};
        if(!await commit(result)||signal.aborted)return true;
        job.result=result;
      }
      version=status.version;
      if(status.done){
        void post({action:'finish',id}).catch(()=>undefined);
        if(status.error&&!job.result)return false;
        job.error=status.error??null;
        return true;
      }
      await wait(signal,document.hidden?12000:1200);
    }
    return true;
  }finally{signal.removeEventListener('abort',stop)}
}
