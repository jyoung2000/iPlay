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

function youtubeLibrary(db,root,request=fetch){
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
  function forget(id){
    put(id,null);access.delete(id);matching.clear(id);
    for(const [k,v] of attempts)if(v.id===id)attempts.delete(k);
  }
  function configure(input){
    const {apiKey,clientId,clientSecret}=input;
    if(apiKey!==undefined||clientId!==undefined||clientSecret!==undefined){
      if((clientId===undefined)!==(clientSecret===undefined)||!!clientId!==!!clientSecret)reject();
      if(apiKey!==undefined&&(typeof apiKey!=='string'||(apiKey&&!/^[\w-]{16,200}$/.test(apiKey))))reject();
      if(clientId!==undefined&&(typeof clientId!=='string'||typeof clientSecret!=='string'||
        (clientId&&(!/^[\w-]{1,200}\.apps\.googleusercontent\.com$/.test(clientId)||!/^[\w.-]{8,256}$/.test(clientSecret)))))reject();
      const next={apiKey:apiKey??settings.apiKey,clientId:clientId??settings.clientId,clientSecret:clientSecret??settings.clientSecret};
      const rotated=next.clientId!==settings.clientId||next.clientSecret!==settings.clientSecret;
      db.exec('BEGIN IMMEDIATE');
      try{
        if(rotated)db.exec("DELETE FROM youtube_credentials WHERE id!='server'");
        put('server',next);db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e}
      settings=next;
      attempts.clear();access.clear();matching.clear();
    }
    return {key:!!settings.apiKey,oauth:!!settings.clientId};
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
  return {configure,account,callback,matches};
}
module.exports={youtubeLibrary};
