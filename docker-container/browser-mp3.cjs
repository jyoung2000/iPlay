'use strict';
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const formats=new Map(Object.entries({webm:'matroska',mka:'matroska',ogg:'ogg',opus:'ogg',m4a:'mov',wav:'wav',flac:'flac',aac:'aac'}));
let active=0;

// Only consume a file already resolved in this session's local library.
async function exportMp3(source,work,send){
  const ext=path.extname(source).slice(1).toLowerCase();
  if(ext==='mp3')return send(source);
  if(!formats.has(ext))throw Object.assign(Error('Unsupported format'),{code:415});
  if(active>=2)throw Object.assign(Error('Busy'),{code:429});
  const temp=path.join(work,randomUUID()+'.mp3');
  active++;
  try{
    await promisify(execFile)('/usr/bin/ffmpeg',['-nostdin','-v','error','-protocol_whitelist','file',
      '-f',formats.get(ext),'-i',source,'-map','0:a:0','-vn','-map_metadata','-1',
      '-ac','2','-c:a','libmp3lame','-b:a','192k','-threads','1','-f','mp3',temp],
      {timeout:90000,killSignal:'SIGKILL'});
    await send(temp);
  }finally{
    active--;
    await fs.rm(temp,{force:true});
  }
}
module.exports={exportMp3};
