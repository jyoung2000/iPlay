'use strict';
const {randomBytes}=require('node:crypto');
const {writeZip,exportMp3,safeName}=require('./zip-archive.cjs');
const refuse=code=>{throw Object.assign(Error('Export unavailable'),{code})};

// Hold only public identifiers and titles, never paths, cookies, or raw tokens.
// A short-lived ticket allows a streamed browser attachment without buffering
// a queue in the tab. Redeem it once, in the issuing browser session only.
function queueExports(work,now=Date.now){
  const tickets=new Map();
  let active=0;
  function expire(){
    for(const [id,r] of tickets)if(r.until<=now())tickets.delete(id);
  }
  const timer=setInterval(expire,30000);
  timer.unref();
  function prepare(owner,tracks,resolve){
    expire();
    if(!Array.isArray(tracks)||!tracks.length||tracks.length>10000)refuse(400);
    for(const [id,t] of tickets)if(t.owner===owner)tickets.delete(id);
    if(tickets.size>=16)refuse(429);
    let available=0;
    const rows=tracks.map(t=>{
      if(!t||typeof t.label!=='string'||t.label.length>1024)refuse(400);
      const url=resolve(t);
      if(url)available++;
      return {url,label:safeName(t.label)};
    });
    if(!available)return null;
    const ticket=randomBytes(32).toString('base64url');
    tickets.set(ticket,{owner,tracks:rows,until:now()+60000});
    return {download:'/hub/queue-zip/'+ticket,available,total:rows.length};
  }
  async function serve(ticket,owner,res,locate,valid){
    const job=tickets.get(ticket);
    if(!job||job.owner!==owner||job.until<=now())refuse(404);
    if(active>=1)refuse(429);
    tickets.delete(ticket);
    active++;
    try{
      res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="jPlay-now-playing.zip"',
        'Cache-Control':'private, no-store, no-transform','X-Accel-Buffering':'no'});
      return await writeZip(res,job.tracks,async(row,add,signal)=>{
        if(!valid())refuse(401);
        if(!row.url)return;
        const file=locate(row.url);
        if(!file)return;
        await exportMp3(file,work,async output=>{
          if(!valid())refuse(401);
          await add(output);
        },{signal});
      });
    }finally{active--}
  }
  return {prepare,serve,close(){clearInterval(timer);tickets.clear()}};
}
module.exports={queueExports};
