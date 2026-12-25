'use strict';
const fs=require('node:fs'), path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const safe=name=>typeof name==='string' && /^[^./\\\x00-\x1f\x7f][^/\\\x00-\x1f\x7f]{0,95}$/u.test(name) && name.trim()===name && !name.endsWith('.');
const isDir=p=>fs.lstatSync(p,{throwIfNoEntry:false})?.isDirectory();
const create=p=>{if(!fs.existsSync(p))fs.mkdirSync(p,{mode:0o700});if(!isDir(p))throw Error('Invalid directory')};

// Only jPlay's cache is movable. Never expose the account database, tokens,
// work files, permanent music or the host's other shares to this browser.
function queueStorage(db,root,volume='/storage',env=process.env){
  const extra=path.join(root,'QueueStorage');
  create(extra);
  const read=key=>db.prepare('SELECT value FROM meta WHERE id=?').get(key)?.value;
  const write=(key,value)=>db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(key,value);
  db.exec('CREATE TABLE IF NOT EXISTS cache_paths(scope TEXT PRIMARY KEY,location TEXT NOT NULL)');
  const namespace=read('cache_namespace')||randomUUID();
  if(!read('cache_namespace'))write('cache_namespace',namespace);
  function resolve(visible){
    if(typeof visible!=='string'||visible.length>768)throw Error('Invalid folder');
    if(visible==='/data')return root;
    const mount=visible.split('/')[1];
    if(mount!=='storage'&&mount!=='data')throw Error('Invalid mount');
    let dir=mount==='storage'?volume:root;
    if(!isDir(dir))throw Error('Storage is not mounted');
    const parts=visible.split('/').slice(2);
    if(parts.length>12||(mount==='data'&&parts[0]!=='QueueStorage'))throw Error('Invalid folder');
    for(const part of parts){
      if(!safe(part))throw Error('Invalid folder');
      dir=path.join(dir,part);
      if(!isDir(dir))throw Error('No links or missing directories');
    }
    return dir;
  }
  const mounted=()=>['/data',...(isDir(volume)?['/storage']:[])];
  let active=read('queue_location')||'/data';
  let pendingUnavailable=false;
  let pending=read('queue_next')||null;
  if(pending){
    try{
      fs.accessSync(resolve(pending),fs.constants.W_OK);
      write('queue_location',pending);
      active=pending;pending=null;write('queue_next','');
    }catch{ pendingUnavailable=true; /* The old mount is still authoritative. Leave the request visible for retry. */ }
  }
  function hostPath(v){
    return v.startsWith('/storage')?(env.JPLAY_QUEUE_HOST||'/storage')+v.slice(8):
      (env.JPLAY_DATA_HOST||'/data')+v.slice(5);
  }
  const current=db.prepare('SELECT location FROM cache_paths WHERE scope=?');
  const record=db.prepare('INSERT OR REPLACE INTO cache_paths VALUES(?,?)');
  const identity=dir=>{
    const scope=path.relative(root,dir).split(path.sep).join('/');
    if(scope && !/^(DiscoveryPool|Guests\/[\w-]+|Accounts\/[\w-]+\/Audio)$/.test(scope))throw Error('Invalid scope');
    return scope;
  };
  function cachePath(scope,v,make=false){
    const base=resolve(v);
    if(v==='/data')return path.join(root,scope,'Cache');
    const parent=path.join(base,'.jplay-'+namespace);
    if(make)create(parent);
    if(fs.lstatSync(parent,{throwIfNoEntry:false})&&!isDir(parent))throw Error('Invalid cache root');
    return path.join(parent,createHash('sha256').update(scope).digest('hex'));
  }
  function cacheFor(dir){
    const scope=identity(dir), previous=current.get(scope)?.location||'/data';
    const old=cachePath(scope,previous);
    if(fs.lstatSync(old,{throwIfNoEntry:false})&&!isDir(old))throw Error('Invalid cache');
    if(active===previous){record.run(scope,active);return old}
    // Only called before a downloader opens this library on a fresh boot.
    // Directory renames are atomic on one filesystem. Across mounts copy into
    // a hidden sibling, then publish the complete index with its audio.
    try{
      const next=cachePath(scope,active,true);
      // A restart between an atomic rename and the ledger write leaves the
      // old folder absent or empty. Recover only our namespaced destination.
      if(isDir(next) && (!isDir(old) || !fs.readdirSync(old).length) &&
        fs.lstatSync(path.join(next,'index.json'),{throwIfNoEntry:false})?.isFile()){
        record.run(scope,active);
        return next;
      }
      if(isDir(next) && !fs.readdirSync(next).length)fs.rmdirSync(next);
      if(fs.lstatSync(next,{throwIfNoEntry:false}))throw Error('Destination already occupied');
      if(isDir(old)){
        const files=fs.readdirSync(old,{withFileTypes:true});
        if(files.some(f=>!f.isFile()||!/^([a-f0-9-]{36}\.[a-z0-9]{2,5}|index\.json(\.tmp)?)$/.test(f.name)))
          throw Error('Unexpected cache entry');
        try{fs.renameSync(old,next)}
        catch(e){
          if(e.code!=='EXDEV')throw e;
          const stage=next+'.copy-'+randomUUID();
          create(stage);
          try{
            for(const f of files){
              const src=path.join(old,f.name), dest=path.join(stage,f.name);
              fs.copyFileSync(src,dest,fs.constants.COPYFILE_EXCL);
              if(fs.statSync(src).size!==fs.statSync(dest).size)throw Error('Incomplete transfer');
            }
            fs.renameSync(stage,next);
          }catch(error){fs.rmSync(stage,{recursive:true,force:true});throw error}
          record.run(scope,active);
          for(const f of files)fs.unlinkSync(path.join(old,f.name));
          fs.rmdirSync(old);
        }
      }
      record.run(scope,active);
      return next;
    }catch{
      // If another mount has gone away, keep serving the authoritative cache.
      const saved=current.get(scope)?.location||previous;
      record.run(scope,saved);
      console.warn('Queue location change incomplete. Retaining existing cache for this library.');
      return cachePath(scope,saved);
    }
  }
  function forget(dir){
    const scope=identity(dir),v=current.get(scope)?.location;
    if(v&&v!=='/data'){
      const cache=cachePath(scope,v);
      if(isDir(cache))fs.rmSync(cache,{recursive:true,force:true});
    }
    db.prepare('DELETE FROM cache_paths WHERE scope=?').run(scope);
  }
  // Seed the in-memory allocator once at startup, including libraries that
  // have not reopened a worker since the last restart.
  function indexedUsage(){
    const usage=new Map();
    let incomplete=0;
    for(const {scope,location} of db.prepare('SELECT scope,location FROM cache_paths').all()){
      if(location!==active)incomplete++;
      try{
        const dir=cachePath(scope,location);
        if(!isDir(dir))continue;
        const index=path.join(dir,'index.json');
        if(!fs.lstatSync(index,{throwIfNoEntry:false})?.isFile())continue;
        let bytes=0;
        for(const item of Object.values(JSON.parse(fs.readFileSync(index,'utf8'))))
          if(Number.isSafeInteger(item?.bytes)&&item.bytes>0)bytes+=item.bytes;
        if(bytes)usage.set(scope,bytes);
      }catch{ /* A newly created cache may not have an index yet. */ }
    }
    return {usage,incomplete};
  }
  function stats(){
    const {usage,incomplete}=indexedUsage();
    const queueBytes=[...usage.values()].reduce((sum,bytes)=>sum+bytes,0);
    const s=fs.statfsSync(resolve(active));
    return {total:s.blocks*s.bsize,free:s.bavail*s.bsize,used:(s.blocks-s.bfree)*s.bsize,queueBytes,incomplete};
  }
  function handle(input){
    let v=input.path??active;
    if(!['list','mkdir','select'].includes(input.op)||v==='/'&&input.op!=='list')throw Error('Invalid action');
    const dir=v==='/'?null:resolve(v);
    if(input.op==='mkdir'){
      if(!safe(input.name))throw Error('Invalid name');
      v=(v==='/data'?'/data/QueueStorage':v)+'/'+input.name;
      if(v.length>768||v.split('/').length>14)throw Error('Folder too deep');
      fs.mkdirSync(path.join(dir===root?extra:dir,input.name),{mode:0o700});
      return handle({op:'list',path:v});
    }
    if(input.op==='select'){
      fs.accessSync(dir,fs.constants.W_OK);
      const next=v===active?null:v;
      write('queue_next',next||'');pending=next;pendingUnavailable=false;
    }
    const children=v==='/'?mounted():v==='/data'?['/data/QueueStorage']:
      fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory()&&safe(d.name)).map(d=>v+'/'+d.name).sort();
    return {ok:true,active,pending,pendingUnavailable,hostPath:hostPath(active),path:v,parent:v==='/'?null:path.posix.dirname(v),
      folders:children.map(p=>({path:p,name:path.posix.basename(p)})),...stats()};
  }
  return {handle,cacheFor,forget,identity,indexedUsage};
}
module.exports={queueStorage};
