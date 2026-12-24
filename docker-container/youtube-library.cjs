'use strict';
// Metadata only. Neither Google credentials nor playable provider URLs leave
// this module. The linked phone gets existing, verified local library keys.
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,createCipheriv,createDecipheriv,createHash}=require('node:crypto');
const {createMatching}=require('./youtube-matches.cjs');
const scope='https://www.googleapis.com/auth/youtube.readonly';
const nonce=()=>randomBytes(32).toString('base64url');
const reject=()=>{throw Error('Could not connect YouTube')};

function youtubeLibrary(db,root,request=fetch,now=Date.now){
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
  const attempts=new Map(),access=new Map();
  let settings;
  // A damaged or missing secrets file must never prevent the music server starting.
  try{settings=get('server')||{}}catch{settings={}}
  const matching=createMatching(load);
  // Public catalog searches are strictly API-key only. Never reuse any
  // listener's access token, private videos, likes or watch history here.
  const publicEnabled=()=>!!settings.apiKey&&settings.publicCatalog===true;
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
    const options={headers:{'X-Goog-Api-Key':config.apiKey},redirect:'error',signal:AbortSignal.timeout(6500)};
    async function page(resource,params){
      const response=await request('https://youtube.googleapis.com/youtube/v3/'+resource+'?'+new URLSearchParams(params),options);
      if(!response.ok||config!==settings)return [];
      const {items}=await response.json();
      return Array.isArray(items)?items.slice(0,10):[];
    }
    const results=await page('search',{part:'snippet',type:'video',videoCategoryId:'10',q,
      maxResults:'10',fields:'items(id/videoId)'});
    const ids=new Set(results.map(row=>row?.id?.videoId).filter(id=>typeof id==='string'&&/^[\w-]{11}$/.test(id)));
    if(!ids.size||config!==settings)return [];
    const videos=await page('videos',{part:'snippet,contentDetails,status',id:[...ids].join(','),
      fields:'items(id,snippet(title,channelId,channelTitle,publishedAt,liveBroadcastContent),contentDetails(duration),status(privacyStatus,uploadStatus))'});
    const rows=new Map();
    for(const video of videos){
      const {id,snippet:s,status,contentDetails}=video||{};
      if(!ids.has(id)||status?.privacyStatus!=='public'||status.uploadStatus!=='processed'||
        (s?.liveBroadcastContent&&s.liveBroadcastContent!=='none')||
        typeof s?.title!=='string'||!s.title.trim()||typeof s.channelTitle!=='string'||!s.channelTitle.trim()||
        typeof s.channelId!=='string'||!/^UC[\w-]{22}$/.test(s.channelId))continue;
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
    put(id,null);access.delete(id);matching.clear(id);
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
      if(publicCatalog!==undefined&&(typeof publicCatalog!=='boolean'||(publicCatalog&&!next.apiKey)))reject();
      next.publicCatalog=!!next.apiKey&&(publicCatalog??settings.publicCatalog??false);
      const rotated=next.clientId!==settings.clientId||next.clientSecret!==settings.clientSecret;
      db.exec('BEGIN IMMEDIATE');
      try{
        if(rotated)db.exec("DELETE FROM youtube_credentials WHERE id!='server'");
        put('server',next);db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e}
      settings=next;
      catalog.clear();pending.clear();
      attempts.clear();access.clear();matching.clear();
    }
    return {key:!!settings.apiKey,oauth:!!settings.clientId,publicCatalog:publicEnabled()};
  }
  function account(action,id,origin,session){
    if(action==='disconnect')forget(id);
    const status={enabled:!!settings.clientId,connected:!!read.get(id)};
    if(action==='status'||action==='disconnect')return status;
    if(action!=='connect'||!settings.clientId)reject();
    for(const [k,v] of attempts)if(v.until<Date.now()||v.id===id)attempts.delete(k);
    if(attempts.size>=100)reject();
    const state=nonce(),binding=nonce(),verifier=nonce(),redirect=origin+'/hub/youtube/return';
    attempts.set(state,{binding,id,session,verifier,redirect,until:Date.now()+600000});
    const query=new URLSearchParams({client_id:settings.clientId,redirect_uri:redirect,response_type:'code',
      access_type:'offline',prompt:'consent',scope,state,code_challenge_method:'S256',
      code_challenge:createHash('sha256').update(verifier).digest('base64url')});
    return {...status,binding,url:'https://accounts.google.com/o/oauth2/v2/auth?'+query};
  }
  async function exchange(data){
    const body=new URLSearchParams({...data,client_id:settings.clientId,client_secret:settings.clientSecret});
    const r=await request('https://oauth2.googleapis.com/token',{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!r.ok)reject();
    const result=await r.json();
    if(!result.access_token||(result.scope?!result.scope.split(' ').includes(scope):!data.refresh_token))reject();
    return result;
  }
  async function callback(params,binding,host,valid){
    const state=params.get('state'),attempt=attempts.get(state);
    if(!attempt||attempt.binding!==binding||new URL(attempt.redirect).host!==host||attempt.until<Date.now())reject();
    const {session,id,verifier,redirect}=attempt;
    if(!valid(session,id)||!params.get('code'))reject();
    const answer=await exchange({grant_type:'authorization_code',code:params.get('code'),code_verifier:verifier,redirect_uri:redirect});
    if(!answer.refresh_token||attempts.get(state)!==attempt||!valid(session,id))reject();
    attempts.delete(state);put(id,answer.refresh_token);matching.clear(id);
    access.set(id,{token:answer.access_token,until:Date.now()+1000*(Number(answer.expires_in)-60)});
  }
  async function load(id,ids){
    const headers={};
    const refresh=get(id);
    if(refresh){
      let current=access.get(id);
      if(!current||!(current.until>Date.now())){
        const answer=await exchange({grant_type:'refresh_token',refresh_token:refresh});
        if(get(id)!==refresh)reject();
        current={token:answer.access_token,until:Date.now()+1000*(Number(answer.expires_in)-60)};
        access.set(id,current);
      }
      headers.Authorization='Bearer '+current.token;
    }else if(settings.apiKey)headers['X-Goog-Api-Key']=settings.apiKey;
    else reject();
    const query=new URLSearchParams({part:'snippet,contentDetails',fields:'items(id,snippet(title,channelTitle),contentDetails(duration))',id:ids.join(',')});
    const r=await request('https://youtube.googleapis.com/youtube/v3/videos?'+query,{headers,redirect:'error',signal:AbortSignal.timeout(5000)});
    if(!r.ok)reject();
    return (await r.json()).items;
  }
  function matches(id,state,worker){
    if(!settings.apiKey&&(!settings.clientId||!read.get(id)))return [];
    try{return matching.find(id,state,worker())}catch{return []}
  }
  return {configure,account,callback,matches,publicEnabled,search};
}
module.exports={youtubeLibrary};
