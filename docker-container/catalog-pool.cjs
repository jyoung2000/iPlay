'use strict';
// The browser bridge also handles signed links, personalized API calls and
// file reads. Only these keyless, public metadata endpoints can share a GET.
function publicRead(request){
  if((request.method||'GET')!=='GET'||request.body!=null||request.url.length>2048)return false;
  const url=URL.parse(request.url);
  if(!url||url.protocol!=='https:'||url.username||url.password||url.port||url.hash)return false;
  const q=url.searchParams,keys=[...q.keys()];
  if(new Set(keys).size!==keys.length)return false;
  for(const name of ['limit','index','id'])if(q.has(name)&&!/^\d{1,16}$/.test(q.get(name)))return false;
  if(url.hostname==='api.deezer.com'){
    if(/^\/search(?:\/(?:artist|track|album))?$/.test(url.pathname)){
      if(!q.get('q')||keys.some(k=>!['q','limit','index'].includes(k)))return false;
    }else if(!/^\/(?:artist\/\d+(?:\/(?:top|related|albums))?|(?:track|album)\/\d+|chart\/\d+\/tracks|genre)$/.test(url.pathname)||
        keys.some(k=>!['limit','index'].includes(k)))return false;
  }else if(url.hostname==='itunes.apple.com'){
    if(!['song','album','musicArtist'].includes(q.get('entity')))return false;
    const field=url.pathname==='/search'?'term':url.pathname==='/lookup'?'id':null;
    if(!field||!q.get(field)||keys.some(k=>![field,'entity','limit'].includes(k)))return false;
  }else if(url.hostname==='api-v2.hearthis.at'){
    if(url.pathname!=='/search/'||!q.get('t')||!/^(?:[1-9]|1\d|20)$/.test(q.get('count'))||
        keys.some(k=>k!=='t'&&k!=='count'))return false;
  }else return false;
  for(const [name,value] of Object.entries(request.headers||{})){
    if(name.toLowerCase()==='user-agent'&&/^AirwaveDiscovery\/\d+\.\d+\.\d+$/.test(value))continue;
    if(name.toLowerCase()==='accept'&&['application/json','*/*'].includes(value))continue;
    return false;
  }
  return true;
}
// Inspect the original provider headers BEFORE server.cjs strips them.
// Private, non-JSON or incomplete answers go only to the original caller.
function publicAnswer(answer,hearThis){
  if(answer?.status!==200||answer.error||typeof answer.body!=='string'||answer.body.length>1_000_000)return false;
  let json=false;
  for(const [key,value] of Object.entries(answer.headers||{})){
    const name=key.toLowerCase();
    if(name==='content-type')json=/^(?:application\/json|text\/javascript)(?:\s*;|$)/i.test(value);
    if(/cookie|auth|token|session|^location$|^content-(?:range|disposition)$/i.test(name))return false;
    if(/^(?:cache-control|pragma|surrogate-control|cdn-cache-control)$/.test(name)&&/private|no-store|no-cache/i.test(value))return false;
    if(name==='vary'&&String(value).split(',').some(v=>!/^accept(?:-encoding)?$/i.test(v.trim())))return false;
  }
  if(!json)return false;
  try{
    const data=JSON.parse(Buffer.from(answer.body,'base64').toString('utf8'));
    if(hearThis)return Array.isArray(data);
    return !!data&&(Array.isArray(data.results)||Array.isArray(data.data)||Number.isSafeInteger(data.id));
  }catch{return false}
}

// No response cache. Limit both outstanding clients and active upstream
// reads. Rotate libraries on dispatch so one long list cannot monopolize
// the available slots, even when followers need independent responses.
function catalogPool(send,{parallel=24,perLibrary=6,capacity=512,libraryCapacity=48,fanout=128,waitMs=2000,now=Date.now}={}){
  const flights=new Map(),owners=new Map(),waiting=new Set();
  let outstanding=0,running=0;
  const busy=()=>({status:503,headers:{'retry-after':'1'},body:'',wire:0,metered:false});
  // HearThis limits the server's public address. Hold only keyless searches.
  // One probe after a hold, even if several accounts reconnect at once.
  const hearThis=input=>URL.parse(input.url)?.hostname==='api-v2.hearthis.at';
  let resume=0,misses=0,probing=false;
  const deferred=()=>({status:429,headers:{'retry-after':String(Math.max(1,Math.ceil((resume-now())/1000)))},
    body:'',wire:0,metered:false,deferred:true});
  async function upstream(input){
    const signal=AbortSignal.timeout(input.timeoutMs);
    if(!hearThis(input))return send(input,signal);
    if(now()<resume||probing)return deferred();
    probing=true;
    try{
      const answer=await send(input,signal);
      if(answer.status===429){
        const raw=String(answer.headers?.['retry-after']??'').trim();
        const at=/^\d+$/.test(raw)?now()+Number(raw)*1000:Date.parse(raw);
        const delay=[120,600,1800][Math.min(2,misses++)]*1000;
        resume=Number.isFinite(at)&&at>now()?at:now()+delay;
        return {...answer,headers:{...answer.headers,...deferred().headers}};
      }
      if(answer.status===200)misses=0;
      return answer;
    }finally{probing=false}
  }
  // Reserve four of the default 24 upstream slots and one per library for
  // Play. A caller can ask for priority but never exceed either limit.
  const limit=(n,foreground)=>foreground?n:n-Math.floor(n/6);
  function promote(owner,job){
    const position=owner.queue.indexOf(job);
    if(position<0||job.foreground)return;
    job.foreground=true;
    owner.queue.splice(position,1);
    const before=owner.queue.findIndex(j=>!j.foreground);
    owner.queue.splice(before<0?owner.queue.length:before,0,job);
    drain();
  }
  function drain(){
    while(running<parallel){
      let owner;
      for(const candidate of waiting){
        const priority=candidate.queue[0].foreground;
        if(candidate.active>=limit(perLibrary,priority)||running>=limit(parallel,priority))continue;
        owner??=candidate;
        if(priority){owner=candidate;break}
      }
      if(!owner)return;
      waiting.delete(owner);
      const job=owner.queue.shift();
      if(owner.queue.length)waiting.add(owner);
      clearTimeout(job.timer);
      running++;owner.active++;
      Promise.resolve().then(()=>upstream(job.request))
        .catch(()=>({error:'Catalog request failed.'})).then(answer=>{
          running--;owner.active--;job.finish(answer);drain();
        });
    }
  }
  function dispatch(owner,request,foreground,flight){
    return new Promise(finish=>{
      const job={request,finish};
      if(flight)flight.job=job;
      job.timer=setTimeout(()=>{
        owner.queue.splice(owner.queue.indexOf(job),1);
        if(!owner.queue.length)waiting.delete(owner);
        finish(busy());
      },waitMs);
      owner.queue.push(job);waiting.add(owner);
      if(foreground)promote(owner,job);else drain();
    });
  }
  return async function request(scope,input,{allHeadersAccepted=true,foreground=false,signal}={}){
    // Shared reads have their own deadline. No single browser owns their connection.
    if(!allHeadersAccepted||!publicRead(input))return send(input,signal);
    const owner=owners.get(scope)||{active:0,count:0,queue:[]};
    const key=JSON.stringify(input);
    let flight=flights.get(key);
    if(outstanding>=limit(capacity,foreground)||owner.count>=limit(libraryCapacity,foreground)||flight?.count>=fanout)return busy();
    owners.set(scope,owner);
    owner.count++;outstanding++;
    try{
      if(!flight){
        flight={count:1,owner};
        flights.set(key,flight);
        flight.work=dispatch(owner,input,foreground,flight).then(answer=>{
          flights.delete(key);
          return {answer,public:flight.count>1&&publicAnswer(answer,hearThis(input))};
        });
        return (await flight.work).answer;
      }
      flight.count++;
      if(foreground)promote(flight.owner,flight.job);
      const result=await flight.work;
      if(hearThis(input)&&result.answer.status===429)return deferred();
      if(result.public)return {...result.answer,headers:{...result.answer.headers}};
      // A provider outage must not turn a single miss into a retry storm.
      // Return a local busy signal without relaying the upstream failure.
      if(result.answer.error||result.answer.status===429||result.answer.status>=500)return busy();
      return await dispatch(owner,input,foreground);
    }finally{
      outstanding--;
      if(!--owner.count)owners.delete(scope);
    }
  };
}
module.exports={catalogPool};
