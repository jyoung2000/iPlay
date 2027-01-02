'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {crc32}=require('node:zlib');
const {once}=require('node:events');
const {randomUUID}=require('node:crypto');
const {promisify}=require('node:util');
const execFile=promisify(require('node:child_process').execFile);
const formats=new Map(Object.entries({webm:'matroska',mka:'matroska',ogg:'ogg',opus:'ogg',m4a:'mov',mp4:'mov',wav:'wav',flac:'flac',aac:'aac'}));
let active=0;

// Only trusted callers supply paths. Never treat a playlist label as a path.
// Convert at most one track per archive at a time and discard it after writing.
async function exportMp3(source,work,send,{ffmpeg='/usr/bin/ffmpeg',signal,downbeat=false}={}){
  signal?.throwIfAborted();
  const ext=path.extname(source).slice(1).toLowerCase();
  if(ext==='mp3')return send(source);
  if(!formats.has(ext))throw Object.assign(Error('Unsupported format'),{code:415});
  if(active>=2)throw Object.assign(Error('Busy'),{code:429});
  const temp=path.join(work,randomUUID()+'.mp3');
  active++;
  try{
    await execFile(ffmpeg,['-nostdin','-v','error','-protocol_whitelist','file',
      '-f',formats.get(ext),'-i',source,'-map','0:a:0','-vn','-map_metadata','-1',
      '-ac','2','-c:a','libmp3lame',...(downbeat ? ['-q:a','0'] : ['-b:a','192k']),'-threads','1','-f','mp3',temp],
      {timeout:90000,killSignal:'SIGKILL',windowsHide:true,signal});
    signal?.throwIfAborted();
    return await send(temp);
  }finally{
    active--;
    await fs.rm(temp,{force:true});
  }
}
function safeName(text){
  const cleaned=String(text||'').normalize().replace(/[\\/:*?"<>|\p{C}]+/gu,' ').replace(/\s+/g,' ').replace(/\.{2,}/g,'.').trim();
  let result='';
  for(const c of cleaned){
    if(Buffer.byteLength(result+c)>200)break;
    result+=c;
  }
  return result.trim().replace(/[. ]+$/,'')||'Track';
}

// MP3s are already compressed. Stream STORE entries with a trailing CRC so
// neither the browser nor the server needs a copy of the whole queue in RAM.
// Individual tracks fit in 32 bits. ZIP64 extends central directory offsets
// for queues crossing the 4 GiB boundary.
const max32=0xffffffff;
function fields(...pairs){
  const b=Buffer.alloc(pairs.reduce((n,p)=>n+p[0],0));
  let at=0;
  for(const [bytes,value] of pairs){
    if(bytes===8)b.writeBigUInt64LE(BigInt(value),at);
    else b.writeUIntLE(value,at,bytes);
    at+=bytes;
  }
  return b;
}
async function writeZip(out,tracks,convert){
  const abort=new AbortController(), {signal}=abort;
  const cancelled=()=>abort.abort();
  const failed=error=>abort.abort(error);
  out.on('error',failed);
  out.once('close',cancelled);
  const records=[],missing=[];
  let position=0,written=0;
  async function write(chunk){
    signal.throwIfAborted();
    if(out.destroyed)throw Error('Download closed');
    if(!out.write(chunk))await once(out,'drain',{signal});
    position+=chunk.length;
  }
  async function entry(filename,chunks,size){
    const name=Buffer.from(filename),offset=position;
    const extra=offset>=max32?fields([2,1],[2,8],[8,offset]):Buffer.alloc(0);
    const common=fields([2,extra.length?45:20],[2,0x808],[2,0],[2,0],[2,33]);
    await write(Buffer.concat([fields([4,0x04034b50]),common,Buffer.alloc(12),fields([2,name.length],[2,0]),name]));
    let crc=0,bytes=0;
    for await(const block of chunks){
      crc=crc32(block,crc);
      bytes+=block.length;
      await write(block);
    }
    if(bytes!==size)throw Error('File changed while exporting');
    const details=fields([4,crc],[4,size],[4,size]);
    await write(Buffer.concat([fields([4,0x08074b50]),details]));
    records.push(Buffer.concat([fields([4,0x02014b50],[2,45]),common,details,
      fields([2,name.length],[2,extra.length],[2,0],[2,0],[2,0],[4,0],[4,Math.min(max32,offset)]),name,extra]));
  }
  try{
    if(!tracks.length||tracks.length>10000)throw Error('Invalid queue length');
    const width=Math.max(2,String(tracks.length).length);
    for(const [i,track] of tracks.entries()){
      signal.throwIfAborted();
      const title=String(i+1).padStart(width,'0')+' - '+safeName(track.label);
      let started=false;
      try{
        await convert(track,async file=>{
          const input=await fs.open(file,'r');
          try{
            const stat=await input.stat();
            if(!stat.isFile()||stat.size<=0||stat.size>=max32||started)throw Error('Invalid file');
            started=true;
            await entry(title+'.mp3',input.createReadStream({autoClose:false}),stat.size);
            written++;
          }finally{await input.close()}
        },signal);
      }catch(error){
        if(started||signal.aborted||error.code===401||error.code===429)throw error;
      }
      if(!started)missing.push(title);
    }
    if(missing.length){
      const report=Buffer.from('These songs were unavailable or could not be converted.\r\n\r\n'+missing.join('\r\n')+'\r\n');
      await entry('Unavailable songs.txt',[report],report.length);
    }
    const start=position;
    for(const record of records)await write(record);
    const size=position-start,count=records.length;
    if(start>=max32){
      const end=position;
      await write(fields([4,0x06064b50],[8,44],[2,45],[2,45],[4,0],[4,0],[8,count],[8,count],[8,size],[8,start],
        [4,0x07064b50],[4,0],[8,end],[4,1]));
    }
    await write(fields([4,0x06054b50],[2,0],[2,0],[2,count],[2,count],[4,size],[4,Math.min(max32,start)],[2,0]));
    const finish=once(out,'finish',{signal});
    out.end();
    await finish;
    return {written,skipped:missing.length};
  }catch(error){
    if(!out.destroyed)out.destroy();
    throw error;
  }finally{
    out.off('error',failed);out.off('close',cancelled);
  }
}
module.exports={exportMp3,writeZip,safeName};
