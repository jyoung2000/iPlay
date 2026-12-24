'use strict';
const {randomBytes}=require('node:crypto');

// Native media loaders can drop the browser cookie on same-site range reads.
// A page pass can only look up the operator's shared starter snapshot. Never
// treat it as a device secret or fall through to a guest's personal cache.
function guestMedia(db,starter,now=Date.now){
  const passes=new Map(), lifetime=4*3600000;
  const active=db.prepare("SELECT 1 FROM devices JOIN sessions USING(id) WHERE kind='guest' AND id=? AND seen>?");
  function issue(id){
    const pass=randomBytes(16).toString('hex');
    if(passes.size>=2048)passes.delete(passes.keys().next().value);
    passes.set(pass,{id,until:now()+lifetime});
    return pass;
  }
  function resolve(pass){
    const entry=passes.get(pass);
    if(!entry)return null;
    const valid=()=>passes.get(pass)===entry && entry.until>now() && active.get(entry.id,now()-86400000);
    if(!valid()){passes.delete(pass);return null}
    return {id:entry.id,locate(url){
      if(!valid())return null;
      return starter.lookup(entry.id)(url)?.file||null;
    }};
  }
  return {issue,resolve};
}
module.exports={guestMedia};
