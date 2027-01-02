'use strict';

// Only the sanitized public result of search + verified video details belongs
// on disk. Personal credentials, transient failures and empty pages stay out.
const week=7*86400000;
const maxPages=1024;
function youtubeLookupCache(db,now){
  db.exec(`CREATE TABLE IF NOT EXISTS youtube_lookup_cache(
    digest TEXT PRIMARY KEY,expires INTEGER NOT NULL,page TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS youtube_lookup_expiry ON youtube_lookup_cache(expires)`);
  const find=db.prepare('SELECT page FROM youtube_lookup_cache WHERE digest=? AND expires>?');
  const insert=db.prepare('INSERT OR REPLACE INTO youtube_lookup_cache VALUES(?,?,?)');
  const expire=db.prepare('DELETE FROM youtube_lookup_cache WHERE expires<=?');
  const trim=db.prepare(`DELETE FROM youtube_lookup_cache WHERE rowid IN
    (SELECT rowid FROM youtube_lookup_cache ORDER BY expires DESC,rowid DESC LIMIT -1 OFFSET ?)`);
  const drop=db.prepare('DELETE FROM youtube_lookup_cache WHERE digest=?');
  const clear=db.prepare('DELETE FROM youtube_lookup_cache');
  const local=new Map();
  expire.run(now());
  function get(digest,personal){
    const time=now(),entry=local.get(digest);
    if(entry?.until>time)return entry.result;
    if(entry)local.delete(digest);
    if(personal)return;
    const row=find.get(digest,time);
    if(!row)return;
    try{
      const page=JSON.parse(row.page);
      if(!Array.isArray(page)||!page.length||page.length>10)throw Error();
      const items=page.map(({id,title,channelId,channelTitle,publishedAt,duration})=>{
        if(typeof id!=='string'||!/^[\w-]{11}$/.test(id)||typeof channelId!=='string'||!/^UC[\w-]{22}$/.test(channelId)||
          typeof title!=='string'||!title||title.length>240||typeof channelTitle!=='string'||!channelTitle||channelTitle.length>120||
          typeof publishedAt!=='string'||!Number.isSafeInteger(duration)||duration<=0)throw Error();
        return {id,title,channelId,channelTitle,publishedAt,duration,thumbnail:'https://i.ytimg.com/vi/'+id+'/hqdefault.jpg'};
      });
      return {status:'ok',items};
    }catch{drop.run(digest)}
  }
  function put(digest,result,personal){
    const time=now();
    if(!personal&&result.status==='ok'&&result.items.length){
      const page=result.items.map(({id,title,channelId,channelTitle,publishedAt,duration})=>
        ({id,title,channelId,channelTitle,publishedAt,duration}));
      expire.run(time);
      insert.run(digest,time+week,JSON.stringify(page));
      trim.run(maxPages);
      return;
    }
    if(local.size>=256)local.delete(local.keys().next().value);
    local.set(digest,{result,until:time+(result.items.length?900000:60000)});
  }
  return {get,put,clear(){local.clear();clear.run()}};
}
module.exports={youtubeLookupCache};
