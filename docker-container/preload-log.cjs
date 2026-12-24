'use strict';
const {randomBytes,createHmac}=require('node:crypto');

// Never write a provider message, URL, title, login, device token or path.
// Short installation-specific IDs let admins follow a track across restarts.
const actions=new Set(['android-range','android-file','started','cached','compressed','failed','evicted','cancelled','missing','restored','cleared','paused','resumed','limit','expired']);
const reasons=new Set(['Queue changed','User request','Cache limit reached','Limit reduced','File missing on disk',
  'Guest inactive','Removed from queue','Cache cleared','Adaptive network','Cache index unavailable','Replaced existing copy']);
function failure(error){
  const text=String(error||'');
  if(/ENOSPC|no space left|disk full/i.test(text))return 'Disk full';
  if(/EACCES|EPERM|EROFS|permission denied/i.test(text))return 'Storage permission denied';
  if(/cache limit|larger than|exceed.*limit/i.test(text))return 'Cache limit reached';
  if(/429|rate limit/i.test(text))return 'Source rate limit';
  if(/timeout|timed out|ETIMEDOUT/i.test(text))return 'Network timeout';
  if(/403|401|sign in|forbidden/i.test(text))return 'Source denied access';
  if(/ffmpeg|not available in this build/i.test(text))return 'Media tool error';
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
  const delays=new Map(), maximum=15*60000;
  function remember(at,action,scope,track,reason){
    if(!track||(action!=='failed'&&action!=='cached'))return;
    const id=scope+'\n'+track;
    delays.delete(id);
    if(action==='cached')return;
    const ms=reason==='Source denied access'||reason==='Source rate limit'?maximum:
      reason==='Source unavailable'||reason==='Network timeout'?120000:0;
    if(ms)delays.set(id,at+ms);
    if(delays.size>10000)delays.delete(delays.keys().next().value);
  }
  const recent=db.prepare("SELECT at,action,scope,track,reason FROM preload_events WHERE at>? AND action IN ('failed','cached') ORDER BY id DESC LIMIT 10000");
  for(const row of recent.all(Date.now()-maximum).reverse())remember(row.at,row.action,row.scope,row.track,row.reason);
  function retryAt(scope,url){
    if(!delays.size)return 0;
    const id=scope+'\n'+label(scope+'\n'+url,8);
    const until=delays.get(id);
    if(until>Date.now())return until;
    if(until)delays.delete(id);
    return 0;
  }
  let lastTrim=0;
  function event(action,scope,details={}){
    if(!actions.has(action)||!/^(Shared|Discovery pool|(?:Guest|Account) [a-f0-9]{6})$/.test(scope))return;
    try{
      const track=details.url?label(scope+'\n'+details.url,8):null;
      const reason=action==='failed'?failure(details.error):reasons.has(details.reason)?details.reason:null;
      const bytes=Number.isSafeInteger(details.bytes)&&details.bytes>=0?details.bytes:null;
      const now=Date.now();
      remember(now,action,scope,track,reason);
      if(now-lastTrim>=60000){trim.run(now-day);lastTrim=now}
      save.run(now,action,scope,track,reason,bytes);
      onEvent?.(now,scope,action,reason);
    }catch{ /* A full diagnostics database must never interrupt playback or a cache write. */ }
  }
  return {event,retryAt,latest:(before=Number.MAX_SAFE_INTEGER,limit=60)=>read.all(Date.now()-day,before,limit).map(row=>Object.fromEntries(Object.entries(row).filter(([,v])=>v!==null))),
    guestScope:id=>'Guest '+label(id,6),accountScope:id=>'Account '+label(id,6)};
}
module.exports={createPreloadLog};
