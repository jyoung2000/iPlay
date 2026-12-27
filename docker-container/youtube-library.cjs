'use strict';
// Metadata only. Neither Google credentials nor playable provider URLs leave
// this module. The linked phone gets existing, verified local library keys.
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,createCipheriv,createDecipheriv,createHash}=require('node:crypto');
const {createMatching}=require('./youtube-matches.cjs');
const {googleRequest}=require('./google-http.cjs');
const {readMusicPage}=require('./youtube-music.cjs');
const {youtubeAccounts:createYoutubeAccounts}=require('./youtube-accounts.cjs');
// Cold searches can require an OAuth refresh followed by two separate Google requests.
const tokenMs=10000,pageMs=8000,catalogWaitMs=tokenMs+2*pageMs+1000;
const scope='https://www.googleapis.com/auth/youtube.readonly';
const consentScope='openid email '+scope;
// Separate from the credentials for any listener or linked library. Only an
// explicit admin connection can enable this public metadata provider.
const catalogId='oauth:public-catalog';
const CATALOG_SCOPE='catalog';
const catalogGrantId=id=>'ytcat:'+id;
const isCatalogGrant=id=>id===catalogId||(typeof id==='string'&&id.startsWith('ytcat:'));
class RevokedGrant extends Error{}
const nonce=()=>randomBytes(32).toString('base64url');
const signInFailure=signInIssue=>{throw Object.assign(Error('Could not connect YouTube'),{signInIssue})};
const reject=()=>{throw Error('Could not connect YouTube')};

function youtubeLibrary(db,root,request=googleRequest,now=Date.now,report=()=>{}){
  // Log only fixed stages, durations and status codes. Never log URLs, query
  // text, provider response bodies, tokens or account identifiers.
  async function google(stage,address,options,timeout){
    const start=Date.now(),signal=AbortSignal.timeout(timeout),timing={};
    let status='network';
    try{
      const response=await request(address,{...options,redirect:'error',signal,timing});
      status=response.status;
      // A rejected refresh grant requires a fresh account choice. Network
      // errors, quotas, and an expired access token alone do not.
      if(stage==='refresh'&&status===400&&(await response.json())?.error==='invalid_grant'){
        const error=new RevokedGrant('YouTube connection expired');error.accountScoped=true;throw error;
      }
      if(!response.ok){
        let detail=null;try{detail=await response.json()}catch{}
        const error=Error('Could not connect YouTube');
        error.status=status;
        error.reason=String(detail?.error?.errors?.[0]?.reason||detail?.error?.status||'');
        error.accountScoped=status===429||status===401||(status===403&&/quota|rate|limit|daily/i.test(error.reason));
        throw error;
      }
      const data=await response.json();
      return data;
    }catch(error){
      if(signal.aborted||error.name==='TimeoutError')status='timeout';
      else if(status===200)status='invalid';
      throw error;
    }finally{
      report({stage,status,ms:Date.now()-start,...timing});
    }
  }
  db.exec('CREATE TABLE IF NOT EXISTS youtube_credentials(id TEXT PRIMARY KEY, sealed BLOB NOT NULL)');
  const read=db.prepare('SELECT sealed FROM youtube_credentials WHERE id=?');
  let key;
  function localKey(){
    const file=path.join(root,'.youtube-key');
    if(!key){
      if(!fs.existsSync(file)&&!db.prepare('SELECT 1 FROM youtube_credentials LIMIT 1').get())
        fs.writeFileSync(file,randomBytes(32),{flag:'wx',mode:0o600});
      key=fs.readFileSync(file);
    }
    return key;
  }
  function get(id){
    const value=read.get(id)?.sealed;
    if(!value)return null;
    const d=createDecipheriv('aes-256-gcm',localKey(),value.subarray(0,12));
    d.setAAD(Buffer.from(id));
    d.setAuthTag(value.subarray(12,28));
    return JSON.parse(Buffer.concat([d.update(value.subarray(28)),d.final()]).toString());
  }
  function put(id,data){
    if(!data)return db.prepare('DELETE FROM youtube_credentials WHERE id=?').run(id);
    const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',localKey(),iv);
    c.setAAD(Buffer.from(id));
    const encrypted=Buffer.concat([c.update(JSON.stringify(data)),c.final()]);
    db.prepare('INSERT OR REPLACE INTO youtube_credentials VALUES(?,?)').run(id,Buffer.concat([iv,c.getAuthTag(),encrypted]));
  }
  const catalogAccounts=createYoutubeAccounts(db);
  const attempts=new Map(),access=new Map(),refreshing=new Map();
  let spreadCursor=0;
  let settings;
  // A damaged or missing secrets file must never prevent the music server starting.
  try{settings=get('server')||{}}catch{settings={}}
  const matching=createMatching(load);
  function catalogGrantList(){
    const snap=catalogAccounts.snapshot(CATALOG_SCOPE);
    const connected=snap.accounts.filter(a=>read.get(catalogGrantId(a.id)));
    const ordered=snap.activeId&&connected.some(a=>a.id===snap.activeId)
      ?[snap.activeId,...connected.filter(a=>a.id!==snap.activeId).map(a=>a.id)]
      :connected.map(a=>a.id);
    return {snap,ordered:ordered.map(catalogGrantId),legacy:!!read.get(catalogId)&&!ordered.length};
  }
  function catalogCandidates(grants){
    const ordered=grants.ordered.length?grants.ordered:[catalogId];
    if(!grants.snap.spread||ordered.length<2)return ordered;
    // Split searches only across signed-in accounts that are not known to be
    // cooling down or needing a fresh sign-in. Each search still uses one
    // account for its token refresh and both YouTube requests.
    const healthy=ordered.filter(id=>{
      if(id===catalogId)return true;
      const health=grants.snap.accounts.find(a=>a.id===id.slice(6))?.health?.docker;
      if(!health)return true;
      if(health.cooldownUntil&&health.cooldownUntil>now())return false;
      return health.state!=='needs_sign_in'&&health.state!=='expired';
    });
    const pool=healthy.length?healthy:ordered;
    const start=spreadCursor++%pool.length;
    return [...pool.slice(start),...pool.slice(0,start)];
  }
  const catalogConnected=()=>!!settings.clientId&&(!!read.get(catalogId)||catalogGrantList().ordered.length>0);
  const publicEnabled=()=>settings.publicCatalog===true&&(!!settings.apiKey||catalogConnected());
  const catalog=new Map(),pending=new Map();
  const pacific=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',dateStyle:'short'});
  // Keep just timestamps and quota days on disk, never what anyone searched.
  db.exec('CREATE TABLE IF NOT EXISTS youtube_public_requests(at INTEGER NOT NULL,day TEXT NOT NULL)');
  const expire=db.prepare('DELETE FROM youtube_public_requests WHERE day<>? AND at<=?');
  const reserve=db.prepare(`INSERT INTO youtube_public_requests SELECT ?,?
    WHERE (SELECT count(*) FROM youtube_public_requests WHERE at>?)<8
      AND (SELECT count(*) FROM youtube_public_requests WHERE day=?)<90`);
  async function publicVideos(config,q){
    const time=now(),day=pacific.format(time);
    expire.run(day,time-60000);
    if(!reserve.run(time,day,time-60000,day).changes)return [];
    const catalog=catalogConnected();
    const grants=catalog?catalogGrantList():null;
    const candidates=grants?catalogCandidates(grants):[];
    if(!catalog&&!config.apiKey)return [];
    if(config!==settings)return [];
    async function page(resource,params,headers){
      const {items}=await google(resource,'https://youtube.googleapis.com/youtube/v3/'+resource+'?'+new URLSearchParams(params),{headers},pageMs);
      if(config!==settings)return [];
      return Array.isArray(items)?items.slice(0,10):[];
    }
    async function fetchWith(headers){
      const results=await page('search',{part:'snippet',type:'video',videoCategoryId:'10',q,
        maxResults:'10',fields:'items(id/videoId)'},headers);
      const ids=new Set(results.map(row=>row?.id?.videoId).filter(id=>typeof id==='string'&&/^[\w-]{11}$/.test(id)));
      if(!ids.size||config!==settings)return [];
      const videos=await page('videos',{part:'snippet,contentDetails,status',id:[...ids].join(','),
        fields:'items(id,snippet(title,channelId,channelTitle,publishedAt,liveBroadcastContent),contentDetails(duration),status(privacyStatus,uploadStatus))'},headers);
      const rows=new Map();
      for(const video of videos){
        const {id,snippet:s,status,contentDetails}=video||{};
        if(!ids.has(id)||status?.privacyStatus!=='public'||status.uploadStatus!=='processed'||
          (s?.liveBroadcastContent&&s.liveBroadcastContent!=='none')||
          typeof s?.title!=='string'||!s.title.trim()||typeof s.channelTitle!=='string'||!s.channelTitle.trim()||
          typeof s?.channelId!=='string'||!/^UC[\w-]{22}$/.test(s.channelId))continue;
        const parts=/^PT(?:(\d{1,2})H)?(?:(\d{1,2})M)?(?:(\d{1,2})S)?$/.exec(contentDetails?.duration);
        if(!parts)continue;
        const duration=(Number(parts[1])||0)*3600+(Number(parts[2])||0)*60+(Number(parts[3])||0);
        if(!duration)continue;
        const publishedAt=typeof s.publishedAt==='string'&&Number.isFinite(Date.parse(s.publishedAt))?new Date(s.publishedAt).toISOString():'';
        rows.set(id,{id,title:s.title.trim().slice(0,240),channelId:s.channelId,channelTitle:s.channelTitle.trim().slice(0,120),
          publishedAt,duration,thumbnail:'https://i.ytimg.com/vi/'+id+'/hqdefault.jpg'});
      }
      return [...ids].filter(id=>rows.has(id)).map(id=>rows.get(id));
    }
    if(!catalog)return fetchWith({'X-Goog-Api-Key':config.apiKey});
    let lastError;
    for(let i=0;i<candidates.length;i++){
      const id=candidates[i];
      try{
        const token=await accessToken(id);
        return await fetchWith({Authorization:'Bearer '+token});
      }catch(error){
        lastError=error;
        if(!error?.accountScoped)throw error;
        if(i>=candidates.length-1)throw error;
        const snap=catalogAccounts.snapshot(CATALOG_SCOPE);
        if(id!==catalogId){
          try{catalogAccounts.mutate(CATALOG_SCOPE,snap.rev,'health',{accountId:id.slice(6),platform:'docker',
            state:error instanceof RevokedGrant?'needs_sign_in':'temporarily_unavailable',scope:'account'});}catch{}
        }
        const latest=catalogAccounts.snapshot(CATALOG_SCOPE);
        if(!latest.autoSwitch)throw error;
        if(id!==catalogId&&latest.activeId===id.slice(6)&&candidates[i+1].startsWith('ytcat:')){
          try{catalogAccounts.mutate(CATALOG_SCOPE,latest.rev,'switch',{fromAccountId:id.slice(6),
            toAccountId:candidates[i+1].slice(6),reason:error.reason||'rate-limited',platform:'docker'});}catch{}
        }
      }
    }
    throw lastError;
  }
  async function search(query,limit=10){
    if(!publicEnabled()||typeof query!=='string'||query.length>240||!Number.isInteger(limit)||limit<1)return [];
    const q=query.trim().replace(/\s+/g,' ');
    if(!q||/[\x00-\x1f\x7f]/.test(q))return [];
    const config=settings;
    const key=createHash('sha256').update(q.toLowerCase()).digest('hex');
    const hit=catalog.get(key);
    if(hit?.until>now())return hit.rows.slice(0,limit);
    let job=pending.get(key);
    if(!job){
      job=publicVideos(config,q).then(rows=>{
        if(config!==settings)return [];
        if(rows.length){
          if(catalog.size>=256)catalog.delete(catalog.keys().next().value);
          catalog.set(key,{rows,until:now()+900000});
        }
        return rows;
      }).catch(()=>[]).finally(()=>{if(pending.get(key)===job)pending.delete(key)});
      pending.set(key,job);
    }
    const rows=await job;
    return config===settings?rows.slice(0,limit):[];
  }
  function forget(id){
    put(id,null);access.delete(id);refreshing.delete(id);matching.clear(id);
    for(const [k,v] of attempts)if(v.id===id)attempts.delete(k);
  }
  function configure(input){
    const {apiKey,clientId,clientSecret,publicCatalog}=input;
    if(apiKey!==undefined||clientId!==undefined||clientSecret!==undefined||publicCatalog!==undefined){
      if((clientId===undefined)!==(clientSecret===undefined)||!!clientId!==!!clientSecret)reject();
      if(apiKey!==undefined&&(typeof apiKey!=='string'||(apiKey&&!/^[\w-]{16,200}$/.test(apiKey))))reject();
      if(clientId!==undefined&&(typeof clientId!=='string'||typeof clientSecret!=='string'||
        (clientId&&(!/^[\w-]{1,200}\.apps\.googleusercontent\.com$/.test(clientId)||!/^[\w.-]{8,256}$/.test(clientSecret)))))reject();
      const next={apiKey:apiKey??settings.apiKey,clientId:clientId??settings.clientId,clientSecret:clientSecret??settings.clientSecret};
      const rotated=next.clientId!==settings.clientId||next.clientSecret!==settings.clientSecret;
      const available=!!next.apiKey||(!rotated&&catalogConnected());
      if(publicCatalog!==undefined&&(typeof publicCatalog!=='boolean'||(publicCatalog&&!available)))reject();
      next.publicCatalog=available&&(publicCatalog??settings.publicCatalog??false);
      db.exec('BEGIN IMMEDIATE');
      try{
        if(rotated)db.exec("DELETE FROM youtube_credentials WHERE id!='server'");
        put('server',next);db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e}
      settings=next;
      catalog.clear();pending.clear();
      attempts.clear();access.clear();refreshing.clear();matching.clear();
    }
    return {key:!!settings.apiKey,oauth:!!settings.clientId,publicCatalog:publicEnabled(),
      ...(catalogConnected()&&{catalogConnected:true})};
  }
  function catalogAccount(action,origin,session,accountId){
    if(!accountId){
      if(action==='disconnect'){
        // Never silently switch back to a previous key when access is withdrawn.
        for(const account of catalogAccounts.snapshot(CATALOG_SCOPE).accounts)forget(catalogGrantId(account.id));
        configure({publicCatalog:false});
        forget(catalogId);
      }
      return account(action==='disconnect'?'status':action,catalogId,origin,session);
    }
    const id=catalogGrantId(accountId);
    if(action==='disconnect'){forget(id);return {enabled:!!settings.clientId,connected:false}}
    const snap=catalogAccounts.snapshot(CATALOG_SCOPE);
    if(!snap.accounts.some(a=>a.id===accountId))reject();
    return account(action,id,origin,session);
  }
  function catalogAccountsView(){
    migrateLegacyCatalog();
    const snap=catalogAccounts.snapshot(CATALOG_SCOPE);
    return {...snap,oauth:!!settings.clientId,publicCatalog:publicEnabled(),accounts:snap.accounts.map(a=>{
      const status=account('status',catalogGrantId(a.id),'','');
      return {...a,connected:status.connected,connectionId:status.connectionId,oauthEnabled:status.enabled};
    })};
  }
  function migrateLegacyCatalog(){
    const snap=catalogAccounts.snapshot(CATALOG_SCOPE);
    if(snap.accounts.length)return;
    let legacy;try{legacy=get(catalogId)}catch{return}
    if(!legacy)return;
    const result=catalogAccounts.mutate(CATALOG_SCOPE,snap.rev,'add',{label:'Google account'});
    put(catalogGrantId(result.added.id),legacy);
    put(catalogId,null);
  }
  // A new grant gets a fresh randomized envelope, even for the same Google
  // account. Only a non-authorizing change marker reaches the client.
  function connectionId(id){
    const sealed=read.get(id)?.sealed;
    return sealed?createHash('sha256').update(sealed).digest('base64url'):undefined;
  }
  function account(action,id,origin,session){
    if(action==='disconnect')forget(id);
    const grant=connectionId(id);
    const status={enabled:!!settings.clientId,connected:!!grant,...(grant&&id!==catalogId?{connectionId:grant}:{})};
    if(action==='status'||action==='disconnect')return status;
    if(action!=='connect'||!settings.clientId)reject();
    for(const [k,v] of attempts)if(v.until<now()||v.id===id)attempts.delete(k);
    if(attempts.size>=100)reject();
    const state=nonce(),binding=nonce(),verifier=nonce(),redirect=origin+'/hub/youtube/return';
    const attempt={binding,id,session,verifier,redirect,until:now()+600000};
    attempts.set(state,attempt);
    const query=new URLSearchParams({client_id:settings.clientId,redirect_uri:redirect,response_type:'code',
      access_type:'offline',prompt:'select_account consent',scope:consentScope,state,code_challenge_method:'S256',
      code_challenge:createHash('sha256').update(verifier).digest('base64url')});
    const url='https://accounts.google.com/o/oauth2/v2/auth?'+query;
    if(id.startsWith('phone:')||id.startsWith('ytphone:')){
      // The Android app and system browser do not share cookies. Hand the
      // browser a short-lived launch URL without the phone bearer or verifier.
      attempt.launch={ticket:nonce(),url,until:now()+90000};
      return {...status,url:origin+'/hub/youtube/launch?ticket='+attempt.launch.ticket};
    }
    return {...status,binding,url};
  }
  function launch(ticket,host,valid){
    if(typeof ticket!=='string'||!/^[-\w]{43}$/.test(ticket))reject();
    for(const attempt of attempts.values()){
      const request=attempt.launch;
      if(request?.ticket!==ticket)continue;
      if(request.until<now()||new URL(attempt.redirect).host!==host||!valid(attempt.session,attempt.id,false))reject();
      delete attempt.launch;
      return {binding:attempt.binding,url:request.url};
    }
    reject();
  }
  async function exchange(data){
    const body=new URLSearchParams({...data,client_id:settings.clientId,client_secret:settings.clientSecret});
    const result=await google(data.refresh_token?'refresh':'connect','https://oauth2.googleapis.com/token',{method:'POST',body},tokenMs);
    if(!result.access_token)reject();
    if(result.scope?!result.scope.split(' ').includes(scope):!data.refresh_token)signInFailure('permission');
    return result;
  }
  async function callback(params,binding,host,valid){
    const state=params.get('state'),attempt=attempts.get(state);
    if(!attempt||attempt.launch||attempt.binding!==binding||new URL(attempt.redirect).host!==host||attempt.until<now()||attempt.used)signInFailure('session');
    const {session,id,verifier,redirect}=attempt;
    const authorized=()=>attempts.get(state)===attempt&&attempt.until>=now()&&valid(session,id,isCatalogGrant(id));
    if(!authorized())signInFailure('session');
    attempt.used=true;
    if(params.get('error')==='access_denied')signInFailure('cancelled');
    if(!params.get('code')||params.has('error'))reject();
    const answer=await exchange({grant_type:'authorization_code',code:params.get('code'),code_verifier:verifier,redirect_uri:redirect});
    if(!authorized())signInFailure('session');
    if(!answer.refresh_token)signInFailure('offline');
    // Finish optional identity lookup before exposing a new grant to the polling UI.
    let email=null;
    if(/\bemail\b/.test(String(answer.scope||''))) {
      try{
        const info=await google('identity','https://openidconnect.googleapis.com/v1/userinfo',
          {headers:{Authorization:'Bearer '+answer.access_token}},tokenMs);
        const value=typeof info.email==='string'?info.email.trim():'';
        if(value&&value.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) email=value;
      }catch{}
    }
    // The admin can cancel, remove or restart the connection during either network call.
    if(!authorized())signInFailure('session');
    attempts.delete(state);
    if(isCatalogGrant(id)){
      const next={...settings,publicCatalog:true};
      db.exec('BEGIN IMMEDIATE');
      try{
        put(id,answer.refresh_token);put('server',next);db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e}
      settings=next;
      catalog.clear();pending.clear();
    }else{put(id,answer.refresh_token);matching.clear(id)}
    refreshing.delete(id);
    access.set(id,{token:answer.access_token,until:Date.now()+1000*(Number(answer.expires_in)-60)});
    if(email&&isCatalogGrant(id)&&id.startsWith('ytcat:')){
      try{
        const snap=catalogAccounts.snapshot(CATALOG_SCOPE), accountId=id.slice(6);
        if(snap.accounts.some(a=>a.id===accountId))catalogAccounts.mutate(CATALOG_SCOPE,snap.rev,'email',{accountId,email});
      }catch{}
    }
    return {phone:id.startsWith('phone:')||id.startsWith('ytphone:'),...(email?{email,grant:id}:{})};
  }
  async function accessToken(id){
    const refresh=get(id);
    if(!refresh)reject();
    const current=access.get(id);
    if(current?.until>Date.now())return current.token;
    // Different queries on a cold server need only one refresh per grant.
    // Replacing or revoking a grant invalidates any late response.
    if(refreshing.has(id))return refreshing.get(id);
    const job=exchange({grant_type:'refresh_token',refresh_token:refresh}).then(answer=>{
      if(refreshing.get(id)!==job||get(id)!==refresh)reject();
      access.set(id,{token:answer.access_token,until:Date.now()+1000*(Number(answer.expires_in)-60)});
      return answer.access_token;
    }).catch(error=>{
      // Never clear a newer grant or a pending choice. The server's
      // independent catalog connection is managed only by the admin.
      if(error instanceof RevokedGrant&&!isCatalogGrant(id)&&refreshing.get(id)===job&&get(id)===refresh){
        put(id,null);access.delete(id);matching.clear(id);
      }
      throw error;
    }).finally(()=>{if(refreshing.get(id)===job)refreshing.delete(id)});
    refreshing.set(id,job);
    return job;
  }
  async function load(id,ids){
    const headers={};
    if(read.get(id)){
      headers.Authorization='Bearer '+await accessToken(id);
    }else if(settings.apiKey)headers['X-Goog-Api-Key']=settings.apiKey;
    else reject();
    const query=new URLSearchParams({part:'snippet,contentDetails',fields:'items(id,snippet(title,channelTitle),contentDetails(duration))',id:ids.join(',')});
    const result=await google('match','https://youtube.googleapis.com/youtube/v3/videos?'+query,{headers},pageMs);
    return result.items;
  }
  async function music(id,input,authorized){
    // Never fall back to the catalog or API key for a private collection.
    if(!id||id===catalogId||id==='server'||id==='shared'||!settings.clientId)reject();
    const grant=connectionId(id);
    if(!grant||(input.connectionId!==undefined&&input.connectionId!==grant))reject();
    function verify(){
      if(!authorized()||connectionId(id)!==grant)reject();
    }
    verify();
    const headers={Authorization:'Bearer '+await accessToken(id)};
    const answer=await readMusicPage(input,async(resource,params)=>{
      verify();
      const query=new URLSearchParams(params);
      return google(resource,'https://youtube.googleapis.com/youtube/v3/'+resource+'?'+query,{headers},pageMs);
    });
    verify();
    return answer;
  }
  // A browser can use already verified, local matches from its own linked
  // phone. It cannot initiate metadata reads using the phone's credentials.
  function matches(id,state,worker,allowLookup=true){
    if(!settings.apiKey&&(!settings.clientId||!read.get(id)))return [];
    try{return matching.find(id,state,worker(),allowLookup)}catch{return []}
  }
  try{migrateLegacyCatalog()}catch{}
  return {configure,account,catalogAccount,catalogAccountsView,launch,callback,music,matches,publicEnabled,search};
}
module.exports={youtubeLibrary,catalogWaitMs};
