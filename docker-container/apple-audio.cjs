'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);

// Safari cannot decode every provider's WebM/Opus recording. Convert only an
// authorized local file. Cache a bounded number of seekable fast-start copies.
function appleAudio(dir){
  const active=new Map();
  fs.mkdirSync(dir,{recursive:true});
  function prune(){
    const files=fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.m4a$/.test(n))
      .map(n=>path.join(dir,n)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
    for(const file of files.slice(12))fs.rmSync(file,{force:true});
  }
  return async function compatible(file){
    if(!file||!/\.(webm|ogg|oga|opus|mka)$/i.test(file))return file;
    const stat=fs.statSync(file);
    const id=createHash('sha256').update(JSON.stringify([file,stat.size,stat.mtimeMs])).digest('hex');
    const dest=path.join(dir,id+'.m4a');
    if(fs.existsSync(dest))return dest;
    if(active.has(id))return active.get(id);
    if(active.size>=2)throw Object.assign(Error('Busy'),{code:429});
    const tmp=dest+'.part';
    const pending=run('/usr/bin/ffmpeg',['-v','error','-nostdin','-y','-protocol_whitelist','file,pipe',
      '-f',/\.(ogg|oga|opus)$/i.test(file)?'ogg':'matroska','-i',file,'-map','0:a:0','-vn','-map_metadata','-1',
      '-ac','2','-c:a','aac','-b:a','160k','-threads','1','-movflags','+faststart','-f','ipod',tmp],
      {timeout:75000,maxBuffer:32000}).then(()=>{
        fs.renameSync(tmp,dest);prune();return dest;
      }).finally(()=>{active.delete(id);fs.rmSync(tmp,{force:true})});
    active.set(id,pending);
    return pending;
  };
}
module.exports={appleAudio};
