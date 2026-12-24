'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);
const MAX_ACTIVE=2,MAX_JOBS=10,MAX_WARM=3,MAX_WAITERS=16;
const busy=()=>Object.assign(Error('Busy'),{code:429});
const requested=job=>Array.from(job.waiters).some(waiter=>!waiter.warm);

// Safari cannot decode every provider's WebM/Opus recording. Convert only an
// authorized local file. Cache a bounded number of seekable fast-start copies.
function appleAudio(dir,encode=run){
  const jobs=new Map(),active=new Set();
  fs.mkdirSync(dir,{recursive:true});
  function prune(){
    const files=fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.m4a$/.test(n))
      .map(n=>path.join(dir,n)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
    for(const file of files.slice(12))fs.rmSync(file,{force:true});
  }
  async function convert(job){
    const {file,dest}=job;
    const tmp=dest+'.'+randomUUID()+'.part';
    try{
      const task=encode('/usr/bin/ffmpeg',['-v','error','-nostdin','-y','-protocol_whitelist','file,pipe',
        '-f',/\.(ogg|oga|opus)$/i.test(file)?'ogg':'matroska','-i',file,'-map','0:a:0','-vn','-map_metadata','-1',
        '-ac','2','-c:a','aac','-b:a','160k','-threads','1','-movflags','+faststart','-f','ipod',tmp],
        {timeout:75000,maxBuffer:32000});
      job.child=task.child;
      await task;
      if(jobs.get(dest)!==job)return;
      fs.renameSync(tmp,dest);
      prune();
    }finally{fs.rmSync(tmp,{force:true})}
  }
  function finish(job,error){
    clearTimeout(job.expiry);
    clearTimeout(job.cancel);
    active.delete(job);
    if(jobs.get(job.dest)===job)jobs.delete(job.dest);
    for(const waiter of job.waiters)waiter.finish(error,job.dest);
    pump();
  }
  function pump(){
    while(active.size<MAX_ACTIVE){
      // Share range reads and HEADs. A real read promotes its warmup, and
      // speculative conversions alone can never occupy both workers.
      const pending=Array.from(jobs.values()).filter(job=>!active.has(job));
      const next=pending.find(requested)||
        (Array.from(active).every(requested)&&pending[0]);
      if(!next)return;
      clearTimeout(next.expiry);
      active.add(next);
      convert(next).then(()=>finish(next),error=>finish(next,error));
    }
  }
  return async function compatible(file,{warm=false,response}={}){
    if(response?.destroyed)return null;
    if(!file||!/\.(webm|ogg|oga|opus|mka)$/i.test(file))return file;
    const stat=fs.statSync(file);
    const id=createHash('sha256').update(JSON.stringify([file,stat.size,stat.mtimeMs])).digest('hex');
    const dest=path.join(dir,id+'.m4a');
    if(fs.existsSync(dest))return dest;
    let job=jobs.get(dest);
    if(!job){
      if(jobs.size>=MAX_JOBS||warm&&Array.from(jobs.values()).filter(j=>!requested(j)).length>=MAX_WARM)throw busy();
      job={file,dest,waiters:new Set()};
      jobs.set(dest,job);
      job.expiry=setTimeout(()=>finish(job,busy()),15000);
    }
    if(job.waiters.size>=MAX_WAITERS)throw busy();
    clearTimeout(job.cancel);
    return new Promise((resolve,reject)=>{
      const waiter={warm,finish(error,result){
        response?.off('close',close);
        job.waiters.delete(waiter);
        if(error)reject(error);else resolve(result);
      }};
      function close(){
        waiter.finish(null,null);
        if(job.waiters.size)return;
        if(!active.has(job))return finish(job);
        // WebKit may drop a probe just before requesting the same song.
        // Allow the new range to join before stopping the abandoned work.
        job.cancel=setTimeout(()=>{
          jobs.delete(dest);
          job.child?.kill('SIGKILL');
        },350);
      }
      job.waiters.add(waiter);
      response?.once('close',close);
      pump();
    });
  };
}
module.exports={appleAudio};
