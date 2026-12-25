'use strict';

// A watch is a hint to fetch a committed revision, never a message carrying
// library data. No database connection survives the await. Re-read under
// the caller's current session before returning anything to a browser.
const pending=new Map();
// A cache fill, library edit or profile change can leave the queue revision
// untouched. Coalesce bursts and send only an opaque, per-library cursor.
const updates=new Map();
function syncVersion(library){return updates.get(library)?.version||0}
function refresh(library){
  if(!library)return;
  const prior=updates.get(library);
  if(prior?.timer)return;
  if(!prior && updates.size>=512){
    const oldest=updates.keys().next().value;
    clearTimeout(updates.get(oldest).timer);
    updates.delete(oldest);
  }
  const row={version:prior?.version||0};
  updates.set(library,row);
  row.timer=setTimeout(()=>{
    row.timer=null;
    row.version=Math.max(Date.now(),row.version+1);
    changed(library);
  },2000).unref();
}
function changed(library){
  for(const entry of pending.values())if(entry.library===library)entry.finish();
}
function watch(library,client,res){
  if(res.destroyed)return;
  pending.get(client)?.finish();
  if(pending.size>=256)throw Object.assign(Error('Too many watches'),{code:429});
  return new Promise(resolve=>{
    function finish(){
      clearTimeout(timer);
      res.off('close',finish);
      pending.delete(client);
      resolve();
    }
    const timer=setTimeout(finish,10000).unref();
    pending.set(client,{library,finish});
    res.once('close',finish);
  });
}
module.exports={changed,watch,refresh,syncVersion};
