'use strict';
const {randomBytes}=require('node:crypto');
const {isIP}=require('node:net');
const origin='https://jplay.jymedia.cc';
const route='/healthz/tunnel';
const random=()=>randomBytes(32).toString('hex');

// Verify our origin's actual peer via a single-use, TLS-validated round trip.
// This observation is for usage reporting only. Never grant access by IP.
function verifiedTunnel({enabled=false,now=Date.now,request=fetch}={}){
  let peer='',expires=0,pending=null,task,timer,closed=false;
  function valid(req){
    const h=req.headers;
    return h.host==='jplay.jymedia.cc' && h['x-forwarded-proto']==='https' &&
      /^[\da-f]{12,24}-[a-z]{3}$/i.test(h['cf-ray']||'') && isIP(h['cf-connecting-ip']||'')>0;
  }
  function accept(req){
    if(!pending || pending.seen || pending.until<now() || req.method!=='POST' ||
       req.headers['x-jplay-verification']!==pending.challenge || !valid(req))return;
    const address=req.socket.remoteAddress;
    if(!isIP(address))return;
    pending.seen=address;
    return {receipt:pending.receipt};
  }
  async function check(){
    if(!enabled||closed||pending)return false;
    const probe={challenge:random(),receipt:random(),until:now()+12000,seen:''};
    pending=probe;
    try{
      const response=await request(origin+route,{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
        headers:{'x-jplay-verification':probe.challenge,'cache-control':'no-store'}});
      if(!response.ok||!probe.seen||(await response.json()).receipt!==probe.receipt||now()>probe.until||closed)return false;
      peer=probe.seen;
      expires=now()+15*60000;
      return true;
    }catch{return false}
    finally{pending=null}
  }
  function start(){
    if(!enabled||task||closed)return;
    const refresh=async()=>{
      const ok=await check();
      if(!closed)timer=setTimeout(refresh,ok?5*60000:30000).unref();
    };
    task=refresh();
  }
  const ready=()=>!!peer&&expires>now()&&!closed;
  return {start,route,check,accept,ready,
    trusts:req=>ready() && req.socket.remoteAddress===peer && valid(req),
    close(){closed=true;clearTimeout(timer);pending=null}};
}
module.exports={verifiedTunnel};
