'use strict';
const {imageType,syncPhoto}=require('./profile-icon.cjs');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {randomUUID,createHash}=require('node:crypto');
const {State,hash}=require('./state.cjs');
const queueWatch=require('./queue-watch.cjs');
const {librarySaving,setLibrarySaving}=require('./library-saving.cjs');
const {savedPair,publicSource}=require('./saved-audio.cjs');
const {queueSources,heldWatchAlias,carplayQueue,queueProbe}=require('./queue-sources.cjs');
const {createDownloads,urlAllowedFor,downbeatLink}=require('./downloads.cjs');
const bridge=require('./bridge.cjs');
const {securityHeaders,allowedHost,publicLookup,publicDownloads,toolEnv}=require('./access.cjs');
const {serverMusicSearch}=require('./catalog-health.cjs');
const catalogRequest=require('./catalog-pool.cjs').catalogPool(
  (input,signal)=>serverMusicSearch.request(input,()=>bridge.request(JSON.stringify(input),signal,publicLookup)));
const root='/data', web=path.resolve(__dirname,'web');
const state=new State(root),db=state.db;
const accounts=require('./accounts.cjs').accounts(state,root);
const playlistLinks=require('./playlist-links.cjs').playlistLinks(db);
const tunnel=require('./tunnel.cjs').verifiedTunnel({enabled:process.env.JPLAY_VERIFY_TUNNEL==='1'});
const lookup=require('./city.cjs').cityDatabase();
const usage=require('./account-usage.cjs').accountUsage(db,{tunnel,lookup});
const listening=require('./listening-status.cjs').listeningStatus(db);
const admin=require('./admin.cjs').admin(state);
const youtube=require('./youtube-library.cjs').youtubeLibrary(db,root,undefined,Date.now,
  event=>console.info('JPLAY_YOUTUBE '+JSON.stringify(event)));
// A sync code grants access to a library, never to the owner's, phone's,
// or another browser's private Google collection. Remove the paired grant
// on every revocation path, including expiry, code rotation and unlink.
db.exec(`CREATE TRIGGER IF NOT EXISTS drop_youtube_native AFTER DELETE ON devices WHEN OLD.kind IN ('phone','android')
  BEGIN DELETE FROM youtube_credentials WHERE id='phone:'||OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS drop_youtube_viewer AFTER DELETE ON devices WHEN OLD.kind='viewer'
  BEGIN DELETE FROM youtube_credentials WHERE id='viewer:'||OLD.id; END;`);
// Only password logins share provider consent. Pairing codes grant library sync only.
const signedPhone=db.prepare('SELECT 1 FROM owner_phones WHERE device=?');
const ownerSession=(kind,session)=>kind==='account'||(kind==='phone'&&!!signedPhone.get(session));
const liveOwner=db.prepare('SELECT 1 FROM accounts WHERE id=? AND disabled=0');
function googleGrant(kind,session,account){
  if(account&&ownerSession(kind,session))return account;
  if(kind==='phone'||kind==='android')return 'phone:'+session;
  if(kind==='viewer'&&account)return 'viewer:'+session;

}
const googleSession=db.prepare(`SELECT d.kind,u.id FROM devices d LEFT JOIN account_sessions a ON d.id=a.device
  LEFT JOIN accounts u ON a.account=u.id WHERE d.id=? AND (d.kind='android' OR u.disabled=0)`);
function validGoogleSession(session,id,serverConsent){
  if(serverConsent)return admin.hasDevice(session);
  const grant=googleSession.get(session);
  return !!id&&googleGrant(grant?.kind,session,grant?.id)===id;
}
function validYoutubeSession(session,id,serverConsent){
  if(typeof id==='string'&&id.startsWith('ytcat:')){
    const accountId=id.slice(6);
    if(!admin.hasDevice(session))return false;
    return !!accounts.youtubeAccounts.snapshot('catalog').accounts.find(a=>a.id===accountId);
  }
  if(validGoogleSession(session,id,serverConsent))return true;
  const grant=googleSession.get(session);
  const m=/^yt(?:phone)?:([\w-]{43}):([\w-]{8,64})$/.exec(id||'');
  if(!grant||!m||m[1]!==grant.id)return false;
  return !!accounts.youtubeAccounts.snapshot(grant.id).accounts.find(a=>a.id===m[2]);
}
function youtubeGrantFor(user,device,accountId,session){
  if(!user||!accountId||!accounts.youtubeAccounts.snapshot(user.id).accounts.find(a=>a.id===accountId))return null;
  if(device==='viewer')return null;
  return (ownerSession(device,session)?'yt:':'ytphone:')+user.id+':'+accountId;
}
const {musicWatch,phoneListens}=require('./youtube-watch.cjs');
const musicWatcher=musicWatch({db,youtube,
  valid(row){
    if(row.session===''&&row.owner&&liveOwner.get(row.owner)){
      return row.grantId===row.owner||accounts.youtubeAccounts.snapshot(row.owner).accounts.some(
        a=>row.grantId==='yt:'+row.owner+':'+a.id);
    }
    const device=googleSession.get(row.session);
    if(!device||(device.id||'')!==row.owner||!validYoutubeSession(row.session,row.grantId,false))return false;
    // The active playback account can change independently of saved watches.
    // validYoutubeSession above still requires a live grant and account membership.
    return true;
  },
  library:(row,fn)=>row.owner?accounts.library({id:row.owner},fn):fn(state),
});
const spotify=require('./spotify-library.cjs').spotifyLibrary({db,root,
  valid:row=>!!row.owner&&(row.session===''?!!liveOwner.get(row.owner):googleSession.get(row.session)?.id===row.owner),
  library:(row,fn)=>accounts.library({id:row.owner},fn),
});
// Preserve watches created by authenticated owners before the session split.
// Never convert a ticket, sync-code viewer or old phone grant into owner consent.
for(const table of ['music_watch','spotify_links']){
  db.exec(`UPDATE ${table} SET session='' WHERE EXISTS (
    SELECT 1 FROM devices d JOIN account_sessions a ON a.device=d.id
    WHERE d.kind='account' AND a.account=${table}.owner AND d.id=${table}.session)`);
}
function youtubeAccountsView(user){
  const snap=accounts.youtubeAccounts.snapshot(user.id);
  return {...snap,accounts:snap.accounts.map(a=>{
    const status=youtube.account('status','yt:'+user.id+':'+a.id,'','');
    const phone=youtube.account('status','ytphone:'+user.id+':'+a.id,'','');
    return {...a,connected:status.connected||phone.connected,oauthEnabled:status.enabled};
  })};
}
const googleCookie=(res,binding,secure)=>res.setHeader('Set-Cookie','jpyt='+binding+
  '; Path=/hub/youtube/return; Max-Age='+(binding?'600':'0')+'; HttpOnly; SameSite=Lax'+(secure?'; Secure':''));
const compressCache=require('./cache-compression.cjs').createCacheCompressor(()=>background.compression());
const preloadLog=require('./preload-log.cjs').createPreloadLog(db,(...args)=>userLog.preload(...args));
const {retrySource}=require('./preload-log.cjs');
const radio=require('./radio-service.cjs').radioService(require('./radio.cjs'));
const {accountScope,guestScope}=preloadLog;
const userLog=require('./user-log.cjs').createUserLog(db,accountScope);
const diagnosticApi=require('./diagnostics-mcp.cjs');
const diagnosticClients=diagnosticApi.monitor(db,preloadLog);
const network=require('./network.cjs').networkGate(process.env.JPLAY_TRAFFIC_DIR,
  paused=>preloadLog.event(paused?'paused':'resumed','Shared',{reason:'Adaptive network'}));
const exportsQueue=require('./queue-export.cjs').queueExports(path.join(root,'Work'));
const searches=require('./discovery.cjs').mobileSearches({gate:network.gate,youtube});
const join=(...parts)=>path.join(root,...parts);
const appleSessions=require('./apple-queue.cjs').appleQueue(join('AppleQueue'));
const compatible=require('./apple-audio.cjs').appleAudio(join('AppleAudio'));
const storage=require('./queue-storage.cjs').queueStorage(db,root);
const queueBudget=require('./queue-budget.cjs').queueBudget(storage.indexedUsage().usage);
const adoptedCache=db.prepare('SELECT directory FROM account_cache WHERE account=?');
const savedAudio=require('./saved-audio.cjs').savedAudio(db,root,()=>background.status());
for(const dir of ['Music','Inbox','Work','Cache'])fs.mkdirSync(join(dir),{recursive:true});
function downloader(dir,scope='Shared',onEvent){
  let probe;
  const options={
    youtubeBackoff,queueBudget:queueBudget.open(storage.identity(dir)),
    toolsDir:'/tools',ytdlp:()=>'/opt/tools/bin/yt-dlp',saveDir:path.join(dir,'Music'),libraryDir:dir,
    cacheRetryAt:url=>preloadLog.retryAt(options.cacheScope,url),cacheIdentity:retrySource,
    cacheScope:scope,compressCache,retainQueue:true,onCacheEvent:(action,details)=>{
      probe?.invalidate(action,details?.url);
      preloadLog.event(action,options.cacheScope,details);
      // Direct browser jobs are not part of the linked scheduler's job
      // list. Wake that library's source watchers on actual disk changes.
      if(['cached','missing','evicted','cleared'].includes(action))
        queueWatch.refresh(scope==='Shared'?state.library:options.cacheLibrary);
      onEvent?.(action,details);
    },
    network,streams:true,downloading:url=>stream().downloading(url),onJobEvent:()=>background.schedule(),
    tempRoot:path.join(dir,'Work'),cacheDir:storage.cacheFor(dir),spawnImpl:spawnTool,
  };
  const worker=createDownloads(options);
  worker.cacheRetryAt=options.cacheRetryAt;
  worker.setCacheScope=next=>{options.cacheScope=next};
  worker.watchSources=library=>{options.cacheLibrary=library};
  savedAudio.attach(worker,dir);
  probe=worker.queueProbe=queueProbe(worker.hasLocal);
  return worker;
}
// STREAM-DL-001: Docker can play a chosen song from its source while yt-dlp downloads it, so
// playback starts in seconds instead of waiting for the full file.
const {createStreams,createYoutubeBackoff}=require('./streams.cjs');
const youtubeBackoff=createYoutubeBackoff(Date.now,path.join(root,'youtube-pause.json'));
const {createHls}=require('./hls.cjs');
let streams=null,hls=null;
function spawnTool(exe,args,options){
  if(exe.endsWith('yt-dlp')){
    const pos=args.indexOf('--max-filesize');
    if(pos>=0)args[pos+1]='96M';else args.unshift('--max-filesize','96M');
    args.unshift('--js-runtimes','node','--playlist-end','1','--socket-timeout','15','--retries','2','--concurrent-fragments','8');
  }
  return require('node:child_process').spawn(exe,args,{...options,env:toolEnv(),detached:true});
}
const plainSpawn=(exe,args,options)=>require('node:child_process').spawn(exe,args,{...options,env:toolEnv(),detached:true});
const fallback=process.env.JPLAY_HOSTED_FALLBACK==='1'?require('./jplay-fallback.cjs').createFallback():null;
const publicResolver=fs.existsSync('/opt/tools/bin/python3') && fs.existsSync(path.join(__dirname,'resolve-public.py'))
  ? require('./public-resolver.cjs').resolverPool() : null;
const stream=()=>streams||=createStreams({publicResolver,youtubeBackoff,toolsDir:'/tools',ytdlp:()=>'/opt/tools/bin/yt-dlp',spawnImpl:plainSpawn});
const hlsAudio=()=>hls||=createHls({toolsDir:'/tools',ytdlp:()=>'/opt/tools/bin/yt-dlp',spawnImpl:plainSpawn});
async function pipeResponse(res,r){
  const headers={};r.headers.forEach((v,k)=>{headers[k]=v});
  res.writeHead(r.status,headers);
  if(!r.body){res.end();return}
  const reader=r.body.getReader();
  try{for(;;){const {done,value}=await reader.read();if(done)break;if(!res.write(value))await new Promise(ok=>res.once('drain',ok));}}
  finally{res.end()}
}
const dl=downloader(root);
const discoveryStorage=require('./discovery-storage.cjs').discoveryStorage(db,
  onEvent=>downloader(join('DiscoveryPool'),'Discovery pool',onEvent),()=>background.cacheLimit(),
  process.env.JPLAY_FAST_SETUP_122==='1');
const guestStart=require('./guest-start.cjs').guestStart(db,owner=>owner?personalWorker(null,owner).dl:dl);
const guestMedia=require('./guest-media.cjs').guestMedia(db,guestStart);
function storageStatus(snapshot=queueBudget.snapshot()){
  return {...savedAudio.status(),...discoveryStorage.config(),...guestStart.status(),
    queueBytes:snapshot.queueBytes,queueShares:snapshot.queueShares};
}
const guests=new Map();
network.onResume(()=>{dl.pump();discoveryStorage.active()?.pump();for(const guest of guests.values())guest.dl.pump()});
const guestRoot=join('Guests');
fs.mkdirSync(guestRoot,{recursive:true});
function personalWorker(secret,user){
  // The server selects the account from the authenticated session. Two devices
  // in that account must see the same files, including after a token rotation.
  const id=user?user.cacheId||'account:'+user.id:hash(secret);
  if(!guests.has(id)){
    // An inactive tab should not reserve a downloader for half an hour while
    // a new listener waits. Keep active work and all on-disk data intact.
    if(guests.size>=12){
      const idle=[...guests].filter(([,item])=>Date.now()-item.used>=15000 && !item.dl.busy())
        .sort((a,b)=>a[1].used-b[1].used)[0];
      if(idle){idle[1].dl.shutdown();guests.delete(idle[0])}
    }
    if(guests.size>=12)fail(429);
    const dir=user&&!user.cacheId?join('Accounts',user.id,'Audio'):path.join(guestRoot,id);
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const worker=downloader(dir,user ? accountScope(user.id) : guestScope(id));
    guests.set(id,{dl:worker,used:Date.now(),account:user?.id,budget:queueBudget.open(storage.identity(dir))});
  }
  const item=guests.get(id);
  // A scheduler scan is not a new listener. Otherwise the first twelve
  // libraries renew each other indefinitely and a later account never runs.
  if(secret)item.used=Date.now();
  if(user&&!item.account){
    item.dl.setCacheScope?.(accountScope(user.id));
    item.account=user.id;
  }
  // A guest can claim an existing cache on sign-up. Adopt the same server
  // quota as a signed-in browser or linked phone without losing those files.
  const unlocked=!!secret&&admin.has(secret);
  item.unlocked=unlocked;
  if(user)item.budget.touch();
  applyAllowance(item);
  return {dl:discoveryStorage.view(item.dl,id,unlocked,item.limitGb)};
}
function applyAllowance(item){
  const limitGb=discoveryStorage.allowance(item.account,item.unlocked);
  if(item.limitGb===limitGb)return;
  item.dl.handle({op:'cache-config',limitGb,parallel:10,keepQueued:true});
  item.limitGb=limitGb;
}
function updateBudget(){
  queueBudget.configure(background.cacheLimit(),discoveryStorage.config().autoAllocate);
  for(const item of guests.values())applyAllowance(item);
  discoveryStorage.refresh();
  background.schedule();
}
function prune(){
  userLog.prune();
  state.sessions();
  diagnosticClients.prune();
  const validGuest=db.prepare("SELECT 1 FROM devices WHERE id=? AND kind='guest'");
  for(const [id,item] of guests){
    if(!id.startsWith('account:')||item.dl.busy()||Date.now()-item.used<1800000)continue;
    // Release the idle worker. The account's size-limited cache survives restarts.
    item.dl.shutdown();guests.delete(id);
  }
  for(const id of fs.readdirSync(guestRoot)){
    if(!/^[a-f0-9]{64}$/.test(id))continue;
    const item=guests.get(id);
    if(item&&(item.dl.busy()||Date.now()-item.used<1800000))continue;
    item?.dl.shutdown();guests.delete(id);
    // A worker may be idle or the server may have just restarted. Neither
    // expires the guest cookie. State.sessions() removes expired sessions.
    if(accounts.claimedCache(id)||validGuest.get(id))continue;
    storage.forget(path.join(guestRoot,id));
    queueBudget.forget('Guests/'+id);
    discoveryStorage.clear(id);
    savedAudio.forgetGuest(path.join(guestRoot,id));
    preloadLog.event('expired',guestScope(id),{reason:'Guest inactive'});
    fs.rmSync(path.join(guestRoot,id),{recursive:true,force:true});
  }
}
const mime={html:'text/html; charset=utf-8',js:'text/javascript',mjs:'text/javascript',css:'text/css',json:'application/json',
  webmanifest:'application/manifest+json; charset=utf-8',
  png:'image/png',svg:'image/svg+xml',jpg:'image/jpeg',ico:'image/x-icon',webp:'image/webp',wasm:'application/wasm',mp3:'audio/mpeg',m4a:'audio/mp4',ogg:'audio/ogg',opus:'audio/ogg',webm:'audio/webm',flac:'audio/flac',wav:'audio/wav',aac:'audio/aac'};
const ext=file=>path.extname(file).slice(1).toLowerCase();
const allowed=u=>typeof u==='string'&&urlAllowedFor('yt-dlp',u)&&!new URL(u).port;
function held(u){
  if(!allowed(u))return null;
  const id=hash(u),row=db.prepare('SELECT ext,size FROM media WHERE id=?').get(id);
  if(row){
    const file=join('Inbox',id+'.'+row.ext);
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(stat?.isFile()&&stat.size>0&&stat.size===row.size)return file;
  }
  return dl.localFile(u);
}
function json(res,data,code=200){
  res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(data));
}
function fail(code=400){throw Object.assign(Error('Request refused'),{code})}
async function body(req,limit){
  const parts=[];let size=0;
  for await(const b of req){size+=b.length;if(size>limit)fail(413);parts.push(b)}
  const value=JSON.parse(Buffer.concat(parts).toString());
  if(!value||typeof value!=='object'||Array.isArray(value))fail();
  return value;
}
function send(req,res,file){
  if(!file)return json(res,{error:'Not found'},404);
  // Pin the same file for status, range, representation ID and body. An
  // eviction or atomic replacement after this open cannot redirect playback.
  let fd;
  try{fd=fs.openSync(file,'r')}catch(e){
    if(['ENOENT','ENOTDIR','EACCES','EISDIR'].includes(e.code))return json(res,{error:'Not found'},404);
    throw e;
  }
  try{
    const stat=fs.fstatSync(fd),size=stat.size;
    if(!stat.isFile()||!size)fail(404);
    if(res.jplayFileScope)res.setHeader('X-jPlay-File',hash(JSON.stringify([res.jplayFileScope,file,stat.ino,size,stat.mtimeMs])));
    let start=0,end=size-1;
    const range=req.headers.range;
    if(range){
      const m=/^bytes=(\d*)-(\d*)$/.exec(range);
      if(!m||(!m[1]&&!m[2]))fail(416);
      start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
      if(m[1]&&m[2])end=Math.min(end,Number(m[2]));
      if(start>end||start>=size){res.setHeader('Content-Range','bytes */'+size);fail(416)}
      res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size);
    }
    res.setHeader('Content-Length',end-start+1);
    if (mime[ext(file)]?.startsWith('audio/')) res.setHeader('X-Accel-Buffering','no');
    res.writeHead(range?206:200,{'Content-Type':mime[ext(file)]||'application/octet-stream','Accept-Ranges':'bytes','X-Jplay-Format':ext(file)});
    if(req.method==='HEAD')return res.end();
    const stream=fs.createReadStream(file,{fd,start,end});
    fd=undefined; // The stream now owns it, including on client disconnect.
    return pipeline(stream,res);
  }finally{if(fd!==undefined)fs.closeSync(fd)}
}
const phoneUploads=new Map();
function audioHeader(format,bytes){
  const start=bytes.toString('latin1');
  const sync=bytes[0]===0xff&&(bytes[1]&0xe0)===0xe0;
  switch(format){
    case 'mp3':return start.startsWith('ID3')||sync;
    case 'aac':return start.startsWith('ID3')||sync||start.startsWith('ADIF');
    case 'm4a':return start.slice(4,8)==='ftyp';
    case 'opus':case 'ogg':return start.startsWith('OggS');
    case 'flac':return start.startsWith('fLaC');
    case 'webm':return bytes.readUInt32BE()===0x1a45dfa3;
    case 'wav':return start.startsWith('RIFF')&&start.slice(8)==='WAVE';
    default:return false;
  }
}
function audioSize(req,format,strict){
  if(!/^([a-z0-9]{2,5})$/.test(format)||!mime[format]?.startsWith('audio/'))fail();
  const expected=Number(req.headers['content-length']);
  if(!Number.isSafeInteger(expected)||expected<=0||expected>96*1024*1024)fail(413);
  if(strict&&(expected<12||req.headers['content-type']?.split(';')[0].trim().toLowerCase()!==mime[format]))fail(415);
  return expected;
}
async function stageAudio(req,tmp,expected,format,strict){
  const header=Buffer.alloc(12);
  const h=createHash('sha256');let size=0;
  await pipeline(req,new Transform({transform(buf,_,cb){
    if(size<header.length)buf.copy(header,size);
    size+=buf.length;h.update(buf);cb(null,buf);
  }}),fs.createWriteStream(tmp,{flags:'wx',mode:0o600}));
  if(size!==expected)fail();
  const digest=h.digest('hex');
  if(req.headers['x-jplay-sha256']&&req.headers['x-jplay-sha256']!==digest)fail();
  if(strict&&!audioHeader(format,header))fail(415);
  return {digest,size};
}
async function upload(req,res,u,format,savePhone){
  if(!allowed(u))fail();
  const id=hash(u),expected=audioSize(req,format,savePhone);
  const dest=join('Inbox',id+'.'+format),tmp=join('Work',randomUUID()+'.'+format);
  try{
    const {digest,size}=await stageAudio(req,tmp,expected,format,savePhone);
    if(savePhone){
      const result=savePhone(tmp);
      if(!result.saved.length)fail(result.full?507:400);
      return json(res,{ok:true,saved:result.saved});
    }
    // One permanent file per source. Keep existing playlist hard links intact.
    const row=db.prepare('SELECT * FROM media WHERE id=?').get(id);
    if(row&&fs.existsSync(join('Inbox',id+'.'+row.ext)))return json(res,{ok:true,bytes:row.size,digest:row.digest});
    if(!savedAudio.allowed())fail(403);
    if(!savedAudio.fits(size-(row?.size||0)))fail(507);
    fs.renameSync(tmp,dest);
    db.prepare('INSERT OR REPLACE INTO media VALUES(?,?,?,?)').run(id,format,size,digest);
    json(res,{ok:true,bytes:size,digest});
  }finally{await fs.promises.rm(tmp,{force:true})}
}
function clean(s){return String(s||'').normalize().replace(/[^a-zA-Z0-9\p{L} _-]/gu,' ').trim().slice(0,50)||'Playlist'}
async function folder(p){
  const title=clean(p.name)+'-'+hash(String(p.name)).slice(0,7);
  const dir=join('Music',p.kind==='album'?'Albums':'Playlists',title);
  await fs.promises.mkdir(dir,{recursive:true});
  const names=[];
  for(const song of p.songs.slice(0,5000)){
    let source=held(song.url);if(!source)continue;
    // Keep a URL-addressable hard link after the preloader evicts its cache entry.
    const id=hash(song.url),format=ext(source);
    const permanent=join('Inbox',id+'.'+format);
    if(source!==permanent){
      // No await between the quota check and registration of the hard link.
      if(!savedAudio.fits(fs.statSync(source).size))fail(507);
      try{fs.linkSync(source,permanent)}catch(e){if(e.code!=='EEXIST')throw e}
      db.prepare('INSERT OR IGNORE INTO media VALUES(?,?,?,?)').run(id,format,fs.statSync(permanent).size,null);
      source=permanent;
    }
    const file=String(Number(song.n)||names.length+1).padStart(3,'0')+' '+clean(song.title)+'-'+hash(song.url).slice(0,10)+'.'+ext(source);
    try{await fs.promises.link(source,path.join(dir,file))}catch(e){if(e.code!=='EEXIST')throw e}
    names.push(file);
  }
  if(names.length){
    const tmp=join('Work',randomUUID());
    await fs.promises.writeFile(tmp,'#EXTM3U\n'+names.join('\n')+'\n');
    await fs.promises.rename(tmp,path.join(dir,'Playlist.m3u8'));
  }
  return {ok:!!names.length,folder:dir,held:names.length,total:p.total||p.songs.length};
}
const ops=new Set(['health','local','local-batch','cache-config','cache-clear','evict','start','keep','jobs','cancel','forget','job','open-saved','open-list','save-list','listening-history']);
async function downloads(p,worker=dl,user=null,starter=null){
  if(!ops.has(p.op))fail();
  const guest=worker!==dl;
  // The URL used for playback can differ from the exact public watch host
  // in the queue snapshot. Return the held copy without starting another
  // job, including when the download pool is at capacity.
  const preload=p.op==='start'&&p.tool==='yt-dlp'&&(guest||p.cache===true);
  if((p.op==='local'||preload)&&publicSource(p.url)){
    const source=worker.hasLocal(p.url)?p.url:heldWatchAlias(p.url,worker.hasLocal);
    if(source&&(preload||source!==p.url)){
      const file=worker.savedFile(source);
      if(file)return {ok:true,kept:true,cached:false,running:false,file:{name:path.basename(file),bytes:fs.statSync(file).size},job:null};
      const local=await worker.handle({op:'local',url:source});
      if(local.file)return {...local,job:null};
    }
  }
  if(guest){
    if(['save-list','open-list','open-saved','keep'].includes(p.op))fail(403);
    if(p.op==='listening-history')return {plays:[]};
    // The container slot pool enforces the admin limit for all libraries.
    if(p.op==='cache-config'){
      p.parallel=10;
      p.keepQueued=true;
    }
    if(p.op==='start'){
      if(!worker.busy() && Array.from(guests.values()).filter(g=>g.dl.busy()).length>=4)fail(429);
      p.cache=true;p.format='original';
    }
  }
  if(p.op==='listening-history'){
    if(p.clear)return {plays:[]};
    return {plays:db.prepare("SELECT body FROM events WHERE body!='null' ORDER BY rev DESC LIMIT 1500").all().map(r=>JSON.parse(r.body)).filter(e=>['play','listen','complete','skip'].includes(e.kind)&&e.track).map(e=>({id:e.key,title:e.track.title,artist:e.artist,at:e.ts*1000}))};
  }
  if(p.op==='save-list'||p.op==='open-list')return folder(p);
  if(p.op==='open-saved')return {ok:true,folder:'jPlay Music'};
  if(guest&&['local','start'].includes(p.op)){
    const file=worker.savedFile(p.url);
    if(file)return {ok:true,kept:true,cached:false,file:{name:path.basename(file),bytes:fs.statSync(file).size},job:null};
    const ready=starter?.(p.url);
    if(ready)return {ok:true,kept:false,cached:true,running:false,
      file:{name:'audio'+path.extname(ready.file),bytes:ready.size},job:null};
  }
  if(!guest&&['local','keep','start'].includes(p.op)){
    const file=held(p.url);
    if(file && file.startsWith(join('Inbox')+'/'))return {ok:true,kept:true,cached:false,file:{name:path.basename(file),bytes:fs.statSync(file).size},job:null,saved_to:'jPlay Music'};
  }
  if(p.op==='start' && (!allowed(p.url)||p.tool!=='yt-dlp'))fail();
  if(!guest&&p.op==='cache-config'){
    // A tab closing or disabling its own local preloader must not cancel the
    // shared server's queue. Keep client cache sizing separate from Docker.
    return background.prioritize(p);
  }
  let answer;
  try{answer=await worker.handle(p)}catch(error){
    // Report this like a failed job, not an HTTP session conflict (which
    // reloads the browser). A phone batch can continue with the next URL.
    if(error.retryAt)return {job:null,error:'Background retry deferred.',retryAt:error.retryAt};
    if(p.op==='start' && /too many downloads/i.test(error.message))fail(429);
    if(p.op==='start' && /queue cache limit/i.test(error.message))
      throw Object.assign(Error('Queue cache limit reached.'),{code:507});
    throw error;
  }
  if(p.op==='health'){answer.runs_spotdl=false;answer.tools=answer.tools.filter(t=>t.id!=='spotdl');answer.ready=answer.tools.every(t=>t.present)}
  if(p.op==='local-batch'){
    const aliases=[];
    for(const [url,row] of Object.entries(answer.items)){
      if(!row.kept&&worker.savedFile(url))row.kept=true;
      if(!row.kept&&!row.cached&&starter?.(url))row.cached=true;
      if(row.kept||row.cached)continue;
      const alias=heldWatchAlias(url,worker.hasLocal);
      if(alias&&worker.savedFile(alias))row.kept=true;
      else if(alias)aliases.push([row,alias]);
    }
    if(aliases.length){
      const {items}=await worker.handle({op:'local-batch',urls:aliases.map(([,url])=>url)});
      for(const [row,alias] of aliases)if(items[alias])Object.assign(row,items[alias]);
    }
  }
  return answer;
}
const background=require('./background.cjs').background({state,accounts,youtube,dl,held:dl.hasLocal,allowed,network,searches,
  privateDownloads:user=>personalWorker(null,user).dl,fastSetup:process.env.JPLAY_FAST_SETUP_122==='1'});
updateBudget();
const queueAudio=require('./queue-audio.cjs').queueAudio(db,background);
const queueUploads=new Set();
prune();setInterval(prune,300000).unref();
const page=fs.readFileSync(path.join(web,'index.html'),'utf8');
const build=createHash('sha256').update(page).update(fs.readFileSync(path.join(__dirname,'hub.js')))
  .update(fs.readFileSync(path.join(__dirname,'page-guard.js'))).update(fs.readFileSync(__filename))
  .digest('hex').slice(0,16);
// A document can tell if its HttpOnly session changed without learning the cookie.
function pageSession(secret,device,mode){
  return device?createHash('sha256').update('page-session:'+device+':'+mode+':'+secret).digest('hex').slice(0,32):null;
}
function freshPage(res){
  res.setHeader('Cache-Control','private, no-store, no-cache, max-age=0, must-revalidate');
  res.setHeader('CDN-Cache-Control','no-store');
  res.setHeader('Cloudflare-CDN-Cache-Control','no-store');
  res.setHeader('Expires','0');
}
function cookie(res,secret,secure){
  res.setHeader('Set-Cookie','jp='+secret+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=7776000'+(secure?'; Secure':''));
}
const buckets=new Map();
const preparingStreams=new Set();
// Byte offsets only apply to one encoding. The library may finish converting
// a stream while a client is still reading it. Keep that response consistent.
const liveRanges=new Map();
function throttle(id,limit,cost=1){
  const minute=Math.floor(Date.now()/60000);
  const old=buckets.get(id); const value=old?.minute===minute?old.count+cost:cost;
  if(value>limit)fail(429);
  buckets.set(id,{minute,count:value});
}
setInterval(()=>buckets.clear(),60000).unref();
let attempts=0,interval=0;
const server=http.createServer(async(req,res)=>{
  securityHeaders(res);
  // User-specific GETs include covers, session state, audio ranges and manifests.
  // Never let a shared proxy cache a response for the next browser.
  res.setHeader('CDN-Cache-Control','no-store');
  res.setHeader('Cloudflare-CDN-Cache-Control','no-store');
  try{
    if(!allowedHost(req.headers.host,process.env.JPLAY_ALLOWED_HOSTS))fail(421);
    if(!req.url?.startsWith('/')||req.url.startsWith('//')||req.url.length>12288)fail(400);
    if(!['GET','HEAD','POST','PUT'].includes(req.method))fail(405);
    if(req.headers['sec-fetch-site']==='cross-site' && !['GET','HEAD'].includes(req.method))fail(403);
    const url=new URL(req.url,'http://localhost'),read=['GET','HEAD'].includes(req.method);
    // Keep the pass out of log records. HLS resolves each segment relative
    // to the manifest, so the pass belongs in a directory, not its query.
    const guestStream=read&&url.pathname.match(/^\/hub\/apple-queue\/([a-f0-9]{32})\/([a-f0-9]{32})\/(queue\.m3u8|timeline\.json|\d{1,2}-\d{1,4}\.ts)$/);
    const route=guestStream?'/hub/apple-queue/'+guestStream[1]+'/'+guestStream[3]:url.pathname;
    if(route===tunnel.route){
      const receipt=tunnel.accept(req);
      if(!receipt)fail(404);
      return json(res,receipt);
    }
    if(read&&['/','/index.html','/page-revision','/page-guard.js','/hub.js'].includes(route))freshPage(res);
    if(read&&route==='/replay-worker.js'){
      freshPage(res);
      return send(req,res,path.join(__dirname,'replay-worker.js'));
    }
    if(read&&route==='/page-guard.js')return send(req,res,path.join(__dirname,'page-guard.js'));
    // Home Screen installation may request the manifest and icons without a
    // session cookie. Only these public brand files bypass session checks.
    if(read&&['/manifest.webmanifest','/brand/apple-touch-icon.png','/brand/icon-192.png','/brand/icon-512.png','/brand/favicon-64.png'].includes(route)){
      return send(req,res,path.join(web,route.slice(1)));
    }
    if(read&&['/apple-check','/apple-check.js','/apple-check.css'].includes(route)){
      freshPage(res);
      res.setHeader('Referrer-Policy','same-origin');
      return send(req,res,path.join(__dirname,route==='/apple-check'?'apple-check.html':route.slice(1)));
    }
    if(read&&route.startsWith('/apple-check/')){
      const file=route.slice('/apple-check/'.length),id='0'.repeat(32);
      const silent=()=>path.join(__dirname,'silent-check.wav');
      if(file==='queue.m3u8'){
        const run=url.searchParams.get('run');
        if(req.method==='GET'&&run&&req.headers['sec-fetch-site']!=='cross-site'){
          // Bound diagnostic traffic independently of the media loader.
          try{throttle('check-read:'+usage.clientIp(req),90);userLog.appleManifest(run,res)}catch{}
        }
        await appleSessions.register('test',id,['1','2','3'],silent);
      }
      return await appleSessions.serve('test',id,file,silent,req,res);
    }
    if(read&&route==='/healthz')return json(res,{app:'jPlay',version:'0.20.179',ready:db.prepare('SELECT 1 ok').get().ok===1,monitor:network.status().monitored?Number.isFinite(network.status().otherBytes):null,
      ...(process.env.JPLAY_VERIFY_TUNNEL==='1'?{tunnelVerified:tunnel.ready(),cityLookup:!!lookup}:{})});
    if(route==='/mcp/diagnostics'){
      res.setHeader('Cache-Control','no-store');
      if(req.method!=='POST')fail(405);
      throttle('monitor:'+usage.clientIp(req),120);
      if(!diagnosticApi.authorized(root,req))fail(403);
      if(req.headers['content-type']?.split(';')[0]!=='application/json')fail(415);
      const response=diagnosticClients.rpc(await body(req,8192));
      if(response===null){res.writeHead(202);return res.end()}
      return json(res,response);
    }
    const secret=req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1]||req.headers.cookie?.match(/(?:^|; *)jp=([\w-]{43})(?:;|$)/)?.[1];
    const device=state.device(secret);
    const privateDevice=['account','viewer','phone'].includes(device);
    const user=privateDevice?accounts.profile(secret):null;
    const mode=user?'account-'+user.id:device;
    if(read&&route==='/page-revision')
      return json(res,{build,session:privateDevice&&!user?null:pageSession(secret,device,mode)});
    if(privateDevice&&!user)fail(401);
    if(user)usage.track(req,res,user.id);
    if(!read&&req.headers['x-jplay-page']&&req.headers['x-jplay-page']!==pageSession(secret,device,mode)){
      res.setHeader('X-jPlay-Refresh','session');
      fail(409);
    }
    const personal=device==='guest'||privateDevice;
    let selectedWorker;
    const libraryWorker=()=>selectedWorker??=(personal?personalWorker(secret,user).dl:dl);
    const canSetPassword=privateDevice;
    const canClaim=!!user&&device==='viewer'&&accounts.canClaim(user);
    const browser=!!req.headers.origin;
    const native=device==='phone'||device==='android';
    const origin=req.headers.origin;
    const secure=req.headers['x-forwarded-proto']==='https'||origin?.startsWith('https:');
    const address=usage.clientIp(req);
    if(!read&&(!req.headers['x-jplay']||(origin&&(!URL.canParse(origin)||new URL(origin).host!==req.headers.host))))fail(403);
    if(req.method==='POST'&&route==='/apple-check/report'){
      if(!origin||native||req.headers.authorization||req.headers['x-jplay']!=='apple-check')fail(403);
      throttle('check:'+address,120);
      const input=await body(req,512);
      if(input.stage!=='started'&&!req.headers['x-jplay-page'])fail(409);
      if(state.device(secret)!==device)fail(401);
      // A direct visit can arrive before the guest has opened jPlay. Establish
      // a guest only on Run, never on a cross-site navigation or media probe.
      let session=secret;
      if(!device){
        if(input.stage!=='started')fail(401);
        throttle('new:'+address,30);
        session=state.pair(null,'guest',req.headers['user-agent']).secret;
        cookie(res,session,secure);
      }
      const scope=user?accountScope(user.id):!device||device==='guest'?guestScope(hash(session)):'Shared';
      diagnosticClients.observe(hash(session),req,device||'guest');
      if(!userLog.appleCheck(scope,input))fail();
      return json(res,{session:pageSession(session,device||'guest',mode||'guest')});
    }
    if(req.method==='GET'&&['/hub/spotify/launch','/hub/spotify/return'].includes(route)){
      const host=req.headers.host;
      if(!secure&&!/^(?:127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host))fail(403);
      throttle('spotify-login:'+address,30);
      const cookie=binding=>res.setHeader('Set-Cookie','jpsp='+binding+'; Path=/hub/spotify/return; Max-Age='+
        (binding?'600':'0')+'; HttpOnly; SameSite=Lax'+(secure?'; Secure':''));
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Referrer-Policy','no-referrer');
      if(route.endsWith('/launch')){
        const result=spotify.launch(url.searchParams.get('ticket'),host);
        cookie(result.binding);
        res.writeHead(302,{Location:result.url});
        return res.end();
      }
      const binding=req.headers.cookie?.match(/(?:^|; *)jpsp=([\w-]{43})(?:;|$)/)?.[1];
      cookie('');
      res.setHeader('Content-Type','text/plain; charset=utf-8');
      try{await spotify.callback(url.searchParams,binding,host)}
      catch{res.statusCode=400;return res.end('Spotify sign-in failed or expired. Return to jPlay and try again.')}
      return res.end('Spotify connected. Return to jPlay to choose your music.');
    }
    if(req.method==='GET'&&route==='/hub/youtube/launch'){
      if(!secure&&!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(req.headers.host))fail(403);
      throttle('yt-launch:'+address,30);
      const result=youtube.launch(url.searchParams.get('ticket'),req.headers.host,validYoutubeSession);
      googleCookie(res,result.binding,secure);
      res.writeHead(302,{Location:result.url});
      return res.end();
    }
    if(req.method==='GET'&&route==='/hub/youtube/return'){
      // The main jPlay cookie stays SameSite=Strict. A separate one-time Lax
      // cookie binds Google's return to the browser that initiated consent.
      const binding=req.headers.cookie?.match(/(?:^|; *)jpyt=([\w-]{43})(?:;|$)/)?.[1];
      let consent;
      try {
        consent=await youtube.callback(url.searchParams,binding,req.headers.host,validYoutubeSession);
      } catch (error) {
        // Never reflect Google parameters, provider messages, or account identifiers.
        const messages=new Map([
          ['permission','Google did not grant read-only YouTube access. Sign in again and allow YouTube access.'],
          ['cancelled','Google sign-in was cancelled. No account was changed.'],
          ['offline','Google did not grant offline access. Reconnect Google and confirm the permissions.'],
          ['session','This sign-in expired or belongs to another browser. Start again in the same browser with cookies enabled.'],
        ]);
        const message=messages.get(error?.signInIssue)||'Google sign-in could not finish. Check the connection and try again.';
        freshPage(res);
        res.writeHead(400,{'Content-Type':'text/html; charset=utf-8','Referrer-Policy':'no-referrer'});
        return res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Google sign-in · jPlay</title>'+
          '<h1>Google sign-in not completed</h1><p>'+message+'</p><p>Close this window and cancel the pending sign-in in jPlay, or <a href="/">return to jPlay</a>.</p>');
      }
      if(consent.email&&typeof consent.grant==='string'){
        const match=/^(?:yt|ytphone):([A-Za-z0-9_-]{43}):([A-Za-z0-9_-]{8,64})$/.exec(consent.grant);
        if(match){
          try{
            const snap=accounts.youtubeAccounts.snapshot(match[1]);
            if(snap.accounts.some(a=>a.id===match[2]))accounts.youtubeAccounts.mutate(match[1],snap.rev,'email',{accountId:match[2],email:consent.email});
          }catch{}
        }
      }
      googleCookie(res,'',secure);
      res.setHeader('Content-Type','text/html; charset=utf-8');
      if(consent.phone)return res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connected to jPlay</title><h1>YouTube Music connected</h1><p>Return to the jPlay app to choose what to import.</p>');
      // A same-site navigation sends the normal login cookie again. Avoid
      // redirecting a Strict session into a new guest after a cross-site GET.
      return res.end('<!doctype html><title>jPlay</title><meta http-equiv="refresh" content="0;url=/"><a href="/">YouTube connected. Return to jPlay</a>');
    }
    if(read&&(route==='/'||route==='/index.html')){
      res.setHeader('Content-Type','text/html; charset=utf-8');
      let pageSecret=secret;
      if(!device){
        throttle('new:'+address,30);
        pageSecret=state.pair(null,'guest',req.headers['user-agent']).secret;
        cookie(res,pageSecret,secure);
      }
      const {parallel,songs}=background.plan();
      diagnosticClients.observe(hash(pageSecret),req,device||'guest');
      const retry=url.searchParams.get('jp_recover');
      const bypass=/^\d{12,16}$/.test(retry||'');
      const revision=build+(bypass?'-'+retry:'');
      const stamp=pageSession(pageSecret,device||'guest',mode||'guest');
      const guestAttr=!device||device==='guest'?' data-guest-audio="'+guestMedia.issue(hash(pageSecret))+'"':'';
      const resumeLibrary=user?accounts.library(user,s=>s.library):device==='web'?state.library:'';
      const libraryAttr=/^[\w-]{1,100}$/.test(resumeLibrary)?' data-library="'+resumeLibrary+'"':'';
      const bridge='<script src="/page-guard.js?v='+revision+'" data-build="'+build+'" data-session="'+stamp+'"></script>'+
        '<script src="/hub.js?v='+revision+'" data-mode="'+(mode||'guest')+'" data-parallel="'+parallel+'" data-songs="'+songs+'" data-session="'+stamp+'"'+guestAttr+libraryAttr+'></script>';
      // Retry with a new module base so even relative imports miss a damaged cache.
      const html=bypass?page.replaceAll('"/assets/','"/fresh-'+retry+'/assets/'):page;
      return res.end(html.replace('<head>','<head>'+bridge));
    }
    if(req.method==='POST'&&route==='/hub/native-login'){
      // Desktop can talk directly to its own Compose loopback port.
      const loopback=/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host);
      if(browser||secret||(!secure&&!loopback)||req.headers['x-jplay']!=='1')fail(403);
      throttle('accounts:'+address,12);
      const input=await body(req,2048);
      if(!['windows','android'].includes(input.platform)||typeof input.name!=='string')fail();
      if(!secure&&input.platform!=='windows')fail(403);
      const name=input.name.trim();
      throttle('email:'+hash(name.toLowerCase()),8);
      const result=await accounts.authenticate({action:'login',name,email:name.includes('@')?name:undefined,
        password:input.password},req.headers['user-agent'],input);
      if(!result)fail(401);
      return json(res,result);
    }
    if(req.method==='POST'&&route==='/hub/account'){
      if(!origin||device!=='guest'||req.headers['x-jplay']!=='guest')fail(403);
      const from=new URL(origin);
      if(from.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(from.hostname))fail(403);
      throttle('accounts:'+address,12);
      const input=await body(req,2048);
      throttle('email:'+hash(String(input.email||input.name).trim().toLowerCase()),8);
      const result=await accounts.authenticate(input,req.headers['user-agent']);
      if(!result)return json(res,{error:input.action==='register'?'Could not create this account. Check your details or sign in.':'Name, email or password incorrect.'},401);
      if(input.action==='register')accounts.adoptCache(result.id,secret);
      state.revoke(secret);
      cookie(res,result.secret,secure);
      return json(res,{mode:'account-'+result.id});
    }
    if(req.method==='POST'&&route==='/hub/pair'){
      if(user)fail(403);
      if(Date.now()>interval){interval=Date.now()+60000;attempts=0}
      if(++attempts>30)fail(429);
      const p=await body(req,1024),browser=!!origin;
      if(browser&&!secure&&!['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname))fail(403);
      const label=req.headers['user-agent'];
      const result=(!browser&&p.code==='new-private-library'?accounts.privatePhone(p.syncKey,label)
        :accounts.pair(p.code,browser?null:p.syncKey,label)||state.pair(p.code,browser?'web':'android',label,p.syncKey));
      if(!result)fail(401);
      if(browser){
        if(device==='guest')state.revoke(secret);
        cookie(res,result.secret,secure);
        delete result.secret;
      }
      return json(res,result);
    }
    if(!device&&read&&!secret&&!req.headers.authorization&&!/(?:^|;\s*)jp=/.test(req.headers.cookie||'')&&
        (guestStream||(route==='/local-audio'&&url.searchParams.get('apple')==='1'))){
      if(req.headers['sec-fetch-site']==='cross-site'||(origin&&(!URL.canParse(origin)||new URL(origin).host!==req.headers.host)))fail(403);
      const grant=guestMedia.resolve(guestStream?guestStream[2]:url.searchParams.get('jp_guest'));
      if(!grant)fail(401);
      throttle('guest-media:'+grant.id,600);
      if(req.method!=='HEAD')userLog.observe(guestScope(grant.id),route,res,!guestStream);
      if(guestStream)return await appleSessions.serve(grant.id,guestStream[1],guestStream[3],grant.locate,req,res,{sharedOnly:true});
      const u=url.searchParams.get('u'),file=allowed(u)&&grant.locate(u);
      if(!file)fail(404);
      const media=await compatible(file,{warm:req.method==='HEAD',response:res});
      if(res.destroyed)return;
      if(grant.locate(u)!==file)fail(404);
      return await send(req,res,media);
    }
    if(!device)fail(401);
    if(native&&(browser||!req.headers.authorization))fail(403);
    if(!native&&!read&&mode!==req.headers['x-jplay']&&!(device==='viewer'&&req.headers['x-jplay']==='web')){
      res.setHeader('X-jPlay-Refresh','session');
      fail(409);
    }
    const scope=user?accountScope(user.id):device==='guest'?guestScope(hash(secret)):'Shared';
    if(!read)diagnosticClients.observe(hash(secret),req,device);
    if(req.method!=='HEAD')userLog.observe(scope,route,res,route==='/local-audio'&&url.searchParams.get('apple')==='1',
      native?(req.headers.range?'android-range':'android-file'):null);
    const exactFile=u=>personal?libraryWorker().localFile(u):held(u);
    const locate=u=>{
      const file=exactFile(u);
      if(file)return file;
      const alias=heldWatchAlias(u,libraryWorker().hasLocal);
      return alias?exactFile(alias):null;
    };
    const sessionFile=u=>{
      if(!allowed(u)||state.device(secret)!==device)return null;
      return (device==='guest'&&guestStart.lookup(hash(secret))(u)?.file)||locate(u);
    };
    if(read){
      if(route==='/hub/carplay'){
        if(req.method!=='GET')fail(405);
        if(!['account','viewer','web'].includes(device)||req.headers.authorization||
            req.headers['sec-fetch-site']==='cross-site'||origin&&(!URL.canParse(origin)||new URL(origin).host!==req.headers.host))fail(403);
        throttle('carplay:'+hash(secret),60);
        const worker=libraryWorker();
        // Only the authenticated library's existing files. Media remains
        // behind the same session checks on every subsequent range request.
        const list=s=>carplayQueue(s,worker.hasLocal,[...worker.savedSources(),
          ...youtube.matches(user?.id||'shared',s,libraryWorker,false)]);
        return json(res,user?accounts.library(user,list):list(state));
      }
      const appleQueue=route.match(/^\/hub\/apple-queue\/([a-f0-9]{32})\/([^/]+)$/);
      if(appleQueue&&!native)return await appleSessions.serve(hash(secret),appleQueue[1],appleQueue[2],sessionFile,req,res);
      const ticket=route.match(/^\/hub\/queue-zip\/([\w-]{43})$/)?.[1];
      if(ticket){
        if(native||req.method!=='GET'||req.headers['sec-fetch-site']==='cross-site')fail(403);
        return await exportsQueue.serve(ticket,hash(secret),res,sessionFile,()=>state.device(secret)===device);
      }
      const photo=route.match(/^\/hub\/avatar\/(photo-[\w-]{43})$/)?.[1];
      if(photo){
        if(user?.avatar!==photo&&!admin.has(secret))fail(403);
        const icon=accounts.photo(photo);
        if(!icon)fail(404);
        res.writeHead(200,{'Content-Type':imageType(icon),'Content-Length':icon.byteLength,'Cross-Origin-Resource-Policy':'same-origin'});
        return res.end(req.method==='HEAD'?undefined:icon);
      }
      if(route==='/local-audio'){
        const u=url.searchParams.get('u');if(!allowed(u))fail();
        // A guest already granted this exact snapshot needs no private
        // downloader slot to play it. Check the grant again after conversion.
        const shared=device==='guest'&&guestStart.lookup(hash(secret))(u)?.file;
        const file=shared||locate(u);
        const media=url.searchParams.get('apple')==='1'?await compatible(file,{warm:req.method==='HEAD',response:res}):file;
        if(res.destroyed)return;
        if(state.device(secret)!==device)fail(401);
        if(shared&&guestStart.lookup(hash(secret))(u)?.file!==file)fail(404);
        // Log at response completion. Waiting for file-stream teardown can
        // lose the last served range when the container immediately restarts.
        if(native && req.method==='GET')res.once('finish',()=>{
          const bytes=Number(res.getHeader('Content-Length'));
          if(bytes>0&&[200,206].includes(res.statusCode))preloadLog.event(res.statusCode===206?'android-range':'android-file',
            user?accountScope(user.id):'Shared',{url:u,bytes});
        });
        if(!native&&device!=='guest')res.jplayFileScope=hash(secret);
        return await send(req,res,media);
      }
      if(route==='/stream-audio'){
        const u=url.searchParams.get('u');if(!allowed(u))fail();
        // The download can finish after the last status probe and before play.
        // Reuse this session's file, including the alternate YouTube watch host.
        const id=hash(secret)+':'+u;
        const continuation=/^bytes=(?:[1-9]\d*-|-\d+)/.test(req.headers.range||'');
        if(!continuation)liveRanges.delete(id);
        if(!continuation||!(liveRanges.get(id)>Date.now())){
          const ready=sessionFile(u);
          if(ready)return await send(req,res,ready);
        }
        const ctrl=new AbortController();res.once('close',()=>ctrl.abort());
        const headers=new Headers();if(req.headers.range)headers.set('range',String(req.headers.range));
        const audio={headers,method:req.method||'GET',signal:ctrl.signal};
        const direct=()=>stream().serve(audio,u);
        const result=await (fallback?.canUse(req)?fallback.serve(audio,u,direct):direct());
        if(result.ok && req.method==='GET' && !res.destroyed){
          liveRanges.delete(id);
          if(liveRanges.size>=1024)liveRanges.delete(liveRanges.keys().next().value);
          liveRanges.set(id,Date.now()+20*60*1000);
        }
        return await pipeResponse(res,result);
      }
      if(route==='/hls-info'){
        const u=url.searchParams.get('u');if(!allowed(u))fail();
        return await pipeResponse(res,await hlsAudio().info(u));
      }
      if(route==='/hls-resource'){
        const ctrl=new AbortController();req.on('close',()=>ctrl.abort());
        return await pipeResponse(res,await hlsAudio().resource({signal:ctrl.signal},url.searchParams.get('t')||'',url.searchParams.get('i')||''));
      }
      if(route==='/hub.js')return await send(req,res,path.join(__dirname,'hub.js'));
      const recovery=route.match(/^\/fresh-\d{12,16}\/assets\/([\w.-]+\.(?:js|mjs|css|woff2?|wasm|svg|png))$/);
      if(recovery){
        freshPage(res);
        return send(req,res,path.join(web,'assets',recovery[1]));
      }
      const file=path.resolve(web,'.'+decodeURIComponent(route));
      if(!file.startsWith(web+path.sep))fail(404);
      // Only fingerprinted build assets are reusable across app updates.
      if(path.dirname(file)===path.join(web,'assets') && /-[\w-]{8,}\.(?:js|css|woff2|wasm)$/.test(file) && fs.existsSync(file)){
        res.removeHeader('CDN-Cache-Control');
        res.removeHeader('Cloudflare-CDN-Cache-Control');
        res.setHeader('Cache-Control','public, max-age=31536000, immutable');
      }
      return await send(req,res,file);
    }
    if(route==='/hub/diagnostics'&&req.method==='POST'){
      if(native||!origin)fail(403);
      const owner=hash(secret);
      throttle('diagnostics:'+owner,90);
      const input=await body(req,8192);
      if(state.device(secret)!==device)fail(401);
      if(!Array.isArray(input.events))fail();
      throttle('diagnostic-lines:'+owner,360,input.events.length);
      if(!userLog.receive(scope,'web',input.events))fail();
      return json(res,{ok:true});
    }
    if((route==='/hub/admin'||route==='/hub/storage')&&req.method==='POST'){
      if(!origin||native||!secure&&!['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname))fail(403);
      const input=await body(req,route==='/hub/admin'&&admin.has(secret)?4*1024*1024:2048);
      if(state.device(secret)!==device)fail(401);
      if(route==='/hub/storage'){
        if(!admin.has(secret))fail(403);
        throttle('storage:'+hash(secret),90);
        try{return json(res,storage.handle(input))}
        catch{return json(res,{error:'Choose a writable jPlay folder. New folder names must be unique and cannot start with a dot.'},400)}
      }
      if(input.action==='unlock'){
        throttle('admin:'+address,6);
        if(!admin.unlock(secret,input.password))return json(res,{error:'Check the administrator password.'},403);
      }else if(input.action==='lock')admin.lock(secret);
      else if(input.action!=='status'){
        if(!admin.has(secret))fail(403);
        if(input.action==='user-log'){
          throttle('user-log:'+hash(secret),240);
          return json(res,userLog.latest(input));
        }
        if(input.action==='spotify')return json(res,spotify.configure(input));
        if(input.action==='youtube')return json(res,youtube.configure(input));
        if(input.action==='youtube-signin'){
          if(input.operation==='connect')throttle('google:'+address,8);
          const {binding,...result}=youtube.catalogAccount(input.operation,new URL(origin).origin,hash(secret),input.accountId);
          if(binding)googleCookie(res,binding,secure);
          return json(res,result);
        }
        if(input.action==='youtube-accounts'){
          if(input.operation==='list')return json(res,accounts.youtubeCatalogView?accounts.youtubeCatalogView():youtube.catalogAccountsView());
          const operation=input.operation;
          try{
            if(operation==='test'||operation==='retry'){
              const snap=youtube.catalogAccountsView();
              if(!Number.isSafeInteger(input.rev)||input.rev<0)fail();
              if(input.rev!==snap.rev)return json(res,{error:'YouTube accounts changed on another device.',code:'youtube-accounts-conflict',snapshot:snap},409);
              if(!snap.accounts.some(a=>a.id===input.accountId))fail();
              throttle('yt-probe:'+hash(secret),12);
              const session=hash(secret),id='ytcat:'+input.accountId;
              const valid=()=>state.device(secret)===device&&validYoutubeSession(session,id,true);
              try{await youtube.probe(id,operation,valid)}finally{if(!valid())fail(403)}
              return json(res,youtube.catalogAccountsView());
            }
            if(!['add','rename','email','select','auto-switch','spread','switch','health','remove'].includes(operation))fail();
            const result=accounts.youtubeAccounts.mutate('catalog',input.rev,operation,input);
            if(operation==='remove'){
              youtube.catalogAccount('disconnect',new URL(origin).origin,hash(secret),String(input.accountId||''));
            }
            return json(res,{...youtube.catalogAccountsView(),...(result.added?{added:result.added}:{})});
          }catch(e){
            if(e.code==='conflict')return json(res,{error:e.message,code:'youtube-accounts-conflict',snapshot:youtube.catalogAccountsView()},409);
            if(e.code==='invalid')return json(res,{error:e.message},400);
            throw e;
          }
        }
        if(input.action==='preload-log'){
          const workers=[dl,...Array.from(guests.values(),item=>item.dl),discoveryStorage.active()].filter(Boolean);
          return json(res,{admin:true,events:preloadLog.latest(Number.isSafeInteger(input.before)&&input.before>0?input.before:undefined,input.history===true?500:60),caches:workers.map(w=>w.cacheStatus?.()).filter(Boolean)});
        }
        if(input.action==='users'){
          const users=discoveryStorage.users(listening.users(accounts.list(),usage));
          const snapshot=queueBudget.snapshot();
          return json(res,{users:users.map(u=>{
            const adopted=adoptedCache.get(u.id)?.directory;
            const scope=adopted?'Guests/'+adopted:'Accounts/'+u.id+'/Audio';
            const saving=librarySaving(db,u.id);
            return {...u,allowSaved:saving===true,...(saving===false?{blockSaved:true}:{}),...snapshot.details(scope)};
          }),work:{...storageStatus(snapshot),canPublishGuestStart:device==='web'||canSetPassword}});
        }
        if(input.action==='guest-start'){
          if(input.enabled===false)return json(res,guestStart.disable());
          if(input.enabled!==true)fail();
          if(device!=='web'&&!canSetPassword)fail(403);
          const worker=libraryWorker();
          const hints=s=>queueSources(s,{wantSources:true},{conflicts:[]},worker.hasLocal,worker.savedSources?.()||[]);
          const matches=new Map((user?accounts.library(user,hints):hints(state)).cachedSources);
          const published=guestStart.publish(user?.id??null,input,worker,matches);
          if(!published)return json(res,{error:'Wait for songs to finish preloading before sharing with guests.'},400);
          return json(res,published);
        }
        if(input.action==='saved-access'){
          setLibrarySaving(db,input.id,input.enabled);
          background.musicChanged(input.id);
          return json(res,{ok:true});
        }
        if(input.action==='quota'){
          discoveryStorage.setQuota(input.id,input.limitGb);
          updateBudget();
          return json(res,{ok:true});
        }
        if(input.action==='change'){
          throttle('admin:'+address,6);
          if(!admin.change(secret,input.current,input.password))return json(res,{error:'Check the current password and choose a different password of at least 12 characters.'},400);
          return json(res,{ok:true});
        }
        if(input.action==='work'){
          if(['sharedDiscovery','guestGb','personalGb','autoAllocate'].some(key=>Object.hasOwn(input,key))){
            discoveryStorage.configure(input);
            updateBudget();
            return json(res,storageStatus());
          }
          if(Object.hasOwn(input,'allowSaved')){
            savedAudio.setAllowed(input.allowSaved);
            return json(res,storageStatus());
          }
          if(typeof input.adaptive==='boolean')return json(res,background.setAdaptive(input.adaptive));
          if(typeof input.enabled==='boolean')return json(res,background.configure(input.enabled));
          const updated=background.setLimits(input);
          updateBudget();
          return json(res,updated);
        }
        if(!input.id||input.id===user?.id)fail(403);
        accounts.manage(input.id,input.action);
        return json(res,{ok:true});
      }
      return json(res,{admin:admin.has(secret),configured:admin.enabled()});
    }
    if(route==='/hub/radio'&&req.method==='POST'){
      if(native||!browser)fail(403);
      const input=await body(req,16384);
      if(state.device(secret)!==device)fail(401);
      const owner=hash(secret);
      if(input.op==='start')throttle('tune:'+owner,30);
      const control=['state','pull','pause','live','shuffle','rewind','stop'].includes(input.op);
      throttle((control?'radio-control:':'radio-directory:')+owner,control?1200:360);
      try{
        const result=await radio.handle(owner,input);
        if(state.device(secret)!==device)fail(401);
        return json(res,result);
      }catch(error){
        if(error.code===401)fail(401);
        const kind=input.op==='request'?'directory':input.op==='start'?'start':input.op==='metadata'?'metadata':'control';
        const reason=/timeout|timed out/i.test(error.message)?'timeout':/busy|429/i.test(error.message)?'busy':
          /invalid|missing/i.test(error.message)?'invalid':/session|selection/i.test(error.message)?'session':'unavailable';
        res.jplayOperation=kind+' '+reason;
        const message=input.op==='request'?'The radio directory is unavailable. Try again.':
          input.op==='start'?'This station is unavailable. Refresh the directory or choose another station.':
          'Radio session unavailable.';
        return json(res,{error:message},400);
      }
    }
    if(route==='/hub/playlist-link'&&req.method==='POST'){
      if(!native&&!origin)fail(403);
      throttle('playlist-link:'+hash(secret),40);
      const input=await body(req,device==='guest'?1024:1024*1024);
      if(state.device(secret)!==device)fail(401);
      const owner=user?.id||(['web','android'].includes(device)?'shared-library':null);
      if(input.action!=='open'){
        if(!owner)fail(403);
        const library=user?accounts.library(user,s=>s.library):state.library;
        if(input.library!==library)fail(409);
      }
      const result=playlistLinks(owner,input);
      if(!result)return json(res,{error:input.action==='open'?'This link has expired or was removed.':'Choose a playlist with public catalogue songs.'},input.action==='open'?404:400);
      return json(res,result);
    }
    if(route==='/hub/playhead'&&req.method==='POST'){
      if(!user&&device!=='android'&&device!=='web')fail(403);
      const input=await body(req,160*1024);
      const watch=input.watchQueue;
      throttle((watch?'watch:':'playhead:')+hash(secret),90);
      if(state.device(secret)!==device)fail(401);
      if(watch!==undefined&&(!watch||input.action!=='poll'||input.compact!==true||
         ![watch.rev,watch.order,watch.playback].every(v=>Number.isSafeInteger(v)&&v>=0)))fail();
      const exchange=s=>require('./playhead.cjs').playhead(s,secret,input,Date.now(),background.schedule);
      if(watch?.sync!==undefined&&(!Number.isSafeInteger(watch.sync)||watch.sync<0))fail();
      const snapshot=()=>{
        const point=user?accounts.library(user,exchange):exchange(state);
        if(point && watch?.sync!==undefined)point.syncVersion=queueWatch.syncVersion(input.library);
        return point;
      };
      let result=snapshot();
      if(!result)fail(400);
      if(watch&&watch.sync===result.syncVersion&&result.queueRev<=watch.rev&&result.queueOrderVersion===watch.order&&result.revision===watch.playback){
        await queueWatch.watch(input.library,hash(secret+'\n'+input.client),res);
        if(res.destroyed)return;
        if(state.device(secret)!==device||(user&&accounts.profile(secret)?.id!==user.id))fail(401);
        result=snapshot();
        if(!result)fail(400);
      }
      return json(res,result);
    }
    if(route==='/hub/presence'&&req.method==='POST'){
      if(!user){
        if(device==='android'||device==='web')return json(res,{ok:false});
        fail(403);
      }
      throttle('presence:'+hash(secret),120);
      const input=await body(req,8192);
      if(state.device(secret)!==device)fail(401);
      if(!listening.report(user.id,hash(secret),input))fail();
      return json(res,{ok:true});
    }
    const canSave=()=>librarySaving(db,user?.id)??(savedAudio.allowed()||admin.has(secret));
    if(route==='/hub/queue-audio'){
      // Only a paired Android phone can donate cached audio to its own
      // temporary queue. This is independent of permanent library copies.
      if(device!=='phone'||!user||browser||req.headers.authorization!=='Bearer '+secret)fail(403);
      const id=hash(secret);
      if(!queueAudio.policy(id).enabled)fail(403);
      if(network.gate[0])fail(429);
      const ctx={account:user.id,device:id,worker:libraryWorker(),library:fn=>accounts.library(user,fn),
        current:()=>state.device(secret)==='phone'&&accounts.profile(secret)?.id===user.id};
      if(req.method==='POST'){
        throttle('queue-manifest:'+user.id,60);
        return json(res,queueAudio.manifest(ctx,await body(req,256*1024)));
      }
      if(req.method!=='PUT')fail(405);
      throttle('queue-upload:'+user.id,60);
      if(queueUploads.size>=3||queueUploads.has(user.id))fail(429);
      if(!/^[a-f0-9]{64}$/.test(req.headers['x-jplay-sha256']||''))fail();
      const q=url.searchParams,ext=q.get('ext'),bytes=audioSize(req,ext,true);
      if([...q.keys()].length!==4)fail();
      queueUploads.add(user.id);
      try{
        const reply=await queueAudio.receive(ctx,{library:q.get('library'),key:q.get('key'),url:q.get('u'),ext,bytes},
          file=>stageAudio(req,file,bytes,ext,true));
        return json(res,reply);
      }finally{queueUploads.delete(user.id)}
    }
    if(route==='/hub/audio'&&req.method==='PUT'&&device==='phone'){
      if(!canSave())fail(403);
      const u=url.searchParams.get('u'),key=url.searchParams.get('key');
      if(!savedPair(key,u))fail();
      throttle('upload:'+user.id,120);
      // Limit simultaneous staging files even on a slow or interrupted connection.
      const count=phoneUploads.get(user.id)||0;
      if(count>=3||(!count&&phoneUploads.size>=8))fail(429);
      phoneUploads.set(user.id,count+1);
      try{
        return await upload(req,res,u,url.searchParams.get('ext')||'',tmp=>{
          // A library may have been unlinked or lost its grant during the transfer.
          if(state.device(secret)!=='phone'||accounts.profile(secret)?.id!==user.id)fail(401);
          if(!canSave())fail(403);
          return libraryWorker().saveUpload(key,u,tmp);
        });
      }finally{
        const remaining=phoneUploads.get(user.id)-1;
        if(!remaining)phoneUploads.delete(user.id);else phoneUploads.set(user.id,remaining);
      }
    }
    if(personal){
      if(!['/hub/info','/hub/work','/hub/mp3','/hub/prepare-stream','/hub/youtube-public','/hub/apple-queue','/hub/queue-zip','/hub/downloads','/hub/request','/hub/discovery','/hub/saved-cache'].includes(route)&&
         !(user&&['/hub/sync','/hub/yt-listens','/hub/queue-work','/hub/unlink','/hub/export','/hub/profile','/hub/password','/hub/youtube','/hub/spotify','/hub/youtube-accounts'].includes(route))&&
         !(user&&['account','phone'].includes(device)&&['/hub/refresh-code','/hub/signout-all'].includes(route))&&
         !(device==='account'&&['/hub/email','/hub/ticket','/hub/disconnect','/hub/name','/hub/avatar'].includes(route))&&
         !(device==='guest'&&['/hub/ticket','/hub/guest-start'].includes(route))&&
         !(device==='phone'&&['/hub/rotate','/hub/sessions','/hub/revoke','/hub/preload','/hub/queue-work'].includes(route)))fail(403);
      // A full queue generates many status requests. Keep sync and discovery
      // independent of those polls and of other devices behind the same NAT.
      const lane=route==='/hub/sync'?'sync':route==='/hub/downloads'?'downloads':route==='/hub/request'?'catalog':'control';
      throttle(lane+':'+hash(secret),lane==='downloads'?1800:lane==='sync'?60:600);
    }
    if(route==='/hub/audio'&&req.method==='PUT'&&device==='android'){
      if(!savedAudio.allowed())fail(403);
      return await upload(req,res,url.searchParams.get('u'),url.searchParams.get('ext')||'');
    }
    if(req.method!=='POST')fail(405);
    const p=await body(req,route==='/hub/prepare-stream'?256:route==='/hub/youtube'?8192:route==='/hub/yt-listens'?131072:route==='/hub/sync'?32*1024*1024:route==='/hub/discovery'||route==='/hub/queue-zip'?12*1024*1024:['/hub/avatar','/hub/profile','/hub/youtube-accounts'].includes(route)?50000:2*1024*1024);
    if(state.device(secret)!==device)fail(401);
    if(route==='/hub/refresh-code'||route==='/hub/signout-all'){
      if(!user||!['account','phone'].includes(device))fail(403);
      const result=accounts.resetLinks(secret,route==='/hub/signout-all');
      if(!result)fail(403);
      res.setHeader('Cache-Control','no-store');
      return json(res,result);
    }
    if(route==='/hub/prepare-stream'&&!native){
      // No remote media is returned. Gate this exactly like the authenticated
      // queue and cap speculative work independently of actual play requests.
      if(typeof p.url!=='string'||!/^https:\/\/(?:www\.|music\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(p.url))fail();
      const key=hash(secret);
      if(preparingStreams.size<2 && !preparingStreams.has(key) && !youtubeBackoff.until(p.url) && !sessionFile(p.url)){
        throttle('prepare-stream:'+key,8);
        preparingStreams.add(key);
        void stream().resolve(p.url).catch(()=>{}).finally(()=>preparingStreams.delete(key));
      }
      return json(res,{ok:true});
    }
    if(route==='/hub/apple-queue'&&!native){
      throttle('apple-queue:'+hash(secret),30);
      return json(res,await appleSessions.register(hash(secret),p.id,p.urls,sessionFile,{allowPrefix:p.allowPrefix===true}));
    }
    if(route==='/hub/guest-start'&&device==='guest'){
      throttle('guest-start:'+hash(secret),12);
      return json(res,guestStart.start(hash(secret)));
    }
    if(route==='/hub/saved-cache'){
      const enabled=canSave();
      if(p.action==='status')return json(res,{enabled,managed:librarySaving(db,user?.id)===true,sources:enabled?libraryWorker().savedSources(true):[]});
      if(!enabled)fail(403);
      if(p.action==='match'){
        if(device!=='phone')fail(403);
        throttle('match:'+hash(secret),12);
        // Manual copies can reuse this library's files even with automatic
        // queue work off. No sync writes, catalog searches or new downloads.
        const worker=libraryWorker(),saved=worker.savedSources();
        const ready=accounts.library(user,s=>queueSources(s,{wantSources:true},{conflicts:[]},
          url=>worker.hasLocal(url),saved).cachedSources);
        const sources=new Map(ready.filter(([key,url])=>savedPair(key,url)));
        // The queue response stops at 1,000 hints. Include the remaining
        // permanent copies as well, but never trust a stale database row.
        for(const [key,url] of saved){
          if(!sources.has(key)&&savedPair(key,url)&&worker.savedFile(url))sources.set(key,url);
        }
        return json(res,{sources:[...sources]});
      }
      if(p.action!=='retain')fail();
      throttle('save:'+hash(secret),60);
      return json(res,libraryWorker().retainSaved(p.pairs,device==='guest'));
    }
    if(route==='/hub/profile'){
      if(!user)fail(403);
      if(['signin','claim'].includes(p.action)){
        if(device!=='viewer'||!origin||(!secure&&!['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname)))fail(403);
        throttle('accounts:'+address,12);
        throttle('password:'+user.id,8);
        const result=await accounts.signInViewer(secret,p,req.headers['user-agent']);
        if(!result)return json(res,{error:'Check the password or current Android sync code and try again.'},403);
        cookie(res,result.secret,secure);
        return json(res,{ok:true});
      }
      if(p.action==='name'){
        if(!accounts.displayName(user.id,p.name))return json(res,{error:'Enter a display name up to 80 characters.'},400);
      }else if(p.action==='avatar'){
        throttle('avatar:'+user.id,40);
        if(!await accounts.avatar(user.id,p.avatar))return json(res,{error:'Choose a profile icon or a valid photo.'},400);
      }else if(p.action!=='read')fail(403);
      if(p.action==='name'||p.action==='avatar')accounts.library(user,s=>queueWatch.refresh(s.library));
      const updated=accounts.profile(secret);
      const avatar=updated.avatar||null;
      const photo=(device==='phone'||!!req.headers.authorization)&&avatar?.startsWith('photo-')?accounts.photo(avatar):null;
      return json(res,{name:updated.displayName,avatar,...syncPhoto(photo)});
    }
    if(route==='/hub/youtube-accounts'){
      if(!user)fail(403);
      const action=p.action||'list';
      if(action==='search-settings'){
        const update=Object.hasOwn(p,'apiKey')||Object.hasOwn(p,'useAccount');
        const secureContext=secure||(!native&&origin&&['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname));
        if(update&&(!secureContext||device==='viewer'))fail(403);
        if(update)throttle('yt-settings:'+hash(secret),12);
        try{return json(res,{...youtube.profileSearch(user.id,update?p:null),editable:!!secureContext&&device!=='viewer'})}
        catch{return json(res,{error:'Check the YouTube Data API key.'},400)}
      }
      if(action==='list')return json(res,youtubeAccountsView(user));
      if(device==='viewer')fail(403);
      try{
        const result=accounts.youtubeAccounts.mutate(user.id,p.rev,action,p);
        const added=result.added;
        let snapshot=result.snapshot;
        if(action==='remove'){
          youtube.account('disconnect','yt:'+user.id+':'+String(p.accountId||''),'','');
          youtube.account('disconnect','ytphone:'+user.id+':'+String(p.accountId||''),'','');
        }
        snapshot=youtubeAccountsView(user);
        return json(res,{...snapshot,...(added?{added}:{})});
      }catch(e){
        if(e.code==='conflict')return json(res,{error:e.message,snapshot:youtubeAccountsView(user)},409);
        if(e.code==='invalid')return json(res,{error:e.message},400);
        throw e;
      }
    }
    if(route==='/hub/work'){
      if(Object.keys(p).length||!native)fail(403);
      return json(res,{personal,enabled:background.permitted(hash(secret)),savedCopy:true,allowSaved:canSave()});
    }
    if(route==='/hub/queue-work'){
      if(!native&&!user)fail(403);
      if(p.library!==undefined&&p.library!==(user?accounts.library(user,s=>s.library):state.library))fail();
      background.control(user,hash(secret),p);
      return json(res,{ok:true});
    }
    if(route==='/hub/youtube-public'){
      throttle('yt-catalog:'+address,60);
      if(typeof p.query!=='string'||p.query.length>240||
        !Number.isInteger(p.limit)||p.limit<1||p.limit>20||(p.background!==undefined&&typeof p.background!=='boolean'))fail();
      const current=()=>state.device(secret)===device&&(!user||accounts.profile(secret)?.id===user.id);
      let result=await youtube.searchResult(p.query,p.limit,p.background===true,current,user?.id);
      if(current()&&result.status==='disabled'&&fallback?.canUse(req))result=await fallback.search(p);
      if(!current())fail(401);
      userLog.source(scope,'catalog',result);
      return json(res,result);
    }
    if(route==='/hub/discovery'){
      if(p.action==='start')throttle('search:'+address,10);
      const result=searches.handle(hash(secret),p,user?.id,()=>state.device(secret)===device&&(!user||accounts.profile(secret)?.id===user.id));
      if(device!=='guest'&&!result.missing&&!result.busy)
        background.client(user,p.action==='stop'?900000:45000,
          p.action==='start'?{owner:hash(secret),id:result.id}:undefined);
      return json(res,result);
    }
    if(route==='/hub/preload'&&!background.permitted(hash(secret)))return json(res,{count:0});
    if(route==='/hub/spotify'){
      if(!user||!['phone','account'].includes(device)||!p.library||(!native&&!origin))fail(403);
      const site=native?'https://'+req.headers.host:new URL(origin).origin;
      if(!secure&& !['127.0.0.1','[::1]'].includes(new URL(site).hostname))fail(403);
      const session=hash(secret);
      throttle('spotify:'+session,90);
      if(p.action==='connect')throttle('spotify-consent:'+address,8);
      const ctx={owner:user.id,library:accounts.library(user,s=>s.library),session,ownerLogin:ownerSession(device,session)};
      return json(res,await spotify.control(ctx,p,site));
    }
    if(route==='/hub/yt-listens'){
      if(!native||!secure||!p.library)fail(403);
      const append=s=>phoneListens(s,p);
      return json(res,user?accounts.library(user,append):append(state));
    }
    if(route==='/hub/youtube'){
      const session=hash(secret);
      let id=youtubeGrantFor(user,device,p.accountId,session);
      if(p.accountId&&!id)return json(res,{error:'Choose a saved YouTube account.',code:'unknown-account'},400);
      if(p.personal==='yes'&&!p.accountId)id=googleGrant(device,session,user?.id);
      if(!id){
        const active=user?accounts.youtubeAccounts.snapshot(user.id).activeId:null;
        const activeId=youtubeGrantFor(user,device,active,session);
        id=(activeId&&validYoutubeSession(session,activeId,false))?activeId:googleGrant(device,session,user?.id);
      }
      if(!validYoutubeSession(session,id,false))fail(403);
      if(native){
        if(!secure||!p.library)fail(403);
      }else if(!origin||(new URL(origin).protocol!=='https:'&&
        (device!=='account'||!['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname))))fail(403);
      if(p.library!==undefined&&p.library!==(user?accounts.library(user,s=>s.library):state.library))fail(403);
      if(['watch-start','watch-adopt','watch-stop','watch-status','watch-now'].includes(p.action)){
        if(!p.library)fail(403);
        throttle('yt-watch:'+session,30);
        const result=musicWatcher.control({library:p.library,owner:user?.id||'',session,ownerLogin:ownerSession(device,session),grantId:id,viewer:device==='viewer'},p);
        if(user){
          const snap=accounts.youtubeAccounts.snapshot(user.id);
          result.profiles=snap.accounts.map(({id,label})=>({id,label}));
          result.profile=p.accountId||(p.personal==='yes'?'':snap.activeId||'');
        }
        return json(res,result);
      }
      if(p.action==='test'||p.action==='retry'){
        if(!user||!p.accountId)fail();
        const valid=()=>state.device(secret)===device&&validYoutubeSession(session,id,false);
        const before=youtube.account('status',id,'','');
        if(p.connectionId!==undefined&&p.connectionId!==before.connectionId)fail();
        throttle('yt-probe:'+session,12);
        try{await youtube.probe(id,p.action,valid)}finally{if(!valid())fail(403)}
        return json(res,youtube.account('status',id,'',''));
      }
      if(['library','playlist','items','likes'].includes(p.action)){
        throttle('yt-import:'+(user?.id||session),120);
        return json(res,await youtube.music(id,p,()=>validYoutubeSession(session,id,false)));
      }
      if(p.action==='connect')throttle('google:'+address,8);
      const site=native?'https://'+req.headers.host:new URL(origin).origin;
      const {binding,...result}=youtube.account(p.action,id,site,session,native||p.externalBrowser===true);
      if(binding)googleCookie(res,binding,secure);
      return json(res,result);
    }
    if(device==='account'){
      if(route==='/hub/ticket')return json(res,{code:accounts.ticket(user.id)});
      if(route==='/hub/disconnect'){accounts.manage(user.id,'unlink');return json(res,{ok:true})}
      if(route==='/hub/email')return accounts.email(user.id,p.email)?json(res,{ok:true}):json(res,{error:p.email===''?'Keep an email address so you can sign in.':'Enter an available email address.'},400);
      if(route==='/hub/avatar'){
        throttle('avatar:'+user.id,40);
        if(!await accounts.avatar(user.id,p.avatar))return json(res,{error:'Choose an icon or a supported photo.'},400);
        accounts.library(user,s=>queueWatch.refresh(s.library));
        return json(res,{ok:true});
      }
      if(route==='/hub/name'){
        if(!accounts.displayName(user.id,p.name))return json(res,{error:'Enter a display name up to 80 characters.'},400);
        accounts.library(user,s=>queueWatch.refresh(s.library));
        return json(res,{ok:true,name:String(p.name).trim()});
      }
    }
    // A guest ticket must never pair the phone to the server owner's library.
    // Import this browser's queue into a private library before issuing the code.
    if(route==='/hub/ticket'&&device==='guest'){
      if(!origin||(!secure&&!['localhost','127.0.0.1','[::1]'].includes(new URL(origin).hostname)))fail(403);
      throttle('accounts:'+address,12);
      const result=accounts.privateBrowser(req.headers['user-agent']);
      accounts.adoptCache(result.id,secret);
      state.revoke(secret);
      cookie(res,result.secret,secure);
      return json(res,{upgraded:true,mode:'account-'+result.id});
    }
    if(device==='phone'){
      if(route==='/hub/preload'){
        background.focus(user,hash(secret),p.keys,p.idle===true);
        const worker=libraryWorker();
        const limit=background.plan().parallel;
        // An Android window can begin with held or deferred rows. Only new
        // work consumes the limit. Bound probes even on a full-library sync.
        const urls=new Set(Array.isArray(p.urls)?p.urls.slice(0,500).filter(allowed):[]);
        let count=0;
        for(const url of urls){
          if(count>=limit||network.gate[0])break;
          if(worker.hasLocal(url)||heldWatchAlias(url,worker.hasLocal))continue;
          if((await worker.handle({op:'local',url})).running)continue;
          const result=await downloads({op:'start',url,tool:'yt-dlp',background:true},worker,user);
          if(result.job)count++;
        }
        return json(res,{count});
      }
      if(route==='/hub/sessions')return json(res,{sessions:accounts.sessions(user.id).filter(x=>x.kind==='viewer')});
      if(route==='/hub/rotate'){accounts.rotate(user,secret,p.syncKey);return json(res,{ok:true})}
      if(route==='/hub/revoke'){
        db.prepare("DELETE FROM devices WHERE id=? AND kind='viewer' AND id IN (SELECT device FROM account_sessions WHERE account=?)").run(p.id,user.id);
        return json(res,{ok:true});
      }
      if(!['/hub/sync','/hub/info','/hub/unlink','/hub/password'].includes(route))fail(403);
    }
    if(route==='/hub/password'&&user){
      if(!canSetPassword)fail(403);
      throttle('password:'+user.id,8);
      if(!await accounts.password(user.id,p.password,false))return json(res,{error:'Use a password between 10 and 256 characters.'},400);
      return json(res,{ok:true});
    }
    if(route==='/hub/export'&&user){
      return json(res,accounts.library(user,s=>{
        const {records,feedback}=s.sync({since:0,library:s.library,changes:{},events:[]});
        const photo=user.avatar?.startsWith('photo-')?accounts.photo(user.avatar):null;
        return {name:user.name,displayName:user.displayName,avatar:photo?'data:'+imageType(photo)+';base64,'+Buffer.from(photo).toString('base64'):user.avatar,
          ...(device==='account'?{email:user.email}:{}),records,feedback,radio:s.radio()};
      }));
    }
    if(!native && (route==='/hub/mp3'||route==='/hub/queue-zip')){
      const zip=route==='/hub/queue-zip';
      // A Downbeat save reads one exact recording from this session. Keep
      // normal request and encoder concurrency limits, without a per-IP
      // download count shared by everyone on the same connection.
      const downbeat=!zip&&p.source==='downbeat';
      if(downbeat&&!downbeatLink(p.url))fail();
      if(!downbeat)throttle((zip?'zip:':'mp3:')+address,zip?4:30);
      let matches;
      function resolveTrack(t){
        if(zip&&t.source==='downbeat'){
          if(t.url!=null&&!downbeatLink(t.url))fail();
          return t.url&&sessionFile(t.url)?t.url:null;
        }
        if(t.url!=null && (typeof t.url!=='string'||t.url.length>1024||!allowed(t.url)))fail();
        if(t.url&&sessionFile(t.url))return t.url;
        if(!t.key||typeof t.key!=='string'||t.key.length>512||device==='guest')return null;
        if(!matches){
          const hints=s=>queueSources(s,{wantSources:true},{conflicts:[]},locate,libraryWorker().savedSources?.()||[]);
          matches=new Map((user?accounts.library(user,hints):hints(state)).cachedSources);
        }
        return matches.get(t.key)||null;
      }
      if(zip){
        const ticket=exportsQueue.prepare(hash(secret),p.tracks,resolveTrack);
        return ticket?json(res,ticket):json(res,{error:'No songs in this queue are available on this server yet.'},404);
      }
      // A Downbeat save must export only the requested recording. No queue-key
      // fallback, including for a guest reusing its own starter audio.
      const u=downbeat?p.url:resolveTrack(p),source=u&&(downbeat?sessionFile(u):locate(u));
      if(!source)return json(res,{error:'This song is not available on this server yet.'},404);
      return await require('./zip-archive.cjs').exportMp3(source,join('Work'),async file=>{
        if(state.device(secret)!==device)fail(401);
        res.setHeader('Content-Disposition',"attachment; filename=\"jPlay.mp3\"; filename*=UTF-8''"+encodeURIComponent(clean(p.label))+'.mp3');
        await send(req,res,file);
      },{downbeat});
    }
    const controlsQueue=native || (user && p.queueWork && ('automatic' in Object(p.queueWork) || 'preload' in Object(p.queueWork)));
    if(route==='/hub/sync'&&controlsQueue&&p.queueWork&&
       (typeof p.queueWork.automatic!=='boolean'||typeof p.queueWork.preload!=='boolean'))fail();
    function queueActivity(snapshot){
      diagnosticClients.synced(hash(secret),p,snapshot);
      // Native clients piggyback fresh diagnostics on a successful library
      // sync. Invalid, expired or throttled batches must never fail the sync.
      if(Array.isArray(p.diagnostics)&&(native||
          (p.diagnosticsPlatform==='windows'&&['viewer','web'].includes(device)))){
        try{
          throttle('diagnostic-lines:'+hash(secret),360,p.diagnostics.length);
          userLog.receive(scope,native?'android':'windows',p.diagnostics);
        }catch{}
      }
      if(snapshot.queueCleared && !snapshot.conflicts.includes('queue') &&
        (p.queueCleared===true || (p.changes?.queue===null && snapshot.records.queue===null)))background.reset(user);
      if(controlsQueue&&p.queueWork)background.control(user,hash(secret),p.queueWork);
      if(user&&controlsQueue&&p.queueWork?.automatic&&p.queueWork.preload&&background.permitted(hash(secret))){
        const {speed,waiting}=network.status();
        // Only a measured host NIC is meaningful here. Container veth speed is synthetic.
        if(Number.isSafeInteger(speed)&&speed>0&&speed<=1000000)
          snapshot.preloadNetwork={mbps:speed,waiting,songs:Math.min(10000,background.plan().songs)};
      }
      if(p.queueWork?.discovering===true)background.client(user);
      // A passive source poll is not a queue edit. Grant changes, finished
      // transfers and playhead changes already wake the same scheduler.
      if(Object.hasOwn(p.changes,'queue')||Object.keys(p.changes).some(k=>k.startsWith('playlist:')||k==='list_tracks')||
         p.events?.length||p.queueOrder)background.schedule();
    }
    if(user&&route==='/hub/info')return json(res,accounts.library(user,s=>({web:true,youtubePublic:youtube.publicEnabled(user.id),plan:background.plan(),account:user.displayName||user.name,avatar:user.avatar,connected:true,library:s.library,
      viewer:device!=='account',canSetPassword,canClaim,hasPassword:!!user.password_set,
      ...(device==='account'?{signInName:user.handle?user.name:null,email:user.email,phones:accounts.sessions(user.id).filter(x=>x.kind==='phone').length}:{})})));
    if(user&&route==='/hub/sync')return json(res,accounts.library(user,s=>{
      const snapshot=s.sync(p);
      queueActivity(snapshot);
      if(device==='phone')snapshot.queueAudio=queueAudio.policy(hash(secret));
      if(p.wantSources&&!snapshot.conflicts.includes('queue'))libraryWorker().watchSources(s.library);
      if(user && (device==='phone'||!!req.headers.authorization) && typeof p.profileIcon==='string'){
        const avatar=user.avatar||null;
        const photo=avatar?.startsWith('photo-') && p.profileIcon!==avatar ? accounts.photo(avatar) : null;
        snapshot.profile={name:user.displayName||user.name,avatar,...syncPhoto(photo)};
      }
      const matched=p.wantSources&&!snapshot.conflicts.includes('queue')?[
        ...(libraryWorker().savedSources?.()||[]),
        ...youtube.matches(user.id,s,libraryWorker,native)
      ]:[];
      return queueSources(s,p,snapshot,url=>libraryWorker().queueProbe.fresh(url),matched,
        {tail:url=>libraryWorker().queueProbe.recent(url),focus:background.focused(user,hash(secret)),
          windowLimit:background.plan().songs});
    }));
    if(route==='/hub/info')return json(res,device==='guest'?{web:true,connected:false,youtubePublic:youtube.publicEnabled(),plan:background.plan()}:{youtubePublic:youtube.publicEnabled(),library:state.library,connected:true,web:device==='web',plan:background.plan(),work:{enabled:background.status().enabled}});
    if(route==='/hub/unlink'){
      if(device==='phone')db.prepare("DELETE FROM devices WHERE kind='viewer' AND id IN (SELECT device FROM account_sessions WHERE account=?)").run(user.id);
      state.revoke(secret);return json(res,{ok:true})}
    if(device==='android'){
      if(route==='/hub/sessions')return json(res,{sessions:state.sessions()});
      if(route==='/hub/revoke'){db.prepare("DELETE FROM devices WHERE id=? AND kind='web'").run(p.id);return json(res,{ok:true})}
      if(route==='/hub/rotate'){state.rotate(p.syncKey);return json(res,{ok:true})}
    }
    if(route==='/hub/sync'){
      const snapshot=state.sync(p);
      queueActivity(snapshot);
      const matched=p.wantSources&&!snapshot.conflicts.includes('queue')?[
        ...(dl.savedSources?.()||[]),
        ...youtube.matches('shared',state,()=>dl,native)
      ]:[];
      return json(res,queueSources(state,p,snapshot,dl.queueProbe.fresh,matched,
        {tail:dl.queueProbe.recent,focus:background.focused(null,hash(secret)),windowLimit:background.plan().songs}));
    }
    if(route==='/hub/downloads'&&!personal&&['cache-clear','evict','forget','cancel'].includes(p.op)&&
      !(p.op==='evict'&&p.ifNeeded===true)&&!admin.has(secret))fail(403);
    if(route==='/hub/downloads'){
      if(p.source==='downbeat'&&!downbeatLink(p.url))fail();
      res.jplayOperation=ops.has(p.op)?p.op:'unsupported';
      // Older linked clients ask about device-only identifiers and catalogue
      // pages. Match local-batch: these cannot exist in this Docker library.
      // This is a read only. Never pass such identifiers to a worker or start.
      if(p.op==='local'){
        if(typeof p.url!=='string'||!p.url||p.url.length>2048)fail();
        if(!allowed(p.url)&&!(urlAllowedFor('spotdl',p.url)&&!new URL(p.url).port))
          return json(res,{file:null,cached:false,kept:false,running:false});
      }
      if(!personal&&!savedAudio.allowed()&&!admin.has(secret)){
        if(['save-list','open-list','keep'].includes(p.op))fail(403);
        if(p.op==='start')p.cache=true;
      }
      const starter=device==='guest'&&['local','start','local-batch'].includes(p.op)?guestStart.lookup(hash(secret)):null;
      if(starter){
        if(p.op==='local-batch'&&Array.isArray(p.urls)&&p.urls.length<=100&&p.urls.every(u=>starter(u))){
          return json(res,{items:Object.fromEntries(p.urls.map(u=>[u,{kept:false,cached:true}]))});
        }
        const ready=p.op!=='local-batch'&&starter(p.url);
        if(ready)return json(res,{ok:true,kept:false,cached:true,running:false,
          file:{name:'audio'+path.extname(ready.file),bytes:ready.size},job:null});
      }
      return json(res,publicDownloads(await downloads(p,libraryWorker(),user,starter)));
    }
    if(route==='/hub/preload'){
      background.focus(null,hash(secret),p.keys,p.idle===true);
      const count=Array.isArray(p.urls)&&p.urls.length?background.remember(p.urls):0;
      void background.tick().catch(()=>{});
      return json(res,{count});
    }
    if(route==='/hub/request'&&device!=='android'){
      if(p.probe==='network')return json(res,{status:204,headers:{},body:'',wire:0,metered:false});
      const u=new URL(p.url);
      if(u.protocol!=='https:'||u.port||u.username||u.password||!['GET','HEAD','POST'].includes(p.method||'GET'))fail();
      if(typeof p.url!=='string'||p.url.length>8192||p.body!=null&&typeof p.body!=='string')fail();
      const headers={};
      for(const [k,v] of Object.entries(p.headers||{}))if(/^(accept(-language)?|content-type|user-agent|origin|referer|authorization|range|x-[\w-]+|client-token|app-platform|cookie)$/i.test(k)&&typeof v==='string'&&v.length<=8192&&!/[\n\r]/.test(v)&&!/^x-(forwarded|real-ip|original|rewrite|http-method|proxy)/i.test(k))headers[k]=v;
      // Session throttling, usage and authorization remain per caller. A
      // stripped request header also disqualifies a request from sharing.
      const ctrl=new AbortController();
      res.once('close',()=>ctrl.abort());
      const timeoutMs=p.search===true&&Number.isInteger(p.timeoutMs)?Math.max(1000,Math.min(20000,p.timeoutMs)):20000;
      const answer=await catalogRequest(user?.id||hash(secret),{url:u.href,method:p.method,body:p.body,headers,
        maxBytes:Math.min(personal?4000000:16000000,Number(p.maxBytes)||8000000),timeoutMs},
        {signal:ctrl.signal,foreground:p.foreground===true,allHeadersAccepted:Object.keys(p.headers||{}).length===Object.keys(headers).length});
      if(ctrl.signal.aborted)return;
      if(state.device(secret)!==device)fail(401);
      if(!answer.deferred)userLog.source(scope,u.hostname,answer);
      if(answer.error)return json(res,{error:/timed out/i.test(answer.error)?'Catalog request timed out.':'Catalog request failed.'});
      // Never expose infrastructure headers or the provider's session cookies.
      answer.headers=Object.fromEntries(Object.entries(answer.headers||{}).filter(([k])=>
        /^(content-(type|length|range)|location|retry-after|etag|last-modified|cache-control|date|accept-ranges|x-ratelimit-[\w-]+)$/i.test(k)));
      return json(res,answer);
    }
    fail(404);
  }catch(e){
    if(res.headersSent)return res.destroy();
    freshPage(res);
    const status=Number.isInteger(e.code)?e.code:400;
    if(status===429&&req.url==='/hub/request'){
      res.setHeader('Retry-After',Math.ceil((60000-Date.now()%60000)/1000));
    }
    json(res,{error:status===507?(e.message==='Queue cache limit reached.'?e.message:'Saved music limit reached. Increase it in Settings to save more songs.'):status===401?'Pair this device again.':'Could not complete the jPlay request.'},status);
  }
});
server.headersTimeout=15000;
server.requestTimeout=120000;
server.keepAliveTimeout=5000;
server.maxRequestsPerSocket=1000;
server.once('listening',tunnel.start);
server.once('close',tunnel.close);
server.once('close',exportsQueue.close);
musicWatcher.start();
spotify.start();
require('./youtube-lookup-retry.cjs').scheduleLookups({root,db,youtube,workerFor:owner=>owner?personalWorker(null,owner).dl:dl});
server.listen(4546,'0.0.0.0');
publicResolver?.start();
process.once('SIGTERM',()=>{musicWatcher.close();spotify.close();publicResolver?.close();server.close();appleSessions.shutdown();radio.shutdown();network.close();background.close();searches.close();dl.shutdown();discoveryStorage.active()?.shutdown();server.closeAllConnections();db.close();process.exit(0)});
