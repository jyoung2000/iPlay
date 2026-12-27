'use strict';
const {randomBytes,createHmac}=require('node:crypto');

// Never write a provider message, URL, title, login, device token or path.
// Short installation-specific IDs let admins follow a track across restarts.
const actions=new Set(['android-range','android-file','started','cached','compressed','failed','evicted','cancelled','missing','restored','cleared','paused','resumed','limit','expired']);
const reasons=new Set(['Queue changed','User request','Cache limit reached','Limit reduced','File missing on disk',
  'Guest inactive','Removed from queue','Cache cleared','Adaptive network','Cache index unavailable','Replaced existing copy',
  'Background retry deferred.']);
// A phone, a browser and a lookup may supply different hosts for one video.
// Never collapse signed links, playlists or private URLs.
const retrySource=url=>url.replace(/^https:\/\/(?:(?:(?:www|m)\.)?youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})$/, 'https://music.youtube.com/watch?v=$1')
  .replace(/^https:\/\/(?:(?:www|m)\.)?soundcloud\.com\/([\w-]+\/[\w-]+)\/?$/, 'https://soundcloud.com/$1');
function failure(error,url){
  const text=String(error||'');
  if(text==='Background retry deferred.')return text;
  if(/ENOSPC|no space left|disk full/i.test(text))return 'Disk full';
  if(/EACCES|EPERM|EROFS|permission denied/i.test(text))return 'Storage permission denied';
  if(/cache limit|larger than|exceed.*limit/i.test(text))return 'Cache limit reached';
  if(/\b429\b|rate limit|too many requests|requests temporarily paused/i.test(text))return 'Source rate limit';
  if(/timeout|timed out|ETIMEDOUT/i.test(text))return 'Network timeout';
  if(/\b(?:403|401)\b|sign in|forbidden|private (?:video|track)|(?:video|track) is private|members.only|not available in your country|geo.restricted|not available in your region/i.test(text))return 'Source denied access';
  if(/\b(?:ECONNRESET|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ENETUNREACH)\b|temporary failure in name resolution|HTTP (?:Error )?50[0234]\b/i.test(text))return 'Network unavailable';
  if(/\b(?:404|410)\b|video (?:has been )?(?:removed|deleted)|track (?:was )?not found/i.test(text))return 'Source missing';
  if(/requested format (?:is )?not available|no (?:audio|video) formats/i.test(text))return 'No playable format';
  if(/without producing an audio file|audio file was empty|must produce exactly one audio file/i.test(text))return 'Invalid audio output';
  if(/ffmpeg|not available in this build/i.test(text))return 'Media tool error';
  if(/^https:\/\/(?:www\.|m\.)?soundcloud\.com\//.test(url||''))return 'SoundCloud transfer failed';
  return 'Source unavailable';
}
function createPreloadLog(db,onEvent){
  db.exec('CREATE TABLE IF NOT EXISTS preload_events(id INTEGER PRIMARY KEY, at INTEGER, action TEXT, scope TEXT, track TEXT, reason TEXT, bytes INTEGER)');
  db.prepare("INSERT OR IGNORE INTO meta(id,value) VALUES('preload_log_key',?)").run(randomBytes(32).toString('hex'));
  const key=db.prepare("SELECT value FROM meta WHERE id='preload_log_key'").get().value;
  const label=(s,n)=>createHmac('sha256',key).update(s).digest('hex').slice(0,n);
  const save=db.prepare('INSERT INTO preload_events(at,action,scope,track,reason,bytes) VALUES(?,?,?,?,?,?)');
  db.exec('CREATE INDEX IF NOT EXISTS preload_time ON preload_events(at)');
  const trim=db.prepare('DELETE FROM preload_events WHERE at<=?');
  const read=db.prepare('SELECT * FROM preload_events WHERE at>? AND id<? ORDER BY id DESC LIMIT ?');
  const day=86400000;
  // A browser, phone and server fill pass can request the same cache entry.
  // Remember recent source failures across all three, even after the worker's
  // 50-job history rolls over. Reuse only the existing anonymized log IDs.
  // An expired deadline is still useful history. A broken link used to be
  // retried by the next device every two minutes, for the whole day. Keep
  // the last day's consecutive misses, bounded just like the replay query.
  // Network timeouts recover faster than an unavailable or denied source.
  const delays=new Map(), sourceMinutes=[15,60,360], networkMinutes=[2,8,30], soundCloudMinutes=[0.5,2,15,60,360];
  function trackId(scope,url){
    return label(scope+'\n'+retrySource(url),8);
  }
  function remember(at,action,scope,track,reason){
    if(!track||(action!=='failed'&&action!=='cached'))return;
    const id=scope+'\n'+track;
    if(action==='cached'){delays.delete(id);return}
    const minutes=reason==='SoundCloud transfer failed'?soundCloudMinutes:
      reason==='Network timeout'||reason==='Network unavailable'?networkMinutes:
      ['Source denied access','Source rate limit','Source unavailable','Source missing','No playable format','Invalid audio output'].includes(reason)?sourceMinutes:null;
    if(!minutes)return;
    const prior=delays.get(id);
    const attempt=prior&&prior.at>at-day&&prior.minutes===minutes?Math.min(prior.attempt+1,minutes.length-1):0;
    const until=Math.max(at+minutes[attempt]*60000,prior?.until||0);
    delays.delete(id);
    delays.set(id,{at,minutes,attempt,until});
    if(delays.size>10000)delays.delete(delays.keys().next().value);
  }
  const recent=db.prepare("SELECT at,action,scope,track,reason FROM preload_events WHERE at>? AND action IN ('failed','cached') ORDER BY id DESC LIMIT 10000");
  for(const row of recent.all(Date.now()-day).reverse())remember(row.at,row.action,row.scope,row.track,row.reason);
  function retryAt(scope,url){
    if(!delays.size)return 0;
    const until=delays.get(scope+'\n'+trackId(scope,url))?.until;
    return until>Date.now()?until:0;
  }
  let lastTrim=0;
  function event(action,scope,details={}){
    if(!actions.has(action)||!/^(Shared|Discovery pool|(?:Guest|Account) [a-f0-9]{6})$/.test(scope))return;
    try{
      const track=details.url?trackId(scope,details.url):null;
      const reason=action==='failed'?failure(details.error,details.url):reasons.has(details.reason)?details.reason:null;
      const bytes=Number.isSafeInteger(details.bytes)&&details.bytes>=0?details.bytes:null;
      const now=Date.now();
      remember(now,action,scope,track,reason);
      if(now-lastTrim>=60000){trim.run(now-day);lastTrim=now}
      save.run(now,action,scope,track,reason,bytes);
      let host;
      if(details.url)try{host=new URL(details.url).hostname}catch{}
      onEvent?.(now,scope,action,reason,host);
    }catch{ /* A full diagnostics database must never interrupt playback or a cache write. */ }
  }
  return {event,retryAt,latest:(before=Number.MAX_SAFE_INTEGER,limit=60)=>read.all(Date.now()-day,before,limit).map(row=>Object.fromEntries(Object.entries(row).filter(([,v])=>v!==null))),
    guestScope:id=>'Guest '+label(id,6),accountScope:id=>'Account '+label(id,6)};
}
module.exports={createPreloadLog,retrySource};
