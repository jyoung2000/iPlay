'use strict';
// The renderer can name a server only at login. Later requests use the
// protected session's origin. Legacy phone-code links contain just a token.
function createDesktopHub({file,fs,safeStorage,request=fetch,openExternal,fallback}){
  const defaultOrigin='https://jplay.jymedia.cc';
  const actions=new Set(['info','pair','native-login','unlink','sync','preload','work','profile','password',
    'playlist-link','youtube-accounts','youtube-public','youtube','spotify','playhead','queue-work','refresh-code','signout-all']);
  function read(){
    if(!fs.existsSync(file))return null;
    const raw=safeStorage.decryptString(fs.readFileSync(file));
    return raw.startsWith('{')?JSON.parse(raw):{secret:raw,origin:defaultOrigin,mode:'web'};
  }
  const scope=()=>read()?.library||'';
  let authorizing=false;
  async function send({action,payload={}}){
    if(!actions.has(action))throw Error('Unsupported sync action.');
    const login=action==='native-login', pairing=login||action==='pair';
    const session=read();
    if(!session&&action==='youtube-public')return fallback ? fallback.search(payload) : {items:[],status:'disabled'};
    if(!session&&action==='info')return {connected:false,web:true};
    if(!safeStorage.isEncryptionAvailable())throw Error('Windows protected storage is unavailable.');
    if(pairing && (session||authorizing))throw Error('Already connected or signing in.');
    if(!pairing&&!session)throw Error('Connect a music server first.');
    if(session?.library && payload.library && session.library!==payload.library)throw Error('Music server link changed.');
    let origin=session?.origin||defaultOrigin;
    if(login){
      const url=new URL(payload.url);
      const loopback=url.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(url.hostname);
      if((url.protocol!=='https:'&&!loopback)||url.pathname!=='/'||url.username||url.password||url.search||url.hash)
        throw Error('Enter your jPlay HTTPS address or a local loopback address.');
      origin=url.origin;
    }
    const headers={'X-jPlay':login?'1':session?.mode||'guest','Content-Type':'application/json'};
    if(!login)headers.Origin=origin;
    if(session)headers.Cookie='jp='+session.secret;
    if(pairing)authorizing=true;
    try{
      const body=login?{name:payload.name,password:payload.password,platform:'windows'}:payload;
      const provider=action==='youtube'||action==='spotify';
      const consent=provider&&body.action==='connect';
      if(provider&&(!session?.library||body.library!==session.library))throw Error('Sign in to a personal jPlay library first.');
      if(consent)body.externalBrowser=true;
      const response=await request(origin+'/hub/'+action,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(35000)});
      if(session && read()?.secret!==session.secret)throw Error('Music server link changed.');
      if(session&&response.status===401){
        fs.rmSync(file,{force:true});
        if(action==='info'||action==='unlink')return {connected:false,web:true};
      }
      if(!response.ok)throw Error('The music server could not complete this request.');
      const result=await response.json();
      if(action==='youtube-public' && fallback && origin!=='https://jplay.jymedia.cc' && result.status==='disabled'){
        const backup=await fallback.search(payload);
        if(read()?.secret!==session.secret)throw Error('Music server link changed.');
        return backup;
      }
      if(consent){
        const link=new URL(result.url);
        if(link.origin!==origin||link.username||link.password||link.hash||link.pathname!=='/hub/'+action+'/launch'||
           !/^\?ticket=[\w-]{43}$/.test(link.search))throw Error('Update your jPlay server to use browser sign-in.');
        if(read()?.secret!==session.secret)throw Error('Music server link changed.');
        await openExternal(link.href);
        return {enabled:!!result.enabled,connected:!!result.connected};
      }
      if(pairing){
        const secret=login?result.secret:response.headers.get('set-cookie')?.match(/(?:^|,\s*)jp=([\w-]{43});/)?.[1];
        if(!/^[\w-]{43}$/.test(secret||'') || (login&&(!/^account-[\w-]{43}$/.test(result.mode)||!/^[\w-]{1,100}$/.test(result.library))))
          throw Error('No valid session was returned.');
        const value=login?JSON.stringify({secret,origin,mode:result.mode,library:result.library}):secret;
        fs.writeFileSync(file,safeStorage.encryptString(value));
        return {connected:true,library:result.library};
      }
      if(action==='unlink'||(action==='signout-all'&&result.ok))fs.rmSync(file,{force:true});
      if(action==='info'&&result.connected) {
        const speed=require('./metered.cjs').linkMbps();
        if(speed) return {...result,linkMbps:speed};
      }
      return action==='playlist-link'?{...result,origin}:result;
    }finally{if(pairing)authorizing=false}
  }
  // Keep byte-range seeks on the same server and representation as the first response.
  // Only account-linked sessions can use their server's private queue cache.
  const playing = new Map();
  const watch = /^https:\/\/(?:(?:www|music)\.)?youtube\.com\/watch\?v=[\w-]{11}$/;
  // A download may land while the linked server is still opening a stream.
  // Only interrupt a first request. A seek must continue the same byte stream.
  const opening = new Set();
  function fileReady(url) {
    if (!watch.test(url)) return;
    for (const pending of opening) if (pending.id === url.slice(-11)) {
      pending.landed = true;
      pending.controller.abort();
    }
  }
  let unavailableUntil = 0;
  function linked(source) {
    if (!watch.test(source)) return null;
    try { const s=read(); return s?.library ? s : null; } catch { return null; }
  }
  function serverFirst(source) { return Date.now() >= unavailableUntil && !!linked(source); }
  // The renderer only sends warm hints when Windows preload is enabled.
  // Resolve at the signed-in server so a click can reuse the same lookup.
  let warming = false;
  async function prepareAudio(source) {
    if (warming || Date.now()<unavailableUntil) return;
    const session=linked(source);
    if (!session) return;
    warming=true;
    try {
      const headers={Cookie:'jp='+session.secret,Origin:session.origin,
        'X-jPlay':session.mode,'Content-Type':'application/json'};
      const r=await request(session.origin+'/hub/prepare-stream',{method:'POST',headers,
        body:JSON.stringify({url:source}),redirect:'error',signal:AbortSignal.timeout(2500)});
      await r.body?.cancel();
    } catch { /* A failed warm hint must not disable foreground playback. */ }
    finally { warming=false; }
  }
  async function serveAudio(req,source,local,lookup) {
    const range=req.headers.get('range');
    const continuing=range && !range.startsWith('bytes=0-');
    const route=playing.get(source);
    if (lookup && (!continuing || !route)) {
      const cached=await lookup();
      if (cached.status!==404) { playing.delete(source); return cached; }
    }
    const session=linked(source);
    if (continuing) {
      if (!route) return local();
      if (route.library!==session?.library || route.origin!==session?.origin) return new Response(null,{status:404});
    } else {
      playing.delete(source);
      if (!session || Date.now()<unavailableUntil) return local();
    }
    if (req.signal?.aborted || (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range))) return new Response(null,{status:416});
    const headers={Cookie:'jp='+session.secret,'Accept-Encoding':'identity'};
    if (range) headers.Range=range;
    const controller=new AbortController();
    const pending={id:source.slice(-11), controller, landed:false};
    if (!continuing && lookup) opening.add(pending);
    const timer=setTimeout(()=>controller.abort(),continuing?10000:3000);
    let response;
    try {
      response=await request(session.origin+'/stream-audio?u='+encodeURIComponent(source),{
        method:req.method==='HEAD'?'HEAD':'GET',headers,redirect:'error',
        signal:req.signal?AbortSignal.any([req.signal,controller.signal]):controller.signal,
      });
      if (read()?.secret!==session.secret || req.signal?.aborted) {
        response.body?.cancel().catch(()=>{});
        return new Response(null,{status:401});
      }
      if (pending.landed) throw Error('Local playback became available');
      if (response.headers.get('x-stream-error')==='age-verification') {
        response.body?.cancel().catch(()=>{});
        return new Response(null,{status:404,headers:{'x-stream-error':'age-verification'}});
      }
      const start=range?.match(/^bytes=(\d+)-/)?.[1];
      const returned=response.headers.get('content-range')?.match(/^bytes (\d+)-\d+\/\d+$/)?.[1];
      if (![200,206].includes(response.status) || !/^audio\//i.test(response.headers.get('content-type')||'') ||
          (response.status===206 && (!returned || (start && start!==returned))) || (continuing && response.status!==206))
        throw Error('No server audio');
      if (req.method!=='HEAD' && !continuing) {
        if (playing.size>=128) playing.delete(playing.keys().next().value);
        playing.set(source,{library:session.library,origin:session.origin});
      }
      const out={'cache-control':'private, no-store','x-jplay-source':'linked'};
      for (const name of ['content-type','content-length','content-range','accept-ranges'])
        if (response.headers.has(name)) out[name]=response.headers.get(name);
      return new Response(response.body,{status:response.status,headers:out});
    } catch {
      response?.body?.cancel().catch(()=>{});
      if (req.signal?.aborted) return new Response(null,{status:499});
      if (!response && !pending.landed) unavailableUntil=Date.now()+15000;
      if (response?.status===429) {
        const wait=response.headers.get('retry-after') || '';
        const ms=/^\d+$/.test(wait) ? Number(wait)*1000 : Date.parse(wait)-Date.now();
        unavailableUntil=Date.now()+Math.max(1000,Math.min(ms || 60000,86400000));
      }
      if (continuing) return new Response(null,{status:502});
      if (lookup) {
        if (linked(source)?.secret !== session.secret) return new Response(null,{status:401});
        const cached = await lookup();
        if (cached.status !== 404) return cached;
      }
      return local();
    } finally { opening.delete(pending); clearTimeout(timer); }
  }
  return {send,scope,serverFirst,prepareAudio,serveAudio,fileReady};
}
module.exports={createDesktopHub};
