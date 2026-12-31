'use strict';
const {Worker}=require('node:worker_threads');
const {catalogWaitMs}=require('./youtube-library.cjs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

// Public metadata has no verified-artist flag. For normal fallback prefer
// release channels, never variant titles or an uploader's title claim alone.
function officialCandidate(row){
  return typeof row?.channelTitle==='string'&&typeof row.title==='string'&&
    /(?: - Topic|VEVO)$/i.test(row.channelTitle)&&
    !/\b(?:unofficial|fan[- ]?(?:made|mix|edit|remix)|remix|mash[- ]?up|slowed|sped[- ]?up|nightcore|cover|bootleg|reverb|leak(?:ed)?|unreleased|edit)\b/i.test(row.title);
}

// No cookies, pairing codes or database handles cross the worker boundary.
function mobileSearches({gate,youtube,workerFactory=input=>new Worker(path.join(__dirname,'engine.dist.cjs'),{
  workerData:{...input,gate,catalogWaitMs,musicHold:require('./catalog-health.cjs').serverMusicSearch.shared},resourceLimits:{maxOldGenerationSizeMb:192}
}),now=Date.now}={}){
  const jobs=new Map();
  function end(job,error){
    if(!job.worker)return;
    const worker=job.worker;
    job.worker=null;
    job.finished=now();
    job.state={...job.state,done:true,...(error?{error}:{})};
    void worker.terminate();
  }
  function sweep(){
    for(const [owner,job] of jobs){
      if(job.worker&&gate?.[0])job.started+=now()-job.checked;
      job.checked=now();
      if(job.worker&&now()-job.started>20*60000)end(job,'The catalogue search timed out.');
      if(!job.worker&&now()-job.finished>30*60000)jobs.delete(owner);
    }
  }
  const timer=setInterval(sweep,60000);
  timer.unref();
  function handle(owner,input,profile,authorized=()=>true){
    sweep();
    const {action,id}=input;
    let job=jobs.get(owner);
    if(action==='start'){
      if(job?.worker)return {id:job.id};
      if([...jobs.values()].filter(j=>j.worker).length>=4 || (!job&&jobs.size>=24))return {busy:true};
      if(!Array.isArray(input.seeds)||!Array.isArray(input.feedback)||!Array.isArray(input.avoid)||
          !input.fields||!input.body||input.feedback.length>2500||input.seeds.length>500)throw Error('Invalid request');
      // Only the internal cache scheduler may issue full-song resolution work.
      const {seeds,feedback,avoid,fields,body}=input;
      const publicCatalog=!!youtube?.publicEnabled(profile),variants=fields?.settings?.include_unofficial===true;
      const worker=workerFactory({seeds,feedback,avoid,fields,body,publicCatalog});
      job={id:randomUUID(),started:now(),checked:now(),worker,state:{phase:'starting',progress:'Finding music on jPlay',done:false},version:0};
      jobs.set(owner,job);
      worker.on('message',msg=>{
        if(job.worker!==worker)return;
        if(msg?.catalogId){
          // Worker threads get public search results only. Never serialize
          // provider tokens, OAuth sessions or API keys to a worker or tab.
          const reply=items=>{if(job.worker===worker)worker.postMessage({catalogId:msg.catalogId,items})};
          const fallback=msg.fallback===true;
          if(!publicCatalog||!authorized()||!youtube.publicEnabled(profile)||(!fallback&&!variants))reply([]);
          else void youtube.search(msg.query,msg.limit,true,()=>job.worker===worker&&authorized(),profile)
            .then(items=>reply(fallback?items.filter(officialCandidate):items),()=>reply([]));
          return;
        }
        const {result,...progress}=msg;
        job.state=progress;
        if(result&&Array.isArray(result.items)){job.result=result;job.version++}
        if(msg.done)end(job);
      });
      worker.on('error',()=>end(job,'Catalogue search interrupted.'));
      worker.on('exit',()=>end(job,'Catalogue search stopped unexpectedly.'));
      return {id:job.id};
    }
    if(!job||id!==job.id)return {missing:true};
    if(action==='stop'||action==='finish'){
      end(job,'cancelled');
      jobs.delete(owner);
      return {ok:true};
    }
    if(action!=='status')throw Error('Unknown operation');
    return {...job.state,...(gate?.[0]&&job.worker?{progress:'Waiting for the network to be idle',found:null}:{}),version:job.version,...(job.version!==input.version?{result:job.result}:{})};
  }
  return {handle,close(){clearInterval(timer);for(const j of jobs.values())end(j);jobs.clear()}};
}
module.exports={mobileSearches,officialCandidate};
