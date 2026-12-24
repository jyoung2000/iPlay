'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {promisify}=require('node:util');
const {execFile}=require('node:child_process');
const {pipeline}=require('node:stream/promises');

// One continuous native player for a bounded queue. The browser supplies a
// rendezvous ID, never a filesystem path. A session is scoped to its cookie
// and every segment is checked against the current library again on read.
const formats={mp3:'mp3',m4a:'mov',mp4:'mov',aac:'aac',opus:'ogg',ogg:'ogg',oga:'ogg',
  webm:'matroska',mka:'matroska',wav:'wav',flac:'flac'};
const maxSeconds=1800,maxTrackBytes=48*1024*1024,maxBytes=1024*1024*1024;
const failure=code=>Object.assign(Error('Queue audio unavailable'),{code});
const sessionName=/^hls-[a-f0-9]{32}$/;
function identity(owner,id){
  if(typeof owner!=='string'||!owner||typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))throw failure(400);
  return owner+':'+id;
}
function source(url,locate){
  const file=locate(url);
  if(typeof file!=='string'||!path.isAbsolute(file))throw failure(404);
  const format=formats[path.extname(file).slice(1).toLowerCase()];
  if(typeof format!=='string')throw failure(415);
  let stat;
  try{stat=fs.lstatSync(file,{throwIfNoEntry:false})}catch{throw failure(404)}
  if(!stat?.isFile()||!stat.size)throw failure(404);
  return {url,file,format,stamp:[stat.dev,stat.ino,stat.size,stat.mtimeMs].join(':')};
}
function same(a,b){
  return !!b&&a.url===b.url&&a.file===b.file&&a.stamp===b.stamp;
}
function playlist(s){
  const rows=['#EXTM3U','#EXT-X-VERSION:6','#EXT-X-TARGETDURATION:5','#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:EVENT','#EXT-X-START:TIME-OFFSET=0,PRECISE=YES'];
  (s.prefix?[s.prefix]:s.tracks).forEach((track,n)=>{
    if(n)rows.push('#EXT-X-DISCONTINUITY');
    for(const part of track.parts)rows.push('#EXTINF:'+part.duration+',',part.name);
  });
  if(s.tracks.length===s.sources.length||s.error)rows.push('#EXT-X-ENDLIST');
  return rows.join('\n')+'\n';
}
function readTrack(dir,n,index,previous,partial=false){
  const lines=fs.readFileSync(index,'utf8').split(/\r?\n/);
  if(!partial&&!lines.includes('#EXT-X-ENDLIST'))throw failure(422);
  const parts=[];
  let duration=0,bytes=0;
  for(let i=0;i<lines.length;i++){
    if(!lines[i].startsWith('#EXTINF:'))continue;
    const length=Number(lines[i].slice(8).split(',')[0]),name=n+'-'+parts.length+'.ts';
    if(!(length>0&&length<=5)||lines[++i]!==name)throw failure(422);
    const info=fs.lstatSync(path.join(dir,name));
    if(!info.isFile()||!info.size)throw failure(422);
    const old=previous?.parts[parts.length];
    if(old&&(old.duration!==length||old.size!==info.size))throw failure(422);
    parts.push({name,duration:length,size:info.size});
    duration+=length;bytes+=info.size;
  }
  if(!parts.length||parts.length<(previous?.parts.length||0)||duration>maxSeconds||bytes>maxTrackBytes)throw failure(422);
  return {duration,parts,bytes};
}

function appleQueue(root,{encode=promisify(execFile),now=Date.now}={}){
  const sessions=new Map(),waiting=new Set(),jobs=[];
  let active=0,used=0,closed=false;
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  // These are ephemeral files only. Restarting invalidates their grants.
  for(const name of fs.readdirSync(root))if(sessionName.test(name))
    fs.rmSync(path.join(root,name),{recursive:true,force:true});
  function clean(s){
    try{fs.rmSync(s.dir,{recursive:true,force:true})}catch{ /* Retry on restart. */ }
  }
  function remove(s){
    sessions.delete(s.key);
    const queued=jobs.indexOf(s);
    if(queued!==-1)jobs.splice(queued,1);
    used-=s.bytes;
    s.expired=true;
    clearTimeout(s.poll);
    s.child?.kill('SIGKILL');
    if(!s.child)clean(s);
    s.finish?.();
  }
  function sweep(){
    for(const s of sessions.values())if(now()-s.touched>=15*60*1000)remove(s);
  }
  const timer=setInterval(sweep,60000);
  timer.unref();
  // FFmpeg atomically renames each finished segment before publishing its
  // playlist. Give Safari six complete segments while the first song is still
  // encoding. Only the final validated track belongs in timeline.json.
  function preview(s,index){
    if(s.expired)return;
    try{
      const prefix=readTrack(s.dir,0,index,s.prefix,true);
      if(prefix.parts.length>=6){
        s.prefix=prefix;
        s.ready();
      }
    }catch{ /* No complete snapshot yet. Validate strictly when FFmpeg exits. */ }
    s.poll=setTimeout(()=>preview(s,index),s.prefix?2000:150);
  }
  async function convert(s){
    const n=s.tracks.length, input=s.sources[n],index=path.join(s.dir,n+'.m3u8');
    const task=encode('/usr/bin/ffmpeg',['-v','error','-nostdin','-y','-filter_threads','1',
      '-protocol_whitelist','file','-threads','1','-f',input.format,'-i',input.file,
      '-map','0:a:0','-vn','-sn','-dn','-map_metadata','-1','-t',String(maxSeconds+1),
      '-ar','48000','-ac','2','-c:a','aac','-b:a','160k','-threads','1','-f','hls',
      '-hls_time','4','-hls_list_size','0','-hls_segment_type','mpegts','-hls_flags','temp_file',
      '-hls_segment_filename',path.join(s.dir,n+'-%d.ts'),index],
      {timeout:75000,killSignal:'SIGKILL',maxBuffer:32000});
    s.child=task.child;
    if(n===0)s.poll=setTimeout(()=>preview(s,index),150);
    try{await task}finally{clearTimeout(s.poll)}
    if(s.expired)return;
    const track=readTrack(s.dir,n,index,s.prefix);
    s.prefix=null;
    s.tracks.push(track);
    used+=track.bytes;s.bytes+=track.bytes;
  }
  function pump(){
    while(!closed&&active<2&&jobs.length){
      const s=jobs.shift();
      if(s.expired)continue;
      if(used+(active+1)*maxTrackBytes>maxBytes){s.error=429;s.finish();continue}
      active++;
      convert(s).catch(()=>{
        if(s.expired)return;
        s.error=422;s.prefix=null;
        // Discard partial output only, keeping the playable prefix intact.
        try{
          for(const name of fs.readdirSync(s.dir))
            if(name.startsWith(s.tracks.length+'-'))fs.rmSync(path.join(s.dir,name),{force:true});
        }catch{ /* Retried at session expiry. */ }
      }).finally(()=>{
        active--;s.child=null;s.finish();
        if(s.expired)clean(s);
        else if(s.lookahead&&!s.error)prepareNext(s,s.lookahead);
        s.lookahead=null;
        pump();
      });
    }
  }
  function prepare(s){
    if(s.pending||s.error||s.expired||s.tracks.length===s.sources.length)return;
    s.pending=new Promise(resolve=>{s.finish=()=>{s.pending=null;s.ready();resolve()}});
    jobs.push(s);pump();
  }
  function prepareNext(s,locate){
    const next=s.sources[s.tracks.length];
    if(!next)return;
    try{
      if(!same(next,source(next.url,locate)))throw failure(404);
      prepare(s);
    }catch{s.error=404}
  }
  async function register(owner,id,urls,locate,{allowPrefix=false}={}){
    const key=identity(owner,id);
    if(closed)throw failure(503);
    if(!Array.isArray(urls)||urls.length<1||urls.length>24||
      urls.some(u=>typeof u!=='string'||!u||u.length>2048))throw failure(400);
    sweep();
    let s=sessions.get(key);
    // A tail entry can expire between rendering the queue and tapping Play.
    // Keep the uninterrupted, authorized prefix. Never cross a missing song,
    // change an existing grant or mask a missing first track.
    const sources=[];
    for(const url of urls){
      try{sources.push(source(url,locate))}
      catch(e){
        if(!allowPrefix||s||sources.length<2||![404,415].includes(e.code))throw e;
        break;
      }
    }
    if(s){
      // A published EVENT playlist is append-only. A running conversion is
      // also pinned so its segment numbers cannot switch to another song.
      const fixed=s.tracks.length+(s.pending?1:0);
      if(s.error||s.sources.slice(0,fixed).some((row,i)=>!same(row,sources[i]))||
          (s.tracks.length===s.sources.length&&sources.length!==s.sources.length))throw failure(409);
      s.sources=sources;s.touched=now();
    }else{
      const own=[...sessions.values()].filter(q=>q.owner===owner).sort((a,b)=>a.touched-b.touched);
      if(own.length>=2)remove(own[0]);
      if(sessions.size>=12)throw failure(429);
      const dir=path.join(root,'hls-'+randomBytes(16).toString('hex'));
      try{fs.mkdirSync(dir,{mode:0o700})}catch{throw failure(507)}
      s={owner,key,dir,sources,tracks:[],touched:now(),bytes:0,readers:0};
      s.initial=new Promise(resolve=>{s.ready=resolve});
      sessions.set(key,s);
      prepare(s);
      for(const w of waiting)if(w.key===key)w.finish(s);
    }
    return {prepared:s.tracks.length,count:sources.length};
  }
  function rendezvous(key,res){
    if(waiting.size>=32)throw failure(429);
    return new Promise(resolve=>{
      const entry={key,finish:s=>{
        waiting.delete(entry);clearTimeout(timeout);res.off('close',cancel);resolve(s);
      }};
      const cancel=()=>entry.finish();
      const timeout=setTimeout(cancel,4000);
      waiting.add(entry);res.once('close',cancel);
    });
  }
  async function serve(owner,id,file,locate,req,res,{sharedOnly=false}={}){
    const key=identity(owner,id);
    if(closed)throw failure(503);
    if(!['GET','HEAD'].includes(req.method))throw failure(405);
    const segment=/^(\d{1,2})-(\d{1,4})\.ts$/.exec(file);
    if(!segment&&file!=='queue.m3u8'&&file!=='timeline.json')throw failure(404);
    sweep();
    const s=sessions.get(key)||(!segment&&await rendezvous(key,res));
    if(!s||s.expired)throw failure(404);
    s.touched=now();
    res.setHeader('Cache-Control','private, no-store');
    if(!segment){
      const manifest=file==='queue.m3u8';
      if(!s.tracks.length&&s.pending&&!(manifest&&s.prefix)){
        if(s.readers>=16)throw failure(429);
        s.readers++;
        let timeout;
        try{
          await Promise.race([manifest?s.initial:s.pending,new Promise((_,reject)=>{
            timeout=setTimeout(()=>reject(failure(503)),20000);
          })]);
        }finally{s.readers--;clearTimeout(timeout)}
      }
      if(res.destroyed)return;
      if(s.expired||(!s.tracks.length&&!(manifest&&s.prefix)))throw failure(s.error||404);
      // A guest media pass is narrower than the cookie used to register
      // the queue. Recheck every published entry after waiting for encoding.
      if(sharedOnly){
        for(const row of s.sources.slice(0,Math.max(1,s.tracks.length))){
          if(!same(row,source(row.url,locate)))throw failure(404);
        }
      }
      const text=manifest?playlist(s):JSON.stringify({durations:s.tracks.map(t=>t.duration)});
      res.writeHead(200,{'Content-Type':file==='queue.m3u8'?'application/vnd.apple.mpegurl':'application/json',
        'Content-Length':Buffer.byteLength(text)});
      return res.end(req.method==='HEAD'?undefined:text);
    }
    const n=Number(segment[1]),track=n===0&&s.prefix?s.prefix:s.tracks[n];
    const part=track?.parts[Number(segment[2])],input=s.sources[n];
    if(!part||part.name!==file||!same(input,source(input.url,locate)))throw failure(404);
    let start=0,end=part.size-1;
    const range=req.headers.range;
    if(range){
      const m=/^bytes=(\d*)-(\d*)$/.exec(range);
      if(!m||(!m[1]&&!m[2]))throw failure(416);
      start=m[1]?Number(m[1]):Math.max(0,part.size-Number(m[2]));
      if(m[1]&&m[2])end=Math.min(end,Number(m[2]));
      if(start>end){res.setHeader('Content-Range','bytes */'+part.size);throw failure(416)}
      res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+part.size);
    }
    // One song of lookahead only. Polling a manifest never starts the rest.
    if(req.method==='GET'&&s.sources[n+1]&&!s.error){
      if(s.prefix)s.lookahead=locate;
      else if(n+1===s.tracks.length&&!s.pending)prepareNext(s,locate);
    }
    res.writeHead(range?206:200,{'Content-Type':'video/mp2t','Accept-Ranges':'bytes','Content-Length':end-start+1});
    if(req.method==='HEAD')return res.end();
    await pipeline(fs.createReadStream(path.join(s.dir,file),{start,end}),res);
  }
  function shutdown(){
    closed=true;clearInterval(timer);
    for(const w of waiting)w.finish();
    for(const s of sessions.values())remove(s);
  }
  return {register,serve,shutdown};
}
module.exports={appleQueue};
