'use strict';
// Never persist provider messages, URLs, search terms, identities or credentials.
// The only keys here are the same opaque grant ids used by youtube_credentials.
const pacific=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',dateStyle:'short'});
const dailySearchLimit=90;
function midnight(time){
  // Locate the next change of date, including 23/25 hour DST days.
  const day=pacific.format(time);
  let low=time,high=time+26*3600000;
  while(high-low>1){
    const mid=Math.floor((high+low)/2);
    if(pacific.format(mid)===day)low=mid;else high=mid;
  }
  return high;
}
function classify(error,time,oauth){
  const {status,reason}=error;
  const failure=(status,reason,scope,delay)=>({status,reason,scope,
    ...(delay&&{retryAt:time+Math.max(delay,error.retryMs||0)})});
  if(/^(quotaExceeded|dailyLimitExceeded(?:Unreg)?|QUOTA_EXCEEDED|DAILY_LIMIT_EXCEEDED)$/i.test(reason))
    return {status:'quota',reason:'quota',scope:'project',retryAt:Math.max(midnight(time),time+(error.retryMs||0))};
  if(oauth&&error.revoked)return failure('denied','needs-sign-in','account');
  // A generic 403/429, API key error or OAuth client failure says nothing
  // about a particular listener. Only explicit grant failures may switch.
  if(oauth&&error.dataApi&&status===401)return failure('denied','expired','account',60000);
  if(oauth&&error.dataApi&&reason==='userRateLimitExceeded')return failure('cooldown','rate-limited','account',60000);
  if(status===429||reason==='rateLimitExceeded'||reason==='RESOURCE_EXHAUSTED')
    return failure('cooldown','rate-limited','project',60000);
  if(status===401||status===403||error.signInIssue==='permission')return failure('denied','denied','project',300000);
  const timeout=error.name==='TimeoutError'||error.code==='ETIMEDOUT'||error.timedOut;
  return failure('unavailable',timeout?'timeout':'unavailable','network',30000);
}
function youtubeHealth(db,now){
  db.exec(`CREATE TABLE IF NOT EXISTS youtube_diagnostics(
    id TEXT PRIMARY KEY, day TEXT, requestsToday INTEGER DEFAULT 0, inFlight INTEGER DEFAULT 0,
    lastSuccess INTEGER, lastFailure INTEGER, reason TEXT, scope TEXT, cooldownUntil INTEGER);
    UPDATE youtube_diagnostics SET inFlight=0 WHERE inFlight<>0;
    -- Profile revocation keeps only safe diagnostics until explicit removal.
    CREATE TABLE IF NOT EXISTS youtube_catalog_pause(id INTEGER PRIMARY KEY,status TEXT,until INTEGER);
    CREATE TABLE IF NOT EXISTS youtube_public_requests(at INTEGER NOT NULL,day TEXT NOT NULL)`);
  const row=db.prepare('SELECT * FROM youtube_diagnostics WHERE id=?');
  const clear=db.prepare('DELETE FROM youtube_diagnostics WHERE id=?');
  const start=db.prepare(`INSERT INTO youtube_diagnostics(id,inFlight) VALUES(?,1)
    ON CONFLICT(id) DO UPDATE SET inFlight=inFlight+1`);
  const count=db.prepare(`UPDATE youtube_diagnostics SET requestsToday=CASE WHEN day=? THEN requestsToday+1 ELSE 1 END,day=? WHERE id=?`);
  const finish=db.prepare('UPDATE youtube_diagnostics SET inFlight=max(0,inFlight-1) WHERE id=?');
  const success=db.prepare('UPDATE youtube_diagnostics SET lastSuccess=?,scope=NULL,cooldownUntil=NULL WHERE id=?');
  const failure=db.prepare('UPDATE youtube_diagnostics SET lastFailure=?,reason=?,scope=?,cooldownUntil=? WHERE id=?');
  // In-flight grants can finish in either order. Keep a live quota marker
  // and the longest deadline, including a Retry-After beyond midnight.
  const pause=db.prepare(`INSERT INTO youtube_catalog_pause VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET
    status=CASE WHEN status='quota' AND until>? THEN status
      WHEN excluded.status='quota' OR excluded.until>=until THEN excluded.status ELSE status END,
    until=max(until,excluded.until)`);
  const gate=db.prepare('SELECT status,until AS retryAt FROM youtube_catalog_pause WHERE until>?');
  const expire=db.prepare('DELETE FROM youtube_public_requests WHERE day<>? AND at<=?');
  const daily=db.prepare('SELECT count(*) AS n FROM youtube_public_requests WHERE day=?');
  const reserve=db.prepare(`INSERT INTO youtube_public_requests SELECT ?,?
    WHERE (SELECT count(*) FROM youtube_public_requests WHERE at>?)<?
      AND (SELECT count(*) FROM youtube_public_requests WHERE day=?)<?`);
  const oldest=db.prepare('SELECT at FROM youtube_public_requests WHERE at>? ORDER BY at DESC LIMIT 1 OFFSET ?');
  function budget(background){
    const time=now(),day=pacific.format(time),minute=background?6:8,limit=background?80:dailySearchLimit;
    expire.run(day,time-60000);
    if(reserve.run(time,day,time-60000,minute,day,limit).changes)return null;
    const used=daily.get(day).n;
    if(used>=limit)return {status:used>=dailySearchLimit?'quota':'cooldown',retryAt:midnight(time)};
    return {status:'cooldown',retryAt:oldest.get(time-60000,minute-1).at+60000};
  }
  function searchBudget(){
    return {used:daily.get(pacific.format(now())).n,limit:dailySearchLimit};
  }
  function quotaUntil(budget=searchBudget()){
    const time=now(),blocked=gate.get(time);
    if(blocked?.status==='quota')return blocked.retryAt;
    if(budget.used>=budget.limit)return midnight(time);
  }
  function diagnostics(id){
    const r=row.get(id),time=now();
    return {requestsToday:r?.day===pacific.format(time)?r.requestsToday:0,inFlight:r?.inFlight||0,
      ...(r?.lastSuccess!=null&&{lastSuccess:r.lastSuccess}),...(r?.lastFailure!=null&&{lastFailure:r.lastFailure}),
      ...(r?.reason&&{reason:r.reason}),...(r?.cooldownUntil>time&&{cooldownUntil:r.cooldownUntil})};
  }
  function docker(id,previous){
    const r=row.get(id);
    if(!r)return previous;
    const checkedAt=r.scope?r.lastFailure:r.lastSuccess;
    if(checkedAt==null||previous?.checkedAt>checkedAt)return previous;
    const state=!r.scope?'available':r.reason==='needs-sign-in'?'needs_sign_in':'temporarily_unavailable';
    return {state,scope:r.scope||'account',checkedAt,seenAt:checkedAt,...(r.cooldownUntil>now()&&{cooldownUntil:r.cooldownUntil})};
  }
  function failed(id,error,catalog,privateKey=false){
    const time=now(),issue=classify(error,time,!!id);
    if(id)failure.run(time,issue.reason,issue.scope,issue.retryAt||null,id);
    if(!privateKey&&(issue.status==='quota'||(catalog&&issue.scope!=='account'))){
      pause.run(issue.status,issue.retryAt,time);
      return {...issue,...gate.get(time)};
    }
    return issue;
  }
  function revoked(id){
    db.prepare(`UPDATE youtube_diagnostics SET inFlight=0,lastFailure=?,reason='needs-sign-in',
      scope='account',cooldownUntil=NULL WHERE id=?`).run(now(),id);
  }
  return {diagnostics,docker,budget,searchBudget,quotaUntil,failed,revoked,blocked:()=>gate.get(now()),
    begin:id=>{if(id)start.run(id)},count:id=>{if(id){const day=pacific.format(now());count.run(day,day,id)}},
    end:id=>{if(id)finish.run(id)},success:id=>{if(id)success.run(now(),id)},clear:id=>clear.run(id)};
}
module.exports={youtubeHealth};
