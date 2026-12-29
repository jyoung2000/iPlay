'use strict';
const {randomBytes,createHash}=require('node:crypto');
const {applyMusic,profileTable,scopedList}=require('./youtube-watch.cjs');
const nonce=()=>randomBytes(32).toString('base64url');
const idPattern=/^[a-zA-Z0-9]{22}$/;
const scope='playlist-read-private playlist-read-collaborative user-library-read';
const check=ok=>{if(!ok)throw Error('Spotify request unavailable')};

// Only metadata for the listener's personal library crosses this boundary.
// The refresh token stays in Docker. Owner logins share consent. Code-paired sessions remain isolated.
function spotifyLibrary({db,root,valid,library,request=fetch,now=Date.now}){
  const vault=require('./provider-vault.cjs')(db,root,'spotify');
  profileTable(db,'spotify_links',
    'owner TEXT, session TEXT, grant TEXT, selection TEXT, mirror INTEGER, cursor INTEGER, due INTEGER, checked INTEGER, failures INTEGER',
    'CREATE TRIGGER drop_spotify_session AFTER DELETE ON devices BEGIN DELETE FROM spotify_links WHERE session=OLD.id; END;'+
    'CREATE TRIGGER drop_spotify_token AFTER DELETE ON spotify_links BEGIN DELETE FROM spotify_credentials WHERE id=OLD.grant; END;');
  const read=db.prepare('SELECT * FROM spotify_links WHERE library=? AND profile=?');
  const remove=db.prepare('DELETE FROM spotify_links WHERE library=? AND profile=?');
  const pending=new Map(),running=new Set();
  const client=()=>db.prepare("SELECT value FROM meta WHERE id='spotify_client'").get()?.value||'';
  const fresh=row=>valid(row)&&read.get(row.library,row.profile)?.grant===row.grant;
  let timer,busy=false,blockedUntil=0;
  function configure(input){
    if(input.clientId!==undefined){
      check(typeof input.clientId==='string'&&(!input.clientId||/^[a-zA-Z0-9]{32}$/.test(input.clientId)));
      if(input.clientId!==client()){
        db.exec('DELETE FROM spotify_links');
        pending.clear();
        db.prepare("INSERT OR REPLACE INTO meta(id,value) VALUES('spotify_client',?)").run(input.clientId);
      }
    }
    return {clientId:client()};
  }
  function connect(ctx,site){
    const clientId=client();
    check(clientId&&valid(ctx));
    for(const [k,a] of pending)if(a.expires<=now()||a.session===ctx.session)pending.delete(k);
    check(pending.size<256);
    const ticket=nonce();
    pending.set(ticket,{...ctx,clientId,site,expires:now()+600000,ticket:true});
    return {url:site+'/hub/spotify/launch?ticket='+ticket};
  }
  function launch(ticket,host){
    const a=pending.get(ticket);
    check(a?.ticket&&a.expires>now()&&new URL(a.site).host===host&&valid(a));
    pending.delete(ticket);
    const state=nonce(),binding=nonce(),verifier=nonce();
    pending.set(state,{...a,ticket:false,binding,verifier});
    const query=new URLSearchParams({client_id:a.clientId,response_type:'code',scope,
      redirect_uri:a.site+'/hub/spotify/return',state,show_dialog:'true',
      code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')});
    return {binding,url:'https://accounts.spotify.com/authorize?'+query};
  }
  async function json(url,options){
    check(now()>=blockedUntil);
    const response=await request(url,{...options,redirect:'error',signal:AbortSignal.timeout(12000)});
    if(response.status===429)blockedUntil=now()+Math.max(60,Number(response.headers.get('retry-after'))||60)*1000;
    check(response.ok);
    return response.json();
  }
  async function exchange(client_id,fields){
    const result=await json('https://accounts.spotify.com/api/token',{method:'POST',body:new URLSearchParams({client_id,...fields})});
    check(typeof result.access_token==='string'&&result.access_token);
    return result;
  }
  async function callback(params,binding,host){
    const state=params.get('state'),a=pending.get(state);
    check(a&&!a.ticket&&!a.exchanging&&a.binding===binding&&a.expires>now()&&new URL(a.site).host===host&&valid(a));
    a.exchanging=true;
    const code=params.get('code');
    check(code&&code.length<4096);
    const token=await exchange(a.clientId,{grant_type:'authorization_code',code,code_verifier:a.verifier,redirect_uri:a.site+'/hub/spotify/return'});
    check(pending.get(state)===a&&pending.delete(state)&&valid(a)&&client()===a.clientId&&typeof token.refresh_token==='string'&&token.refresh_token);
    const grant=nonce();
    db.exec('BEGIN IMMEDIATE');
    try{
      const previous=read.get(a.library,a.profile);
      check((previous?.grant??null)===a.previous);
      remove.run(a.library,a.profile);
      vault.put(grant,token.refresh_token);
      db.prepare("INSERT INTO spotify_links VALUES(?,?,?,?,'[]',0,0,0,0,0,?)").run(a.library,a.owner,a.ownerLogin?'':a.session,grant,a.profile);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error}
  }
  async function access(row,fn){
    check(fresh(row)&&!running.has(row.library));
    running.add(row.library);
    try{
      const token=await exchange(client(),{grant_type:'refresh_token',refresh_token:vault.get(row.grant)});
      check(fresh(row));
      if(token.refresh_token)vault.put(row.grant,token.refresh_token);
      return await fn(async path=>{
        check(fresh(row));
        const page=await json('https://api.spotify.com/v1/'+path,{headers:{Authorization:'Bearer '+token.access_token}});
        check(fresh(row));
        return page;
      });
    }finally{running.delete(row.library)}
  }
  async function control(ctx,p,site){
    check(valid(ctx)&&p.library===ctx.library);
    const profile=p.profile??'';
    check(typeof profile==='string'&&profile===profile.trim()&&profile.length<=40&&!/[\x00-\x1f]/.test(profile));
    const profiles=()=>db.prepare('SELECT profile,session FROM spotify_links WHERE library=? ORDER BY profile').all(ctx.library)
      .filter(r=>ctx.ownerLogin||r.session===ctx.session).map(r=>r.profile);
    let row=read.get(ctx.library,profile);
    if(row&&!fresh(row)){remove.run(ctx.library,profile);row=null}
    if(row&&row.session!==ctx.session&&!ctx.ownerLogin){
      check(p.action==='status');
      return {enabled:!!client(),profiles:profiles(),managed:true};
    }
    if(p.action==='connect'){
      check(!profile||!row);
      return connect({...ctx,profile,previous:row?.grant??null},site);
    }
    if(p.action==='disconnect'){
      remove.run(ctx.library,profile);
      for(const [key,a] of pending)if(a.library===ctx.library&&a.profile===profile)pending.delete(key);
      row=null;
    }else if(p.action!=='status'){
      check(row&&p.connectionId===row.grant);
      if(p.action==='library'){
        const offset=p.offset??0;
        check(Number.isSafeInteger(offset)&&offset>=0&&offset<=100000);
        return access(row,async get=>{
          const result=await get('me/playlists?limit=50&offset='+offset);
          check(Array.isArray(result.items));
          return {playlists:result.items.filter(x=>x&&idPattern.test(x.id)&&typeof x.name==='string'&&(x.items||x.tracks))
            .map(x=>({id:x.id,name:x.name.slice(0,160),count:(x.items||x.tracks).total})),
            next:result.next&&result.items.length?offset+result.items.length:null};
        });
      }
      if(p.action==='save'||p.action==='stop'){
        const ids=p.action==='save'?p.ids:[];
        check(Array.isArray(ids)&&ids.length<=50&&(ids.length||p.action==='stop')&&
          ids.every(id=>typeof id==='string'&&(id==='saved'||idPattern.test(id))));
        db.prepare('UPDATE spotify_links SET selection=?,mirror=?,cursor=0,due=?,failures=0,checked=0 WHERE grant=?')
          .run(JSON.stringify([...new Set(ids)]),Number(p.mirror===true),now(),row.grant);
      }else if(p.action==='now'){
        if(!row.failures)db.prepare('UPDATE spotify_links SET due=? WHERE grant=?').run(now(),row.grant);
      }else check(false);
      row=read.get(ctx.library,profile);
    }
    return {enabled:!!client(),profiles:profiles(),connected:!!row,...(row&&{connectionId:row.grant,ids:JSON.parse(row.selection),
      mirror:!!row.mirror,checked:row.checked,retrying:!!row.failures})};
  }
  async function tick(){
    if(busy||blockedUntil>now())return;
    const row=db.prepare("SELECT * FROM spotify_links WHERE selection!='[]' AND due<=? ORDER BY due LIMIT 1").get(now());
    if(!row||running.has(row.library))return;
    if(!fresh(row)){remove.run(row.library,row.profile);return}
    busy=true;
    const ids=JSON.parse(row.selection),id=ids[row.cursor],saved=id==='saved';
    const current=()=>{
      const next=read.get(row.library,row.profile);
      return fresh(row)&&next.selection===row.selection&&next.cursor===row.cursor&&next.mirror===row.mirror;
    };
    try{
      const batch=await access(row,async get=>{
        const list=saved?{name:'Liked Songs'}:await get('playlists/'+id+'?fields=id,name,snapshot_id');
        check((saved||list.id===id)&&typeof list.name==='string');
        const songs=[];
        let offset=0,total;
        do{
          check(current());
          const page=await get((saved?'me/tracks':'playlists/'+id+'/items')+'?limit=50&offset='+offset);
          check(Array.isArray(page.items)&&Number.isSafeInteger(page.total)&&page.total>=0&&
            (total===undefined||total===page.total)&&page.offset===offset);
          total=page.total;
          check(saved||total<=500);
          for(const entry of page.items){
            const song=entry?.item??entry?.track;
            if(!song||song.type!=='track'||!idPattern.test(song.id)||!song.name||!song.artists?.[0]?.name)continue;
            const art=song.album?.images;
            const artwork=Array.isArray(art)?(art.find(image=>image?.width>=200&&image.width<=400)??art[0])?.url:undefined;
            songs.push({id:song.id,title:song.name,artist:song.artists[0].name,duration:song.duration_ms/1000,...(artwork&&{artwork})});
          }
          offset+=page.items.length;
          check(offset<=total&&(!page.next||(page.items.length>0&&offset<total)));
          if(!page.next){check(offset===total);break}
        }while(offset<500);
        check(!total||songs.length);
        if(list.snapshot_id)check((await get('playlists/'+id+'?fields=snapshot_id')).snapshot_id===list.snapshot_id);
        return {type:'playlist',source:'spotify',id:scopedList(row.profile,id),name:list.name,songs:songs.slice(0,500),mirror:!!row.mirror};
      });
      if(!current())return;
      library(row,s=>{check(s.library===row.library);applyMusic(s,[batch],now())});
      const cursor=(row.cursor+1)%ids.length,done=!row.mirror&&!cursor;
      db.prepare('UPDATE spotify_links SET cursor=?,checked=?,due=?,failures=0,selection=? WHERE grant=?')
        .run(cursor,now(),now()+(row.mirror?Math.max(15000,Math.ceil(300000/ids.length)):0),done?'[]':row.selection,row.grant);
    }catch{
      // An inaccessible playlist must not strand everything queued after it.
      if(current()){
        // Watches keep their original order and wrap even after a failed last list.
        // One-time imports only move the failed work behind the remaining lists.
        const advance=now()>=blockedUntil;
        const cursor=row.mirror&&advance?(row.cursor+1)%ids.length:row.cursor;
        const rotated=!row.mirror&&advance&&row.cursor<ids.length-1?[...ids.filter(x=>x!==id),id]:ids;
        const due=now()+Math.min(3600000,60000*2**Math.min(6,row.failures));
        db.prepare('UPDATE spotify_links SET failures=failures+1,due=?,selection=?,cursor=? WHERE grant=?')
          .run(Math.max(blockedUntil,due),JSON.stringify(rotated),cursor,row.grant);
      }
    }finally{busy=false}
  }
  return {configure,control,launch,callback,tick,start(){timer=setInterval(()=>tick().catch(()=>{}),5000);timer.unref()},close(){clearInterval(timer)}};
}
module.exports={spotifyLibrary};
