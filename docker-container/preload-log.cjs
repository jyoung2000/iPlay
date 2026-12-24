'use strict';
const {randomBytes,createHmac}=require('node:crypto');

// Never write a provider message, URL, title, login, device token or path.
// Short installation-specific IDs let admins follow a track across restarts.
const actions=new Set(['started','cached','compressed','failed','evicted','cancelled','missing','restored','cleared','paused','resumed','limit','expired']);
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
function createPreloadLog(db){
  db.exec('CREATE TABLE IF NOT EXISTS preload_events(id INTEGER PRIMARY KEY, at INTEGER, action TEXT, scope TEXT, track TEXT, reason TEXT, bytes INTEGER)');
  db.prepare("INSERT OR IGNORE INTO meta(id,value) VALUES('preload_log_key',?)").run(randomBytes(32).toString('hex'));
  const key=db.prepare("SELECT value FROM meta WHERE id='preload_log_key'").get().value;
  const label=(s,n)=>createHmac('sha256',key).update(s).digest('hex').slice(0,n);
  const save=db.prepare('INSERT INTO preload_events(at,action,scope,track,reason,bytes) VALUES(?,?,?,?,?,?)');
  const trim=db.prepare('DELETE FROM preload_events WHERE id<=?');
  const read=db.prepare('SELECT * FROM preload_events ORDER BY id DESC LIMIT 60');
  function event(action,scope,details={}){
    if(!actions.has(action)||!/^(Shared|(?:Guest|Account) [a-f0-9]{6})$/.test(scope))return;
    try{
      const track=details.url?label(scope+'\n'+details.url,8):null;
      const reason=action==='failed'?failure(details.error):reasons.has(details.reason)?details.reason:null;
      const bytes=Number.isSafeInteger(details.bytes)&&details.bytes>=0?details.bytes:null;
      const row=save.run(Date.now(),action,scope,track,reason,bytes);
      if(row.lastInsertRowid>240)trim.run(row.lastInsertRowid-240);
    }catch{ /* A full diagnostics database must never interrupt playback or a cache write. */ }
  }
  return {event,latest:()=>read.all().map(row=>Object.fromEntries(Object.entries(row).filter(([,v])=>v!==null))),
    guestScope:id=>'Guest '+label(id,6),accountScope:id=>'Account '+label(id,6)};
}
module.exports={createPreloadLog};
