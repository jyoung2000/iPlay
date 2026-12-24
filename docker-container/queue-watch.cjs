'use strict';

// A watch is a hint to fetch a committed revision, never a message carrying
// library data. No database connection survives the await. Re-read under
// the caller's current session before returning anything to a browser.
const pending=new Map();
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
module.exports={changed,watch};
