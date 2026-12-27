'use strict';

// Sync codes and browser sessions can rotate. This grant belongs only to the
// authenticated library and never confers an administrator role.
const setting=id=>'allow_saved.library.'+id;
function librarySaving(db,id){
  const value=id&&db.prepare('SELECT value FROM meta WHERE id=?').get(setting(id))?.value;
  return value==='on'?true:value==='off'?false:null;
}
function setLibrarySaving(db,id,enabled){
  if(typeof id!=='string'||(typeof enabled!=='boolean'&&enabled!==null)||
      !db.prepare('SELECT 1 FROM accounts WHERE id=?').get(id)){
    throw Object.assign(Error('Invalid library setting'),{code:400});
  }
  if(enabled===null)db.prepare('DELETE FROM meta WHERE id=?').run(setting(id));
  else db.prepare('INSERT OR REPLACE INTO meta(id,value) VALUES(?,?)').run(setting(id),enabled?'on':'off');
}
// A playlist membership (not an orphaned list_tracks entry) or a live
// Save/Like event qualifies. Match All saved's treatment of disliked songs.
function musicTracks(db,scope){
  const rev=db.prepare("SELECT value FROM meta WHERE id='revision'").get()?.value;
  if(scope.music?.rev===rev&&scope.music)return scope.music;
  const tracks=new Map(),removed=new Set();
  const add=(key,t)=>{
    if(typeof key!=='string'||!key.trim()||key.length>200||/[\x00-\x1f\x7f]/.test(key)||
        key.startsWith('imported:')||t?.key!==key||t.provider==='imported'||t.radio_station||
        t.kind==='radio-programme'||tracks.has(key)||tracks.size>=5000)return;
    tracks.set(key,t);
  };
  const events=db.prepare("SELECT body FROM events WHERE body!='null' AND json_extract(body,'$.kind') IN ('like','save','dislike') ORDER BY rev DESC");
  for(const row of events.iterate()){
    const e=JSON.parse(row.body);
    if(e.kind==='dislike'){removed.add(e.key);tracks.delete(e.key)}
    else if(!removed.has(e.key))add(e.key,e.track);
  }
  const list=JSON.parse(db.prepare("SELECT body FROM records WHERE id='list_tracks'").get()?.body||'null');
  if(list)for(const row of db.prepare("SELECT body FROM records WHERE id GLOB 'playlist:*' AND body!='null' ORDER BY rev DESC").iterate()){
    const entries=JSON.parse(row.body)?.entries;
    if(Array.isArray(entries))for(const entry of entries)add(entry?.key,list[entry?.key]);
    if(tracks.size>=5000)break;
  }
  return scope.music={rev,tracks,rows:[...tracks.values()]};
}
module.exports={musicTracks,librarySaving,setLibrarySaving};
