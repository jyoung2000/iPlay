'use strict';
const {randomUUID,createHash}=require('node:crypto');
const revision=s=>Number(s.db.prepare("SELECT value FROM meta WHERE id='revision'").get()?.value||0);
function applyMusic(s,batches,now){
  const {planYouTubeBatch,parsePlaylists}=require('./music-data.dist.cjs');
  const pauses=JSON.parse(s.db.prepare("SELECT body FROM records WHERE id='preferences'").get()?.body||'null')?.import_pauses;
  const since=revision(s);
  let lists=parsePlaylists(s.db.prepare("SELECT body FROM records WHERE id LIKE 'playlist:%' AND body!='null'").all().map(r=>JSON.parse(r.body)));
  const held=JSON.parse(s.db.prepare("SELECT body FROM records WHERE id='list_tracks'").get()?.body||'null')||{};
  const changes={},events=[];
  for(const batch of batches){
    // Recheck at commit time too. A fetch can finish after a device removed the source.
    const stop=pauses?.[batch.source==='spotify'?'spotify':'youtube'];
    if(stop==='all'||(stop && batch.type!=='playlist'))continue;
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

// One persisted watch per library and Google profile. Only the opaque grant revision is stored;
// the existing YouTube vault remains the sole owner of OAuth credentials.
// Existing connections keep the empty profile and their original playlist keys.
// Rebuild the single-column primary key atomically, including cleanup triggers.
function profileTable(db,table,columns,triggers){
  const fields=db.prepare('PRAGMA table_info('+table+')').all();
  if(fields.some(f=>f.name==='profile'))return;
  db.exec('BEGIN IMMEDIATE');
  try{
    // SQLite rewrites device triggers on table rename. Recreate them on the new table.
    if(fields.length)db.exec(table==='music_watch'?'DROP TRIGGER IF EXISTS remove_music_watch':
      'DROP TRIGGER IF EXISTS drop_spotify_session; DROP TRIGGER IF EXISTS drop_spotify_token');
    if(fields.length)db.exec('ALTER TABLE '+table+' RENAME TO '+table+'_old');
    db.exec('CREATE TABLE '+table+' (library TEXT NOT NULL, '+columns+', profile TEXT NOT NULL, PRIMARY KEY(library,profile))');
    if(fields.length){
      db.exec("INSERT INTO "+table+" SELECT *,'' FROM "+table+"_old; DROP TABLE "+table+"_old");
    }
    db.exec(triggers);
    db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error}
}
function scopedList(profile,id){
  return profile ? createHash('sha256').update(JSON.stringify([profile,id])).digest('hex') : id;
}
function googleProfile(grant){
  return /^yt(?:phone)?:/.test(grant)?grant.split(':').at(-1):'';
}
function musicWatch({db,youtube,valid,library,now=Date.now}){
  profileTable(db,'music_watch',
    'token TEXT, owner TEXT, session TEXT, grantId TEXT, connection TEXT, selection TEXT, due INTEGER, checked INTEGER, failures INTEGER, cursor INTEGER',
    'CREATE TRIGGER remove_music_watch AFTER DELETE ON devices BEGIN DELETE FROM music_watch WHERE session=OLD.id; END;');
  if(!db.prepare('PRAGMA table_info(music_watch)').all().some(f=>f.name==='likedCount'))
    db.exec('ALTER TABLE music_watch ADD COLUMN likedCount INTEGER');
  // Existing category-filtered mirrors need one complete Music refresh.
  // Keep the scheduled backoff and resume the playlist rotation in place.
  if(!db.prepare('PRAGMA table_info(music_watch)').all().some(f=>f.name==='refreshLikes')){
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE music_watch ADD COLUMN refreshLikes INTEGER NOT NULL DEFAULT 0;
      UPDATE music_watch SET refreshLikes=1,due=CASE WHEN failures=0 THEN 0 ELSE due END
        WHERE likedCount IS NOT NULL;
      COMMIT;`);
  }
  // Migrate named watches once, without renaming their existing mirror.
  for(const row of db.prepare("SELECT * FROM music_watch WHERE profile=''").all()){
    const profile=googleProfile(row.grantId);
    if(profile)db.prepare('UPDATE music_watch SET profile=?,selection=? WHERE token=?')
      .run(profile,JSON.stringify({...JSON.parse(row.selection),legacy:true}),row.token);
  }
  const read=db.prepare('SELECT * FROM music_watch WHERE library=? AND profile=?');
  const remove=db.prepare('DELETE FROM music_watch WHERE token=?');
  const fresh=row=>read.get(row.library,row.profile)?.token===row.token && valid(row) &&
    youtube.account('status',row.grantId,'','').connectionId===row.connection;
  let busy=false,timer;
  function control(ctx,p){
    const profile=googleProfile(ctx.grantId);
    let row=read.get(ctx.library,profile);
    if(row&&!fresh(row)){remove.run(row.token);row=null}
    if(p.connectionId && ['watch-now','watch-stop'].includes(p.action) && row?.connection!==p.connectionId)
      throw Error('Connection changed');
    if(row && row.session!==ctx.session && (ctx.viewer || (!ctx.ownerLogin && row.session===''))){
      if(p.action!=='watch-status')throw Error('Owner access required');
      return {watching:true,managed:true};
    }
    if(p.action==='watch-start'||(p.action==='watch-adopt'&&!row)){
      const {ids,likes,saveLikes}=p;
      if(!Array.isArray(ids)||ids.some(x=>typeof x!=='string'||!/^[-\w]{2,128}$/.test(x)||x==='LL')||
         ids.length+Number(saveLikes)>50||typeof likes!=='boolean'||typeof saveLikes!=='boolean'||
         (!ids.length&&!saveLikes&&!likes)||!p.connectionId||
         youtube.account('status',ctx.grantId,'','').connectionId!==p.connectionId)throw Error('Invalid watch');
      const selection=JSON.stringify({ids:[...new Set(ids)],likes,saveLikes,...(row&&JSON.parse(row.selection).legacy?{legacy:true}:{})});
      if(row?.connection!==p.connectionId||row.selection!==selection){
        db.prepare('INSERT OR REPLACE INTO music_watch VALUES(?,?,?,?,?,?,?,?,0,0,0,?,NULL,0)').run(
          ctx.library,randomUUID(),ctx.owner,ctx.ownerLogin?'':ctx.session,ctx.grantId,p.connectionId,selection,now(),profile);
      }
    }else if(row&&p.action==='watch-stop')remove.run(row.token);
    else if(row&&p.action==='watch-now'&&!row.failures)db.prepare('UPDATE music_watch SET due=? WHERE token=?').run(now(),row.token);
    row=read.get(ctx.library,profile);
    if(!row)return {watching:false};
    const selection=JSON.parse(row.selection);
    return {watching:true,count:selection.ids.length,likes:selection.likes||selection.saveLikes,
      ...(row.likedCount!=null&&{likedCount:row.likedCount}),checked:row.checked,due:row.due,retrying:!!row.failures};
  }
  async function tick(){
    if(busy)return;
    const row=db.prepare('SELECT * FROM music_watch WHERE due<=? ORDER BY due LIMIT 1').get(now());
    if(!row)return;
    busy=true;
    const {ids,likes,saveLikes,legacy}=JSON.parse(row.selection);
    const sources=likes||saveLikes?['LL',...ids]:ids;
    // The old 15-page limit rejected large mixed likes feeds on the first
    // check. Retry that failed first scan once after its normal backoff.
    const retryFirst=row.cursor===1&&row.failures===1&&!row.checked&&sources[0]==='LL';
    const cursor=retryFirst?0:row.cursor;
    const id=row.refreshLikes?'LL':sources[cursor%sources.length], liked=id==='LL';
    const ask=(action,params={})=>youtube.music(row.grantId,{action,connectionId:row.connection,...params},()=>fresh(row),{scheduled:true});
    let stage='metadata';
    try{
      if(!fresh(row)){remove.run(row.token);return}
      const list=liked?null:await ask('playlist',{playlistId:id});
      if(!liked&&(list?.id!==id||list.count>500))throw Error('Unavailable playlist');
      const songs=[],seen=new Set();
      stage='pages';
      let pageToken;
      do{
        // Google paginates *all* liked videos before we filter music.
        // Bound provider work separately from the 500-song mirror limit.
        if(seen.has(pageToken)||seen.size>=(liked?100:15))throw Error('Invalid pagination');
        seen.add(pageToken);
        const page=await ask(liked?'likes':'items',{...(!liked&&{playlistId:id}),pageToken});
        songs.push(...page.songs);
        pageToken=page.nextPage;
      }while(pageToken&&songs.length<500);
      if(!liked&&(pageToken||songs.length>500))throw Error('Incomplete playlist');
      if(!liked&&!songs.length&&list.count){
        // A playlist of deleted/private videos can return all pages successfully
        // but no usable items. Preserve its last copy and keep rotating. This is
        // not a provider outage and must not inherit an account-wide backoff.
        if(!fresh(row))return;
        const delay=Math.max(300000/sources.length,45000*seen.size);
        db.prepare('UPDATE music_watch SET cursor=?,failures=1,due=? WHERE token=?')
          .run(cursor+1,now()+Math.ceil(delay),row.token);
        console.info('JPLAY_MUSIC_WATCH unavailable-items');
        return;
      }
      songs.splice(500);
      const batches=[];
      if(liked&&likes)batches.push({type:'likes',songs});
      if(!liked||saveLikes)batches.push({type:'playlist',mirror:true,id:scopedList(legacy?'':row.profile,id),name:list?.name||'Liked Music',songs});
      if(!fresh(row))return;
      stage='commit';
      library(row,s=>{
        if(s.library!==row.library)throw Error('Library changed');
        applyMusic(s,batches,now());
      });
      // Spread larger selections over time. A full page costs up to two
      // YouTube calls. No request from an open player is needed to advance.
      // Start the first playlist promptly after initial likes. On subsequent
      // rotations charge the complete scan against the request budget.
      const firstLikes=liked&&(row.refreshLikes||row.likedCount==null)&&sources.length>1;
      const delay=Math.max(300000/sources.length,firstLikes?10000:45000*seen.size);
      db.prepare('UPDATE music_watch SET cursor=?,checked=?,due=?,failures=0,refreshLikes=0,likedCount=coalesce(?,likedCount) WHERE token=?')
        .run(row.refreshLikes?cursor:cursor+1,now(),now()+Math.ceil(delay),liked?songs.length:null,row.token);
    }catch(error){
      // Fixed labels only. Provider errors may contain private URLs or identifiers.
      console.info('JPLAY_MUSIC_WATCH',stage,error?.timedOut?'timeout':'failed');
      if(!fresh(row))remove.run(row.token);
      else db.prepare('UPDATE music_watch SET cursor=?,refreshLikes=0,failures=failures+1,due=? WHERE token=?')
        .run(row.refreshLikes?cursor:cursor+1,now()+Math.max(error?.retryMs||0,Math.min(3600000,300000*2**Math.min(row.failures,4))),row.token);
    }finally{busy=false}
  }
  return {control,tick,start(){timer=setInterval(()=>tick().catch(()=>{}),5000);timer.unref()},close(){clearInterval(timer)}};
}
module.exports={musicWatch,phoneListens,applyMusic,profileTable,scopedList};
