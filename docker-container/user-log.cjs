'use strict';
const {createHash}=require('node:crypto');

// The wire format mirrors web/src/engine/diagnostics.ts. Validate independently
// here. Never store request bodies, paths, provider text or user-supplied IDs.
const areas=new Set(['app','playback','downloads','discovery','queue','settings','api','runtime',
  'audio-cache','preview','full-song','library','album','history','sync','saved-copy',
  'radio','search','artist','feedback','mood','seeds','profile','genres','identify','model','status']);
const states=new Set(['started','request','stop','playing','paused','active','failed','cancelled','done',
  'busy','queue-full','cooldown','auto-off','no-seeds','data-paused','stopped','resuming',
  'profiling','gathering','listening','enriching','progress','sources-failed','error','rejection',
  'timeout','network','storage','blocked','empty','ready','cleared','waiting','buffering','streaming','ended',
  'link-expired','too-large','invalid-data','conflict','docker-streaming','docker-transfers']);
// Numeric codes from diagnostics.ts. Never accept provider names, URLs or errors from clients.
const providers=['','ytmusic','youtube','soundcloud','spotify','deezer','apple'];
const categories=['rate-limit','denied','network','other'];
const hosts=new Map([
  ['catalog','youtube-catalog'],
  ['music.youtube.com','ytmusic'],['youtube.com','youtube'],['www.youtube.com','youtube'],['youtu.be','youtube'],
  ['soundcloud.com','soundcloud'],['www.soundcloud.com','soundcloud'],['m.soundcloud.com','soundcloud'],
  ['on.soundcloud.com','soundcloud'],['api-v2.soundcloud.com','soundcloud'],
  ['open.spotify.com','spotify'],['api-partner.spotify.com','spotify'],['api.deezer.com','deezer'],
  ['itunes.apple.com','apple'],['audius.co','audius'],['api-v2.hearthis.at','hearthis'],['archive.org','archive']
]);
const day=86400000;
const scopePattern=/^(?:Shared|Apple check|Discovery pool|(?:Account|Guest) [a-f0-9]{6})$/;
function parse(line,now){
  if(typeof line!=='string'||line.length>128)return;
  const match=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z) ([a-z-]+) ([a-z-]+)((?: \d{1,9}){0,4})$/.exec(line);
  if(!match||!areas.has(match[2])||!states.has(match[3]))return;
  const at=Date.parse(match[1]);
  if(!Number.isFinite(at)||at<=now-day||at>now+300000)return;
  const report=/^status sources-failed ([1-6]) ([0-3]) ([1-9]\d{0,4})$/.exec(line.slice(25));
  if(report)return {at:Math.min(at,now),event:'source '+providers[report[1]]+' discovery '+categories[report[2]]+' '+report[3]};
  return {at:Math.min(at,now),event:match[2]+' '+match[3]+match[4]};
}

// Only capture selected operations. A download status poll or a radio audio
// chunk would otherwise displace meaningful events in busy installations.
const requests=new Map([
  ['/local-audio','audio-cache'],['/stream-audio','full-song'],['/hls-info','full-song'],
  ['/hub/sync','sync'],['/hub/audio','saved-copy'],
  ['/hub/apple-queue','apple-queue'],
  ['/hub/queue-zip','queue'],['/hub/mp3','downloads'],['/hub/saved-cache','library'],
]);
const failures=new Map([['/hub/radio','radio'],['/hub/downloads','downloads'],['/hub/request','api'],['/hub/discovery','discovery'],
  ['/hub/youtube-public','search'],['/hub/playhead','playback'],['/hls-resource','full-song']]);

function createUserLog(db,accountScope,clock=Date.now){
  db.exec(`CREATE TABLE IF NOT EXISTS user_events(
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, scope TEXT NOT NULL,
      source TEXT NOT NULL, event TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS user_event_time ON user_events(at);
    CREATE INDEX IF NOT EXISTS user_event_scope ON user_events(scope,id);`);
  const insert=db.prepare('INSERT INTO user_events(at,scope,source,event) VALUES (?,?,?,?)');
  const expire=db.prepare('DELETE FROM user_events WHERE at<=?');
  const cap=db.prepare('DELETE FROM user_events WHERE id<=?');
  const scopes=db.prepare('SELECT DISTINCT scope FROM user_events WHERE at>? ORDER BY scope');
  const profiles=db.prepare('SELECT id,display_name FROM accounts');
  function prune(){
    try{expire.run(clock()-day)}catch{ /* Logging is best effort. */ }
  }
  function save(scope,source,batch){
    if(!scopePattern.test(scope))return false;
    let started=false;
    try{
      db.exec('BEGIN IMMEDIATE');
      started=true;
      let last;
      for(const row of batch)last=insert.run(row.at,scope,source,row.event).lastInsertRowid;
      if(last>100000)cap.run(last-100000);
      db.exec('COMMIT');
      return true;
    }catch{
      if(started)try{db.exec('ROLLBACK')}catch{}
      return false;
    }
  }
  function receive(scope,source,lines){
    if(!['web','android','windows'].includes(source)||!Array.isArray(lines)||!lines.length||lines.length>50)return false;
    const now=clock(),batch=lines.map(line=>parse(line,now));
    if(batch.some(row=>!row))return false;
    return save(scope,source,batch);
  }
  // Only the fixed counters from the silent check, stamped by this server.
  // Browser time, account labels and arbitrary messages never enter the log.
  function appleCheck(scope,{stage,hiddenMs,advancedMs,transitions,mediaError,run,device,clockMs,ready,network}){
    const counters=[hiddenMs,advancedMs,transitions,mediaError];
    const limits=[86400000,37000,2,4];
    if(!['started','playing','hidden','passed','failed','stopped','interrupted','inconclusive','blocked','stalled'].includes(stage)
        ||counters.some((n,i)=>!Number.isSafeInteger(n)||n<0||n>limits[i]))return false;
    if(stage==='passed'&&(hiddenMs<20000||advancedMs<20000||advancedMs>hiddenMs+1000||transitions!==2||mediaError))return false;
    const fields=['apple-check',stage,...counters];
    if(run!==undefined){
      if(typeof run!=='string'||!/^[a-f0-9]{8}$/.test(run)||!['iPad','iPhone','Other'].includes(device)||
         [clockMs,ready,network].some((n,i)=>!Number.isSafeInteger(n)||n<0||n>[37000,4,3][i]))return false;
      fields.push('#'+run,device,'clock-ms',clockMs,'ready',ready,'network',network);
    }
    return save(scope,'web',[{at:clock(),event:fields.join(' ')}]);
  }
  // The public silent manifest can arrive before the cookie or the first
  // report. It is a transport receipt only, never a playback verdict.
  const silentReads=new Map();
  function appleManifest(run,res){
    if(typeof run!=='string'||!/^[a-f0-9]{8}$/.test(run))return;
    const now=clock();
    if(silentReads.get(run)>now)return;
    silentReads.set(run,now+120000);
    if(silentReads.size>1024)silentReads.delete(silentReads.keys().next().value);
    const record=status=>save('Apple check','server',[{at:clock(),event:'apple-check manifest '+status+' #'+run}]);
    res.once('finish',()=>record(res.statusCode));
    res.once('close',()=>{if(!res.writableFinished)record('interrupted')});
  }
  // The server skips HEAD probes. Count a native playlist and each song's
  // first segment once, even if Safari repeats GETs with different ranges.
  // Keep only bounded, in-memory fingerprints. No path or ID enters SQLite.
  const appleReads=new Map();
  function observeApple(scope,route,res){
    const match=/^\/hub\/apple-queue\/[a-f0-9]{32}\/(queue\.m3u8|timeline\.json|\d{1,2}-(\d{1,4})\.ts)$/.exec(route);
    if(!match)return;
    const area=match[1]==='queue.m3u8'?'apple-manifest':match[1]==='timeline.json'?'apple-timeline':'apple-segment';
    const first=area==='apple-manifest'||match[2]==='0';
    function record(code){
      const success=code>0&&code<400;
      if(success&&!first)return;
      // Collapse repeated failure polls by scope, stage and status for a minute.
      const key=success?createHash('sha256').update(scope+route).digest('hex'):scope+area+code;
      const now=clock();
      if(appleReads.get(key)>now)return;
      appleReads.delete(key);
      if(appleReads.size>=1024)appleReads.delete(appleReads.keys().next().value);
      appleReads.set(key,now+(success?15:1)*60000);
      const event=area+(code?(success?' response ':' failed ')+code:' interrupted');
      save(scope,'server',[{at:now,event}]);
    }
    res.once('finish',()=>record(res.statusCode));
    if(first)res.once('close',()=>{if(!res.writableFinished)record(0)});
  }
  function observe(scope,route,res,appleFile=false,nativeRead=null){
    if(route.startsWith('/hub/apple-queue/'))return observeApple(scope,route,res);
    const area=requests.get(route)||failures.get(route);
    if(!area)return;
    const start=clock();
    res.once('finish',()=>{
      const code=res.statusCode;
      if(code<400&&!requests.has(route))return;
      let event=area+(code>=400?' failed ':' response ')+code;
      // Android probes the optional linked cache with a direct GET before
      // falling back locally. Keep real web playback failures distinct.
      if(route==='/local-audio'&&code===404&&['android-range','android-file'].includes(nativeRead))
        event='audio-cache miss 404 '+nativeRead;
      if((route==='/hub/downloads'||route==='/hub/radio') && res.jplayOperation)event+=' '+res.jplayOperation;
      if(appleFile&&route==='/local-audio'&&code<400){
        // A successful two-byte Safari probe alone does not mean that
        // playback started. Record transfer size, never its path or URL.
        const bytes=Number(res.getHeader('Content-Length'));
        if(Number.isSafeInteger(bytes)&&bytes>=0)event+=' apple-file '+bytes+' bytes '+Math.max(0,clock()-start)+' ms';
      }
      save(scope,'server',[{at:clock(),event}]);
    });
    if(requests.has(route))res.once('close',()=>{
      if(!res.writableFinished)save(scope,'server',[{at:clock(),event:area+' interrupted'}]);
    });
  }
  // Called only with action/reason labels validated by createPreloadLog.
  function preload(at,scope,action,reason,host){
    const provider=hosts.get(host);
    save(scope,'server',[{at,event:'preload '+action+(reason?' '+reason:'')+(provider?' '+provider:'')}]);
  }
  // /hub/request and /hub/youtube-public can return HTTP 200 for an upstream failure.
  function source(scope,host,result){
    const provider=hosts.get(host);
    if(!provider)return;
    let detail;
    if(host==='catalog'){
      if(!['ok','empty','cooldown','quota','disabled','unavailable','denied'].includes(result.status))return;
      detail=result.status+(result.cached===true?' cached':'');
    }else if(result.error)detail=/timed? ?out/i.test(result.error)?'timeout':'network';
    else if(Number.isInteger(result.status)&&result.status>=400&&result.status<=599)detail='failed '+result.status;
    else return;
    save(scope,'server',[{at:clock(),event:'source '+provider+' '+detail}]);
  }
  function latest({before,scope,minutes=1440,search='',history}){
    if((before!==undefined&&(!Number.isSafeInteger(before)||before<1))||
        (scope&&(typeof scope!=='string'||!scopePattern.test(scope)))||
        ![10,60,1440].includes(minutes)||typeof search!=='string'||search.length>80)
      throw Object.assign(Error('Invalid log filter'),{code:400});
    const now=clock(),limit=history===true?1000:100;
    const filter=scope?' AND scope=?':'';
    const text=search.trim().toLowerCase();
    const query=db.prepare(`SELECT id,at,scope,source,event FROM user_events
      WHERE id<? AND at>?${filter}${text?' AND instr(lower(event),?)>0':''}
      ORDER BY id DESC LIMIT ?`);
    const events=query.all(before??Number.MAX_SAFE_INTEGER,now-minutes*60000,
      ...(scope?[scope]:[]),...(text?[text]:[]),limit+1);
    const more=events.length>limit;
    if(more)events.pop();
    const result={admin:true,events,more};
    if(before===undefined){
      // Resolve current names at read time. They are never part of an event,
      // or sent for users who have no diagnostics in the retention window.
      const names=new Map(profiles.all().map(row=>[accountScope(row.id),row.display_name]));
      result.scopes=scopes.all(now-day).map(({scope})=>({scope,name:names.get(scope)||scope}));
    }
    return result;
  }
  return {prune,receive,appleCheck,appleManifest,observe,preload,source,latest};
}

module.exports={createUserLog};
