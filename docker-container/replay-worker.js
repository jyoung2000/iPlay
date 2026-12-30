'use strict';
// A short, tab-local replay buffer. Never use CacheStorage, persist a file,
// or answer a second play without checking access and identity on the hub.
const recent=new Map();
const writing=new Map();
const maxFile=10*1024*1024;
const expires=120000;
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));

function rangeOf(header,size){
  if(!header)return [0,size-1];
  const match=/^bytes=(\d*)-(\d*)$/.exec(header);
  if(!match||(!match[1]&&!match[2]))return null;
  const from=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]));
  const to=match[1]&&match[2]?Math.min(size-1,Number(match[2])):size-1;
  return from<=to?[from,to]:null;
}
self.addEventListener('fetch',event=>{
  const req=event.request,url=new URL(req.url);
  if(!event.clientId||req.credentials==='omit'||req.method!=='GET'||url.origin!==self.location.origin||url.pathname!=='/local-audio'||
     url.searchParams.has('jp_guest')||req.headers.has('if-range')||req.headers.has('authorization'))return;
  const key=event.clientId+'\n'+req.url;
  const now=Date.now();
  for(const [id,entry] of recent)if(entry.until<=now)recent.delete(id);
  const range=req.headers.get('range');
  let done;
  event.waitUntil(new Promise(resolve=>{done=resolve}));
  let saving;
  event.respondWith((async()=>{
    // The media element can request a range just after consuming the last
    // byte, before the cloned response finishes. Give that same tab a short
    // chance to reuse the file without waiting on a slow transfer.
    const pending=range&&writing.get(key);
    if(pending&&!recent.has(key)){
      let timeout;
      await Promise.race([pending,new Promise(resolve=>{timeout=setTimeout(resolve,60)})]);
      clearTimeout(timeout);
    }
    const held=recent.get(key);
    const slice=held&&rangeOf(range,held.blob.size);
    if(slice){
      const check=await fetch(req.url,{method:'HEAD',cache:'no-store',redirect:'error',credentials:'same-origin',signal:req.signal});
      if(check.ok && check.headers.get('X-jPlay-File')===held.tag){
        const [from,to]=slice;
        const headers=new Headers({'Content-Type':held.blob.type,'Content-Length':String(to-from+1),
          'Cache-Control':'private, no-store','Accept-Ranges':'bytes','X-jPlay-Replay':'hit'});
        if(range)headers.set('Content-Range','bytes '+from+'-'+to+'/'+held.blob.size);
        return new Response(held.blob.slice(from,to+1,held.blob.type),{status:range?206:200,headers});
      }
      recent.delete(key);
    }
    const response=await fetch(req);
    const tag=response.headers.get('X-jPlay-File');
    const length=Number(response.headers.get('content-length'));
    const full=response.status===200||(response.status===206&&
      response.headers.get('content-range')==='bytes 0-'+(length-1)+'/'+length);
    if(full&&tag&&length>0&&length<=maxFile&&response.headers.get('content-type')?.startsWith('audio/')){
      saving=response.clone().blob().then(blob=>{
        if(blob.size!==length)return;
        recent.delete(key);
        recent.set(key,{blob,tag,until:Date.now()+expires});
        while(recent.size>3)recent.delete(recent.keys().next().value);
      }).catch(()=>{}).finally(()=>{
        if(writing.get(key)===saving)writing.delete(key);
      });
      writing.set(key,saving);
    }
    return response;
  })().finally(()=>{if(saving)saving.then(done,done);else done()}));
});
