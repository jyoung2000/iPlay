'use strict';
const {randomUUID}=require('node:crypto');
const revision=s=>Number(s.db.prepare("SELECT value FROM meta WHERE id='revision'").get()?.value||0);
function applyMusic(s,batches,now){
  const {planYouTubeBatch,parsePlaylists}=require('./music-data.dist.cjs');
  const since=revision(s);
  let lists=parsePlaylists(s.db.prepare("SELECT body FROM records WHERE id LIKE 'playlist:%' AND body!='null'").all().map(r=>JSON.parse(r.body)));
  const held=JSON.parse(s.db.prepare("SELECT body FROM records WHERE id='list_tracks'").get()?.body||'null')||{};
  const changes={},events=[];
  for(const batch of batches){
    // State.sync deduplicates immutable event IDs including deleted events.
    const plan=planYouTubeBatch(batch,lists,held,Math.floor(now/1000),()=>false);
    if(plan.events)events.push(...plan.events);
    if(plan.lists){
      for(const list of plan.lists)if(!lists.includes(list))changes['playlist:'+list.id]=list;
      changes.list_tracks=held;
      lists=plan.lists;
    }
  }
  if(events.length||Object.keys(changes).length)s.sync({library:s.library,since,changes,events});
}

function phoneListens(s,p,now=Date.now()){
  if(p.library!==s.library||!Array.isArray(p.rows)||!p.rows.length||p.rows.length>50)throw Error('Invalid history');
  const {recordingKey}=require('./music-data.dist.cjs');
  const events=p.rows.map(({id,title,artist,ts,source='ytmusic'})=>{
    if(!['spotify','youtube','ytmusic'].includes(source))throw Error('Invalid listen source');
    if(typeof id!=='string'||!/^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/i.test(id)||
       typeof title!=='string'||!title.trim()||title.length>240||typeof artist!=='string'||!artist.trim()||artist.length>180||
       !Number.isSafeInteger(ts)||ts<=0||ts>now/1000+300)throw Error('Invalid listen');
    const key=recordingKey(title,[artist]);
    return {event_id:(source==='spotify'?'imp-sp-live-':'imp-yt-live-')+id,key,kind:'qualified',artist:artist.toLowerCase(),track:{key,title,artists:[artist]},
      listened:30,ts,schema:2,duration:null,medium:null,session:null,origin:source==='spotify'?'import:spotify':'import:youtube-music',confidence:0.7};
  });
  s.sync({library:s.library,since:revision(s),changes:{},events});
  return {ack:p.rows.at(-1).id};
}

// One persisted source per library. Only the opaque grant revision is stored;
// the existing YouTube vault remains the sole owner of OAuth credentials.
function musicWatch({db,youtube,valid,library,now=Date.now}){
  db.exec(`CREATE TABLE IF NOT EXISTS music_watch(
    library TEXT PRIMARY KEY, token TEXT, owner TEXT, session TEXT, grantId TEXT, connection TEXT,
    selection TEXT, due INTEGER, checked INTEGER, failures INTEGER, cursor INTEGER);
    CREATE TRIGGER IF NOT EXISTS remove_music_watch AFTER DELETE ON devices
    BEGIN DELETE FROM music_watch WHERE session=OLD.id; END;`);
  const read=db.prepare('SELECT * FROM music_watch WHERE library=?');
  const remove=db.prepare('DELETE FROM music_watch WHERE token=?');
  const fresh=row=>read.get(row.library)?.token===row.token && valid(row) &&
    youtube.account('status',row.grantId,'','').connectionId===row.connection;
  let busy=false,timer;
  function control(ctx,p){
    let row=read.get(ctx.library);
    if(row&&!fresh(row)){remove.run(row.token);row=null}
    if(ctx.viewer && row && row.session!==ctx.session){
      if(p.action!=='watch-status')throw Error('Owner access required');
      return {watching:true,managed:true};
    }
    if(p.action==='watch-start'||(p.action==='watch-adopt'&&!row)){
      const {ids,likes,saveLikes}=p;
      if(!Array.isArray(ids)||ids.some(x=>typeof x!=='string'||!/^[-\w]{2,128}$/.test(x)||x==='LL')||
         ids.length+Number(saveLikes)>50||typeof likes!=='boolean'||typeof saveLikes!=='boolean'||
         (!ids.length&&!saveLikes&&!likes)||!p.connectionId||
         youtube.account('status',ctx.grantId,'','').connectionId!==p.connectionId)throw Error('Invalid watch');
      const selection=JSON.stringify({ids:[...new Set(ids)],likes,saveLikes});
      if(row?.connection!==p.connectionId||row.selection!==selection){
        db.prepare('INSERT OR REPLACE INTO music_watch VALUES(?,?,?,?,?,?,?,?,0,0,0)').run(
          ctx.library,randomUUID(),ctx.owner,ctx.session,ctx.grantId,p.connectionId,selection,now());
      }
    }else if(row&&p.action==='watch-stop')remove.run(row.token);
    else if(row&&p.action==='watch-now'&&!row.failures)db.prepare('UPDATE music_watch SET due=? WHERE token=?').run(now(),row.token);
    row=read.get(ctx.library);
    if(!row)return {watching:false};
    const selection=JSON.parse(row.selection);
    return {watching:true,count:selection.ids.length,likes:selection.likes||selection.saveLikes,
      checked:row.checked,due:row.due,retrying:!!row.failures};
  }
  async function tick(){
    if(busy)return;
    const row=db.prepare('SELECT * FROM music_watch WHERE due<=? ORDER BY due LIMIT 1').get(now());
    if(!row)return;
    busy=true;
    const {ids,likes,saveLikes}=JSON.parse(row.selection);
    const sources=likes||saveLikes?['LL',...ids]:ids;
    const id=sources[row.cursor%sources.length], liked=id==='LL';
    const ask=(action,params={})=>youtube.music(row.grantId,{action,connectionId:row.connection,...params},()=>fresh(row));
    try{
      if(!fresh(row)){remove.run(row.token);return}
      const list=liked?null:await ask('playlist',{playlistId:id});
      if(!liked&&(list?.id!==id||list.count>500))throw Error('Unavailable playlist');
      const songs=[],seen=new Set();
      let pageToken;
      do{
        if(seen.has(pageToken)||seen.size>=15)throw Error('Invalid pagination');
        seen.add(pageToken);
        const page=await ask(liked?'likes':'items',{...(!liked&&{playlistId:id}),pageToken});
        songs.push(...page.songs);
        pageToken=page.nextPage;
      }while(pageToken&&songs.length<500);
      if(!liked&&(pageToken||songs.length>500||(!songs.length&&list.count)))throw Error('Incomplete playlist');
      songs.splice(500);
      const batches=[];
      if(liked&&likes)batches.push({type:'likes',songs});
      if(!liked||saveLikes)batches.push({type:'playlist',mirror:true,id,name:list?.name||'Liked Music',songs});
      if(!fresh(row))return;
      library(row,s=>{
        if(s.library!==row.library)throw Error('Library changed');
        applyMusic(s,batches,now());
      });
      // Spread larger selections over time. A full page costs up to two
      // YouTube calls. No request from an open player is needed to advance.
      const delay=Math.max(300000/sources.length,45000*seen.size);
      db.prepare('UPDATE music_watch SET cursor=cursor+1,checked=?,due=?,failures=0 WHERE token=?')
        .run(now(),now()+Math.ceil(delay),row.token);
    }catch(error){
      if(!fresh(row))remove.run(row.token);
      else db.prepare('UPDATE music_watch SET cursor=cursor+1,failures=failures+1,due=? WHERE token=?')
        .run(now()+Math.max(error?.retryMs||0,Math.min(3600000,300000*2**Math.min(row.failures,4))),row.token);
    }finally{busy=false}
  }
  return {control,tick,start(){timer=setInterval(()=>tick().catch(()=>{}),5000);timer.unref()},close(){clearInterval(timer)}};
}
module.exports={musicWatch,phoneListens,applyMusic};
