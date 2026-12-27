'use strict';
// Each discovery pass has its own host health. Never share requests, credentials
// or catalog responses between listeners, and never retry a rate limit here.
function catalogHealth({now=Date.now}={}){
  const hosts=new Map();
  async function request(host,call){
    let health=hosts.get(host);
    if(!health){health={errors:0,until:0};hosts.set(host,health)}
    if(health.until>now())throw Error('Catalog temporarily unavailable '+health.code);
    const response=await call();
    const code=response.status;
    if(code===429){
      health.code=429;
      const raw=String(response.headers?.['retry-after']??'').trim();
      const at=now(),until=/^\d+$/.test(raw)?at+Number(raw)*1000:Date.parse(raw);
      health.until=Math.max(health.until,Number.isFinite(until)&&until>at?until:at+60000);
    } else if(response.error||code>=500){
      const timedOut=/timeout|timed out|ETIMEDOUT/i.test(response.error||'');
      if(++health.errors>=3 && health.until<=now()){
        health.code=timedOut?'timeout':code||'network';
        health.until=now()+30000;
      }
    } else if(health.until<=now())health.errors=0;
    return response;
  }
  return {request};
}
module.exports={catalogHealth};
