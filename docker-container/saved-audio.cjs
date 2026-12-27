'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {hash}=require('./state.cjs');
const gb=1024**3;
const publicSource=url=>typeof url==='string'&&url.length<=500&&(
  /^https:\/\/(?:music\.|www\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url)||
  /^https:\/\/(?:www\.)?soundcloud\.com\/[\w-]+\/[\w-]+$/.test(url));
const savedPair=(key,url)=>typeof key==='string'&&key.length<=200&&!!key.trim()&&
  !/[\x00-\x1f\x7f]/.test(key)&&publicSource(url);

// Each worker owns a directory chosen by the authenticated server session.
// A guest who claims an account keeps that directory and the same saved files.
function savedAudio(db,root,limits){
  db.exec(`CREATE TABLE IF NOT EXISTS saved_audio(
      scope TEXT,url TEXT,ext TEXT,bytes INTEGER,PRIMARY KEY(scope,url)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS saved_tracks(
      scope TEXT,track TEXT,url TEXT,PRIMARY KEY(scope,track)) WITHOUT ROWID;`);
  const config=db.prepare("SELECT value FROM meta WHERE id='allow_saved'");
  const saveConfig=db.prepare("INSERT OR REPLACE INTO meta VALUES('allow_saved',?)");
  const allowed=()=>config.get()?.value==='on';
  const setAllowed=value=>{
    if(typeof value!=='boolean')throw Object.assign(Error('Invalid saved music setting'),{code:400});
    saveConfig.run(value?'on':'off');
  };
  const get=db.prepare('SELECT ext,bytes FROM saved_audio WHERE scope=? AND url=?');
  const add=db.prepare('INSERT OR REPLACE INTO saved_audio VALUES(?,?,?,?)');
  const register=db.prepare('INSERT OR REPLACE INTO saved_tracks VALUES(?,?,?)');
  const keys=db.prepare('SELECT track,url FROM saved_tracks WHERE scope=? LIMIT 5000');
  const usage=db.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes,count(*) AS files FROM saved_audio WHERE scope=?');
  const total=db.prepare('SELECT COALESCE(SUM(bytes),0) AS bytes FROM saved_audio');
  const shared=db.prepare('SELECT ext,size AS bytes FROM media WHERE id=?');
  const publish=db.prepare('INSERT OR REPLACE INTO media VALUES(?,?,?,NULL)');
  const scopeOf=dir=>hash(path.relative(root,dir));
  function status(){
    const current=limits();
    return {...current,allowSaved:allowed(),savedBytes:current.savedBytes+total.get().bytes};
  }
  function fits(bytes){
    const {savedGb,savedBytes}=status();
    return !savedGb||savedBytes+bytes<=savedGb*gb;
  }
  function forgetGuest(dir){
    const scope=scopeOf(dir);
    db.prepare('DELETE FROM saved_audio WHERE scope=?').run(scope);
    db.prepare('DELETE FROM saved_tracks WHERE scope=?').run(scope);
  }
  function attach(worker,dir){
    const scope=scopeOf(dir),main=dir===root;
    const folder=path.join(dir,main?'Inbox':'Saved');
    const original=worker.localFile,has=worker.hasLocal,urls=worker.knownUrls;
    const savedFile=url=>{
      if(!publicSource(url))return null;
      const row=main?shared.get(hash(url)):get.get(scope,url);
      if(!row)return null;
      const file=path.join(folder,hash(url)+'.'+row.ext);
      const stat=fs.lstatSync(file,{throwIfNoEntry:false});
      return stat?.isFile()&&stat.size>0&&stat.size===row.bytes?file:null;
    };
    worker.savedFile=savedFile;
    worker.localFile=url=>savedFile(url)||original(url);
    worker.hasLocal=url=>!!savedFile(url)||(has?has(url):!!original(url));
    worker.knownUrls=function*(){
      if(urls)yield* urls();
      for(const {url} of keys.all(scope))yield url;
    };
    worker.savedSources=(verify=false)=>{
      const checked=new Map(),sources=[];
      for(const {track,url} of keys.all(scope)){
        if(verify&&!checked.has(url))checked.set(url,!!savedFile(url));
        if(!verify||checked.get(url))sources.push([track,url]);
      }
      return sources;
    };
    worker.savedFull=()=>{
      const {files,bytes}=usage.get(scope);
      return files>=5000||bytes>=50*gb||!fits(1);
    };
    worker.retainSaved=(pairs,guest,sourceFor=original)=>{
      if(!Array.isArray(pairs)||pairs.length>100||pairs.some(entry=>!Array.isArray(entry)||entry.length!==2||
        !savedPair(entry[0],entry[1])))
        throw Object.assign(Error('Invalid saved tracks'),{code:400});
      const info=status();
      const cap=guest?gb:main?Infinity:50*gb;
      const used=usage.get(scope);
      let remaining=Math.min(cap-used.bytes,info.savedGb?info.savedGb*gb-info.savedBytes:Infinity);
      const saved=[],known=new Set(keys.all(scope).map(row=>row.track));
      let full=false;
      for(const [key,url] of pairs){
        if(!known.has(key)&&known.size>=5000){full=true;break}
        if(!savedFile(url)){
          if(used.files>=5000){full=true;break}
          // The source is selected by the server, either an existing queue
          // file or a complete phone upload staged by this request.
          const source=sourceFor(url);
          if(!source)continue;
          const ext=path.extname(source).slice(1).toLowerCase();
          const stat=fs.lstatSync(source,{throwIfNoEntry:false});
          if(!stat?.isFile()||!stat.size||stat.size>96*1024**2||!/^[a-z0-9]{2,5}$/.test(ext))continue;
          if(stat.size>remaining){full=true;continue}
          fs.mkdirSync(folder,{recursive:true,mode:0o700});
          const dest=path.join(folder,hash(url)+'.'+ext);
          try{fs.linkSync(source,dest)}
          catch(e){
            // Some pooled or network-backed volumes do not support hard links.
            if(['EXDEV','EPERM','ENOTSUP','EOPNOTSUPP'].includes(e.code))
              fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
            else if(e.code!=='EEXIST')throw e;
          }
          const savedStat=fs.lstatSync(dest);
          if(!savedStat.isFile()||savedStat.size!==stat.size)continue;
          if(main)publish.run(hash(url),ext,stat.size);
          else add.run(scope,url,ext,stat.size);
          used.files++;
          remaining-=stat.size;
        }
        register.run(scope,key,url);
        known.add(key);
        saved.push(key);
      }
      return {saved,full:full||remaining<=0||known.size>=5000};
    };
    // Never expose phone uploads to the shared discovery pool or main Inbox.
    // Reuse the saved-file index and both storage limits, including on retries.
    if(!main)worker.saveUpload=(key,url,tmp)=>worker.retainSaved([[key,url]],false,()=>tmp);
    return worker;
  }
  return {allowed,setAllowed,attach,forgetGuest,status,fits};
}
module.exports={savedAudio,publicSource,savedPair};
