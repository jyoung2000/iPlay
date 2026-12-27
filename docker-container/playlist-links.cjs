'use strict';
const {randomBytes}=require('node:crypto');
const providers=new Set(['youtube','ytmusic','deezer','spotify','soundcloud','apple','archive','audius','bandcamp','hearthis']);
const label=(s,limit)=>typeof s==='string'?s.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,limit):'';

// Only a public catalogue identity and the displayed labels travel. Never
// copy a client URL, stream, artwork, local path, account or playback state.
function publicTrack(t){
  if(!t || !providers.has(t.provider))return null;
  const title=label(t.title,250),artist=label(t.artist,250);
  const id=label(t.platform_id,160);
  if(!title||!/^[\w.-]+$/.test(id))return null;
  if((t.provider==='youtube'||t.provider==='ytmusic')&&!/^[\w-]{11}$/.test(id))return null;
  return {provider:t.provider,platform_id:id,title,artist};
}

function playlistLinks(db){
  db.exec(`CREATE TABLE IF NOT EXISTS playlist_links(
    owner TEXT NOT NULL, list TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
    snapshot TEXT NOT NULL, PRIMARY KEY(owner,list));
    CREATE TRIGGER IF NOT EXISTS expire_playlist_links AFTER DELETE ON accounts
    BEGIN DELETE FROM playlist_links WHERE owner=OLD.id; END;`);
  const others=db.prepare("SELECT list,json_extract(snapshot,'$.name') AS name FROM playlist_links WHERE owner=? AND list!=? ORDER BY name");
  const find=db.prepare('SELECT token FROM playlist_links WHERE owner=? AND list=?');
  const read=db.prepare('SELECT snapshot FROM playlist_links WHERE token=?');
  const drop=db.prepare('DELETE FROM playlist_links WHERE owner=? AND list=?');
  const save=db.prepare('INSERT INTO playlist_links VALUES(?,?,?,?) ON CONFLICT(owner,list) DO UPDATE SET snapshot=excluded.snapshot');
  const count=db.prepare('SELECT count(*) n FROM playlist_links WHERE owner=?');
  return (owner,input)=>{
    if(input?.action==='open'){
      if(typeof input.token!=='string'||!/^[\w-]{32}$/.test(input.token))return null;
      const row=read.get(input.token);
      return row?JSON.parse(row.snapshot):null;
    }
    if(!owner||typeof input?.list!=='string'||!/^[\w.-]{1,128}$/.test(input.list))return null;
    const {list}=input;
    if(input.action==='revoke'){drop.run(owner,list);return {ok:true}}
    const existing=find.get(owner,list)?.token;
    if(input.action==='status')return {token:existing||null,others:others.all(owner,list)};
    if(input.action!=='publish'||!Array.isArray(input.tracks)||input.tracks.length>500)return null;
    if(!existing&&count.get(owner).n>=100)return null;
    const name=label(input.name,60),tracks=input.tracks.map(publicTrack).filter(Boolean);
    if(!name||!tracks.length)return null;
    const token=existing||randomBytes(24).toString('base64url');
    save.run(owner,list,token,JSON.stringify({name,tracks}));
    return {token,count:tracks.length};
  };
}
module.exports={playlistLinks};
