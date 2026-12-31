'use strict';
// New discovery and queue workers share the same public address. Share only
// a deadline and a stall count. Requests, bodies and credentials stay local.
function musicSearch({shared=new BigInt64Array(new SharedArrayBuffer(16)),now=Date.now}={}){
  const deadline=0,stalls=1;
  function pause(until){
    let prev=Atomics.load(shared,deadline);
    while(prev<until){
      const seen=Atomics.compareExchange(shared,deadline,prev,until);
      if(seen===prev)break;
      prev=seen;
    }
  }
  async function request(input,send){
    const url=URL.parse(input.url);
    if(input.method!=='POST'||url?.origin!=='https://music.youtube.com'||url.pathname!=='/youtubei/v1/search'||
      url.searchParams.has('key')||Object.keys(input.headers||{}).some(k=>/^(authorization|cookie|x-goog-.+|x-youtube-identity-token)$/i.test(k)))return send();
    const start=now(),until=Atomics.load(shared,deadline);
    // Only one worker probes after a denial. A terminated worker can't
    // leave the others locked out past the transport timeout.
    const lease=BigInt(start+25000);
    if(until>start||until!==0n&&Atomics.compareExchange(shared,deadline,until,lease)!==until){
      const seconds=Math.max(1,Math.ceil((Number(Atomics.load(shared,deadline))-start)/1000));
      return {status:429,headers:{'retry-after':String(seconds)},body:'',wire:0,metered:false,deferred:true};
    }
    const answer=await send();
    const at=now();
    const rejected=answer.status===403&&/^text\/html\b/i.test(answer.headers?.['content-type']||'')&&
      /<title>\s*Sorry|automated quer|unusual traffic|\/sorry\/|captcha/i.test(Buffer.from((answer.body||'').slice(0,16384),'base64').toString());
    if(rejected||answer.status===429){
      const raw=String(answer.headers?.['retry-after']||'').trim();
      const retry=/^\d+$/.test(raw)?at+Number(raw)*1000:Date.parse(raw);
      const next=Number.isSafeInteger(retry)&&retry>at?retry:at+(rejected?300000:60000);
      // A short Retry-After can end before the temporary probe lease.
      if(until!==0n)Atomics.compareExchange(shared,deadline,lease,BigInt(next));
      pause(BigInt(next));
      Atomics.store(shared,stalls,0n);
    }else if(answer.status===200){
      if(until!==0n)Atomics.compareExchange(shared,deadline,lease,0n);
      Atomics.store(shared,stalls,0n);
    }else if(at-start>=3000&&/aborted|timed out|timeout/i.test(answer.error||'')){
      // The queue can hit its source deadline before a slow refusal arrives.
      if(until!==0n||Atomics.add(shared,stalls,1n)>=2n){
        pause(BigInt(at+60000));
        Atomics.store(shared,stalls,0n);
      }
    }
    return answer;
  }
  return {request,shared};
}
const serverMusicSearch=musicSearch();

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
module.exports={catalogHealth,musicSearch,serverMusicSearch};
