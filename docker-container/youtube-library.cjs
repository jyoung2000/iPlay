'use strict';
// Metadata only. Neither Google credentials nor playable provider URLs leave
// this module. The linked phone gets existing, verified local library keys.
const {randomBytes,createHash}=require('node:crypto');
const {createMatching}=require('./youtube-matches.cjs');
const {googleRequest}=require('./google-http.cjs');
const {readMusicPage}=require('./youtube-music.cjs');
const {youtubeAccounts:createYoutubeAccounts}=require('./youtube-accounts.cjs');
// Cold searches can require an OAuth refresh followed by two separate Google requests.
const tokenMs=10000,pageMs=8000,catalogWaitMs=tokenMs+2*pageMs+1000;
// Background playlist reads can include a cold DNS lookup and TLS handshake.
// Keep foreground catalog and interactive import deadlines independent.
const watchPageMs=15000;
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
  // The hub is the only OAuth executor. Phone and browser grants remain
  // separate, but requests against the same saved account share one lane.
  const lanes=new Map();
  async function withGrant(id,valid,work) {
    const key=(id||'catalog-key').replace(/^ytphone:/,'yt:');
    const previous=lanes.get(key);
    if(previous && previous.depth>=24) reject();
    let release;
    const turn={depth:(previous?.depth||0)+1,done:new Promise(done=>{release=done})};
    lanes.set(key,turn);
    const queued=Date.now();
    try{
      if(previous)await previous.done;
      if(Date.now()-queued>25000||!valid())reject();
      return await work();
    }finally{
      if(lanes.get(key)===turn)lanes.delete(key);
      release();
    }
  }
  async function google(stage,address,options,timeout){
    const start=Date.now(),signal=AbortSignal.timeout(timeout),timing={};
    let status='network';
    try{
      const response=await request(address,{...options,redirect:'error',signal,timing});
      status=response.status;
      if(!response.ok){
        let detail=null;try{detail=await response.json()}catch{}
        const revoked=stage==='refresh'&&status===400&&detail?.error==='invalid_grant';
        const error=revoked?new RevokedGrant('YouTube connection expired'):Error('Could not connect YouTube');
        error.status=status;
        const after=response.headers?.get('retry-after');
        if(after) {
          const ms=/^\d+$/.test(after)?Number(after)*1000:Date.parse(after)-now();
          if(Number.isSafeInteger(ms)&&ms>0&&Number.isSafeInteger(now()+ms))error.retryMs=ms;
        }
        error.revoked=revoked;
        error.dataApi=address.startsWith('https://youtube.googleapis.com/youtube/v3/');
        const reasons=Array.isArray(detail?.error?.errors)?detail.error.errors.map(x=>x?.reason):[];
        // Project quota takes precedence over any other reason in a mixed reply.
        error.reason=revoked?'invalid_grant':reasons.find(r=>typeof r==='string'&&/^(quotaExceeded|dailyLimitExceeded(?:Unreg)?)$/i.test(r))||
          (reasons.length===1&&typeof reasons[0]==='string'?reasons[0]:detail?.error?.status);
        throw error;
      }
      return await response.json();
    }catch(error){
      if(signal.aborted||error.name==='TimeoutError'){status='timeout';error.timedOut=true}
      else if(status===200)status='invalid';
      throw error;
    }finally{
      report({stage,status,ms:Date.now()-start,...timing});
    }
  }
  const {get,put,read}=require('./provider-vault.cjs')(db,root,'youtube');
  const catalogAccounts=createYoutubeAccounts(db,{now});
  const health=require('./youtube-health.cjs').youtubeHealth(db,now);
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
  const catalogConnected=()=>!!settings.clientId&&(!!read.get(catalogId)||catalogGrantList().ordered.length>0);
  // Personal credentials are indexed exclusively by the authenticated jPlay
  // account. Never share a pending request, result or denial across profiles.
  const personalId=owner=>'yt-search:'+owner;
  function profileSearch(owner,update){
    if(!/^[\w-]{43}$/.test(owner||''))reject();
    const id=personalId(owner);
    const saved=get(id)||{};
    if(update){
      if(update.apiKey!==undefined){
        if(typeof update.apiKey!=='string'||(update.apiKey&&!/^[\w-]{16,200}$/.test(update.apiKey)))reject();
        saved.apiKey=update.apiKey;
      }
      if(update.useAccount!==undefined){
        if(typeof update.useAccount!=='boolean')reject();
        saved.useAccount=update.useAccount;
      }
      put(id,saved.apiKey||saved.useAccount?saved:null);
    }
    return {hasKey:!!saved.apiKey,useAccount:!!saved.useAccount};
  }
  function personalSearch(owner){
    if(!owner)return null;
    const id=personalId(owner), revision=connectionId(id);
    if(!revision)return null;
    const saved=get(id);
    let grantId=null;
    if(!saved.apiKey&&saved.useAccount&&settings.clientId){
      const active=catalogAccounts.snapshot(owner).activeId;
      if(active)grantId=['yt:'+owner+':'+active,'ytphone:'+owner+':'+active].find(k=>read.get(k))||null;
      if(!grantId&&read.get(owner))grantId=owner;
    }
    if(!grantId&&!saved.apiKey)return null;
    const grant=grantId&&connectionId(grantId);
    return {grantId,apiKey:saved.apiKey,scope:revision+':'+(grant||''),
      valid:()=>connectionId(id)===revision&&(!grantId||connectionId(grantId)===grant)};
  }
  const publicEnabled=owner=>!!personalSearch(owner)||(settings.publicCatalog===true&&(!!settings.apiKey||catalogConnected()));
  const personalPauses=new Map();
  const catalog=require('./youtube-lookup-cache.cjs').youtubeLookupCache(db,now),pending=new Map();
  const unavailable=(status,retryAt)=>({items:[],status,...(retryAt&&{retryAt})});
  const blocked=issue=>unavailable(issue.status,issue.retryAt);
  function unused(id){
    const {requestsToday,inFlight}=health.diagnostics(id);
    return requestsToday===0&&inFlight===0;
  }
  function candidates({snap,ordered,legacy}){
    if(legacy)ordered=[catalogId];
    if(!snap.spread&&!snap.autoSwitch)ordered=ordered.slice(0,1);
    const eligible=[],delays=[];
    for(const id of ordered){
      const saved=snap.accounts.find(a=>catalogGrantId(a.id)===id)?.health?.docker;
      const state=health.docker(id,saved);
      if(state?.cooldownUntil>now()){delays.push(state.cooldownUntil);continue}
      if(state?.state==='needs_sign_in'||state?.state==='expired')continue;
      eligible.push(id);
    }
    if(!eligible.length)return {stop:delays.length?unavailable('cooldown',Math.min(...delays)):unavailable('denied')};
    if(eligible.length===1)return {ids:eligible};
    // Rank both the first choice and the single permitted alternate. Preserve
    // the selected account (or round robin order in split mode) for ties.
    const start=snap.spread?spreadCursor%eligible.length:0;
    const ranked=eligible.map((id,index)=>({
      id,index,order:(index+eligible.length-start)%eligible.length,
      load:snap.spread?(searching.get(connectionId(id))||0):0,
      fresh:snap.autoSwitch&&unused(id)
    }));
    ranked.sort((a,b)=>a.load-b.load||Number(b.fresh)-Number(a.fresh)||a.order-b.order);
    if(snap.spread)spreadCursor=ranked[0].index+1;
    return {ids:ranked.slice(0,snap.autoSwitch?2:1).map(a=>a.id)};
  }
  function preferUnused(snap,id){
    if(!snap.autoSwitch||snap.spread||!snap.activeId||!id||id===catalogGrantId(snap.activeId))return;
    const active=catalogGrantId(snap.activeId);
    if(!read.get(active)||!health.diagnostics(active).requestsToday||!unused(id))return;
    const target=snap.accounts.find(a=>catalogGrantId(a.id)===id);
    if(target){
      catalogAccounts.mutate(CATALOG_SCOPE,snap.rev,'switch',{
        fromAccountId:snap.activeId,toAccountId:target.id,reason:'unused',platform:'docker'});
    }
  }
  // A channel check and a search are separate kinds of activity. Key by the
  // current grant marker so a reconnect cannot inherit an older request.
  const searching=new Map();
  async function publicVideos(config,q,background,current,personal){
    if(config!==settings||!current())return unavailable('disabled');
    const pause=health.blocked();
    if(pause)return blocked(pause);
    // Check the shared daily cap before selecting a grant or refreshing a token.
    // The atomic reservation in page() still handles concurrent callers.
    const until=health.quotaUntil();
    if(until)return unavailable('quota',until);
    const hold=personal&&personalPauses.get(personal.scope);
    if(hold?.retryAt>now())return blocked(hold);
    const catalog=!personal&&catalogConnected()?catalogGrantList():null;
    const {ids,stop}=personal?{ids:[personal.grantId]}:catalog?candidates(catalog):{ids:[null]};
    if(stop)return stop;
    if(catalog)preferUnused(catalog.snap,ids[0]);
    async function fetchWith(headers,page){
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
    for(const [index,id] of ids.entries()){
      const grant=id&&connectionId(id);
      const valid=()=>config===settings&&current()&&(id?grant&&connectionId(id)===grant:!!(personal?.apiKey||config.apiKey));
      if(!valid())return unavailable('disabled');
      let refusal,issue;
      function recordFailure(error){
        if(error.status===401)access.delete(id);
        issue=health.failed(id,error,true,!!personal?.apiKey);
        if(personal){
          if(personalPauses.size>=256)personalPauses.delete(personalPauses.keys().next().value);
          issue={...issue,retryAt:issue.retryAt||now()+300000};
          personalPauses.set(personal.scope,issue);
        }
      }
      async function page(resource,params,headers){
        if(!valid())reject();
        const {items}=await withGrant(id,valid,async()=>{
          // A queued request may have been admitted before the previous one
          // received a 429. Check and charge only while holding the grant.
          const hold=personal&&personalPauses.get(personal.scope);
          const retryAt=id&&health.diagnostics(id).cooldownUntil;
          refusal=health.blocked()||(hold?.retryAt>now()&&hold)||
            (retryAt>now()&&{status:'cooldown',retryAt})||
            (resource==='search'&&health.budget(background));
          if(refusal)reject();
          health.count(id);
          try{
            return await google(resource,'https://youtube.googleapis.com/youtube/v3/'+resource+'?'+new URLSearchParams(params),{headers},pageMs);
          }catch(error){
            // Publish the refusal before releasing the next waiter, even if
            // the requesting tab has since gone away. Never revive a grant.
            if(config===settings&&(!id||connectionId(id)===grant)&&(!personal||personal.valid()))recordFailure(error);
            throw error;
          }
        });
        if(!valid()||!Array.isArray(items))reject();
        return items.slice(0,10);
      }
      health.begin(id);
      if(grant)searching.set(grant,(searching.get(grant)||0)+1);
      try{
        const headers=id?{Authorization:'Bearer '+await accessToken(id)}:{'X-Goog-Api-Key':personal?.apiKey||config.apiKey};
        const items=await fetchWith(headers,page);
        if(!valid())return unavailable('disabled');
        health.success(id);
        return {items,status:items.length?'ok':'empty'};
      }catch(error){
        if(!valid())return unavailable('disabled');
        if(refusal)return blocked(refusal);
        if(!issue)recordFailure(error);
        if(personal)return blocked(issue);
        if(issue.scope!=='account'||index!==0||!ids[1])return blocked(issue);
        const latest=catalogAccounts.snapshot(CATALOG_SCOPE);
        if(!latest.autoSwitch||!read.get(ids[1])||health.blocked())return blocked(issue);
        const next=latest.accounts.find(a=>catalogGrantId(a.id)===ids[1]);
        const state=next&&health.docker(ids[1],next.health?.docker);
        if(!next||state?.cooldownUntil>now()||['needs_sign_in','expired'].includes(state?.state))return blocked(issue);
        if(latest.activeId===id.slice(6))catalogAccounts.mutate(CATALOG_SCOPE,latest.rev,'switch',{
          fromAccountId:latest.activeId,toAccountId:next.id,reason:issue.reason,platform:'docker'});
      }finally{
        if(grant){
          const remaining=searching.get(grant)-1;
          if(remaining)searching.set(grant,remaining);else searching.delete(grant);
        }
        if(id&&connectionId(id)===grant)health.end(id);
      }
    }
  }
  // Foreground work starts immediately. Allow one speculative query at a time,
  // promote a queued duplicate on demand and leave headroom in both budgets.
  let running=0;
  function schedule(){
    if(running)return;
    const next=[...pending.values()].find(job=>!job.started);
    if(next)setImmediate(()=>{if(!running)next.start(true)});
  }
  function resetCatalog(){
    catalog.clear();
    for(const job of pending.values())if(!job.started)job.resolve(unavailable('disabled'));
    pending.clear();
  }
  async function searchResult(query,limit=10,background=false,authorized=()=>true,owner){
    const personal=personalSearch(owner);
    if((!personal&&!publicEnabled())||!authorized())return unavailable('disabled');
    if(typeof query!=='string'||query.length>240||!Number.isInteger(limit)||limit<1)return unavailable('empty');
    const q=query.trim().replace(/\s+/g,' ');
    if(!q||/[\x00-\x1f\x7f]/.test(q))return unavailable('empty');
    const config=settings,key=createHash('sha256').update((personal?.scope||'shared')+'\n'+q.normalize('NFC').toLowerCase()).digest('hex');
    const copy=result=>({...result,items:result.items.slice(0,limit).map(item=>({...item}))});
    const hit=catalog.get(key,personal);
    if(hit)return {...copy(hit),cached:true};
    let job=pending.get(key);
    if(!job){
      if(background&&pending.size>=8)return unavailable('cooldown',now()+60000);
      job={clients:new Set(),started:false};
      job.promise=new Promise(resolve=>{job.resolve=resolve});
      const current=()=>pending.get(key)===job&&(!personal||personal.valid())&&[...job.clients].some(check=>check());
      job.start=async low=>{
        if(job.started||pending.get(key)!==job)return;
        running++;job.started=true;
        try{
          const result=await publicVideos(config,q,low,current,personal);
          if(!current()||config!==settings)return job.resolve(unavailable('disabled'));
          if(result.status==='ok'||result.status==='empty'){
            catalog.put(key,result,personal);
          }
          job.resolve(result);
        }catch{job.resolve(unavailable('unavailable'))}
        finally{
          if(pending.get(key)===job)pending.delete(key);
          running--;schedule();
        }
      };
      pending.set(key,job);
    }
    job.clients.add(authorized);
    if(background)schedule();else void job.start(false);
    const result=await job.promise;
    return authorized()&&(!personal||personal.valid())&&config===settings?copy(result):unavailable('disabled');
  }
  const search=async(...args)=>(await searchResult(...args)).items;
  function forget(id){
    put(id,null);health.clear(id);access.delete(id);refreshing.delete(id);matching.clear(id);
    if(isCatalogGrant(id))resetCatalog();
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
        if(rotated)db.exec("DELETE FROM youtube_credentials WHERE id!='server' AND id NOT LIKE 'yt-search:%'; DELETE FROM youtube_diagnostics");
        put('server',next);db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e}
      settings=next;
      resetCatalog();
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
    const searchBudget=health.searchBudget(),quotaUntil=health.quotaUntil(searchBudget);
    return {...snap,searchBudget,oauth:!!settings.clientId,publicCatalog:publicEnabled(),...(quotaUntil&&{quotaUntil}),accounts:snap.accounts.map(a=>{
      const id=catalogGrantId(a.id),status=account('status',id,'','');
      const docker=health.docker(id,a.health?.docker);
      return {...a,connected:status.connected,connectionId:status.connectionId,oauthEnabled:status.enabled,
        ...(docker&&{health:{...a.health,docker}}),diagnostics:{...status.diagnostics,searchesInFlight:searching.get(status.connectionId)||0}};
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
  // Probes never select another grant, run a search or return channel data.
  async function probe(id,action,authorized){
    const grant=connectionId(id);
    const valid=()=>authorized()&&connectionId(id)===grant;
    if(!valid()||!['test','retry'].includes(action))reject();
    if(!grant||!settings.clientId)return;
    const pause=health.blocked();
    if(pause?.status==='quota'||pause?.status==='cooldown')return;
    const d=health.diagnostics(id);
    if(d.inFlight||d.reason==='needs-sign-in')return;
    if(action==='retry')access.delete(id);
    health.begin(id);
    try{
      const headers={Authorization:'Bearer '+await accessToken(id)};
      if(!valid())reject();
      if(health.blocked()?.status==='quota')return;
      const query=new URLSearchParams({part:'id',mine:'true',maxResults:'1',fields:'items(id)'});
      health.count(id);
      const response=await withGrant(id,valid,()=>google('channels','https://youtube.googleapis.com/youtube/v3/channels?'+query,{headers},pageMs));
      if(!valid()||!Array.isArray(response?.items))reject();
      health.success(id);
    }catch(error){
      // A rejected profile refresh removes that exact credential in accessToken.
      // The caller may still read its disconnected status, never a replacement.
      if(error instanceof RevokedGrant&&authorized()&&!connectionId(id))return;
      if(!valid())reject();
      if(error.status===401)access.delete(id);
      health.failed(id,error,isCatalogGrant(id));
    }finally{if(connectionId(id)===grant)health.end(id)}
  }
  function account(action,id,origin,session,externalBrowser=false){
    if(action==='disconnect')forget(id);
    const grant=connectionId(id);
    const status={enabled:!!settings.clientId,connected:!!grant,...(grant&&id!==catalogId?{connectionId:grant}:{})};
    if(action==='status'&&/^yt(?:phone|cat)?:/.test(id))status.diagnostics=health.diagnostics(id);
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
    if(externalBrowser||id.startsWith('phone:')||id.startsWith('ytphone:')){
      // Native apps and the system browser have separate cookie stores. Hand the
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
      resetCatalog();
    }else{put(id,answer.refresh_token);matching.clear(id)}
    health.clear(id);
    refreshing.delete(id);
    access.set(id,{token:answer.access_token,until:Date.now()+1000*(Number(answer.expires_in)-60)});
    // A renewed public sign-in can be selected without sending or replaying any queries.
    if(id.startsWith('ytcat:'))preferUnused(catalogAccounts.snapshot(CATALOG_SCOPE),id);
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
    const job=withGrant(id,()=>get(id)===refresh,()=>exchange({grant_type:'refresh_token',refresh_token:refresh})).then(answer=>{
      if(refreshing.get(id)!==job||get(id)!==refresh)reject();
      access.set(id,{token:answer.access_token,until:Date.now()+1000*(Number(answer.expires_in)-60)});
      return answer.access_token;
    }).catch(error=>{
      // Never clear a newer grant or a pending choice. The server's
      // independent catalog connection is managed only by the admin.
      if(error instanceof RevokedGrant&&!isCatalogGrant(id)&&refreshing.get(id)===job&&get(id)===refresh){
        put(id,null);health.revoked(id);access.delete(id);matching.clear(id);
      }
      throw error;
    }).finally(()=>{if(refreshing.get(id)===job)refreshing.delete(id)});
    refreshing.set(id,job);
    return job;
  }
  async function load(id,ids){
    const grant=connectionId(id), config=settings;
    const headers={};
    if(read.get(id)){
      headers.Authorization='Bearer '+await accessToken(id);
    }else if(settings.apiKey)headers['X-Goog-Api-Key']=settings.apiKey;
    else reject();
    const query=new URLSearchParams({part:'snippet,contentDetails',fields:'items(id,snippet(title,channelTitle),contentDetails(duration))',id:ids.join(',')});
    const result=await withGrant(grant?id:null,()=>config===settings&&connectionId(id)===grant,
      ()=>google('match','https://youtube.googleapis.com/youtube/v3/videos?'+query,{headers},pageMs));
    return result.items;
  }
  async function music(id,input,authorized,{scheduled=false}={}){
    // Never fall back to the catalog or API key for a private collection.
    if(!id||id===catalogId||id==='server'||id==='shared'||!settings.clientId)reject();
    const grant=connectionId(id);
    if(!grant||(input.connectionId!==undefined&&input.connectionId!==grant))reject();
    function verify(){
      if(!authorized()||connectionId(id)!==grant)reject();
    }
    verify();
    const tracked=/^yt(?:phone)?:/.test(id);
    if(tracked)health.begin(id);
    try{
      const headers={Authorization:'Bearer '+await accessToken(id)};
      const answer=await readMusicPage(input,async(resource,params)=>{
        verify();
        const query=new URLSearchParams(params);
        if(tracked)health.count(id);
        return withGrant(id,()=>authorized()&&connectionId(id)===grant,
          ()=>google(resource,'https://youtube.googleapis.com/youtube/v3/'+resource+'?'+query,{headers},scheduled?watchPageMs:pageMs));
      });
      verify();
      if(tracked)health.success(id);
      return answer;
    }catch(error){
      verify();
      if(tracked&&(error.status||error.timedOut||error.code))health.failed(id,error,false);
      if(error.status===401)access.delete(id);
      throw error;
    }finally{if(tracked&&connectionId(id)===grant)health.end(id)}
  }
  // A browser can use already verified, local matches from its own linked
  // phone. It cannot initiate metadata reads using the phone's credentials.
  function matches(id,state,worker,allowLookup=true){
    if(!settings.apiKey&&(!settings.clientId||!read.get(id)))return [];
    try{return matching.find(id,state,worker(),allowLookup)}catch{return []}
  }
  try{migrateLegacyCatalog()}catch{}
  return {configure,profileSearch,account,catalogAccount,catalogAccountsView,launch,callback,music,matches,publicEnabled,search,searchResult,probe};
}
module.exports={youtubeLibrary,catalogWaitMs};
