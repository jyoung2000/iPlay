'use strict';
const base = 'https://jplay.jymedia.cc';
const watch = /^https:\/\/(?:(?:www|music)\.)?youtube\.com\/watch\?v=[\w-]{11}$/;
const allowed = ['content-type','content-length','content-range','accept-ranges'];

// Only public watch links and search terms cross this boundary. No linked library,
// browser cookies, provider credentials, request headers or redirects.
function createFallback(request = fetch, now = Date.now) {
  let cookie, expires = 0, pending, paused = 0;
  const routes = new Map();
  function canUse(req) {
    return !req.headers['x-jplay-fallback'] && !/^jplay\.jymedia\.cc\.?(?::\d+)?$/i.test(req.headers.host || '');
  }
  function check(r) {
    if (r.status === 429) {
      const after = r.headers.get('retry-after');
      const ms = /^\d+$/.test(after || '') ? Number(after)*1000 : Date.parse(after) - now();
      paused = now() + Math.max(1000, Math.min(ms || 60000, 86400000));
    }
    if (r.status === 401 || r.status === 403) cookie = null;
    if (!r.ok) { r.body?.cancel().catch(()=>{}); throw Error('Public service unavailable'); }
  }
  async function session() {
    if (now() < paused) throw Error('Public service cooling down');
    if (cookie && now() < expires) return cookie;
    return pending ??= (async () => {
      const r = await request(base+'/', {redirect:'error', signal:AbortSignal.timeout(5000)});
      check(r);
      r.body?.cancel().catch(()=>{});
      const token = r.headers.get('set-cookie')?.match(/(?:^|,\s*)(jp=[\w-]{43});/)?.[1];
      if (!token) throw Error('Missing guest session');
      expires = now()+3600000;
      return cookie = token;
    })().catch(e => { paused = Math.max(paused,now()+15000); throw e; }).finally(()=>{ pending = null; });
  }
  async function search({query,limit,background}) {
    const unavailable = {status:'unavailable',items:[]};
    if (typeof query !== 'string' || query.trim().length < 2 || query.length > 200 || /:\/\/|[\x00-\x1f]/.test(query)) return unavailable;
    try {
      const headers = {cookie:await session(),origin:base,'x-jplay':'guest','x-jplay-fallback':'1','content-type':'application/json'};
      const r = await request(base+'/hub/youtube-public',{redirect:'error',method:'POST',headers,
        signal:AbortSignal.timeout(9000),body:JSON.stringify({query,limit:Number.isInteger(limit)?Math.max(1,Math.min(20,limit)):10,background:background===true})});
      check(r);
      const data = await r.json();
      return {status:data.status,items:Array.isArray(data.items)?data.items.slice(0,20):[],cached:!!data.cached,retryAt:data.retryAt};
    } catch { return {...unavailable,retryAt:Math.max(paused,now()+15000)}; }
  }
  async function serve(req, url, direct) {
    if (!watch.test(url) || req.signal?.aborted) return direct();
    const range = req.headers.get('range');
    if (range && !/^bytes=\d*-\d*$/.test(range)) return direct();
    const known = routes.get(url);
    const pinned = known && known.until > now();
    // A continuation must stay on the same representation; byte offsets are not portable.
    if (range && !/^bytes=0-/.test(range) && !(pinned && known.hosted)) return direct();
    let primary;
    function remember(hosted) {
      if (routes.size >= 128) routes.delete(routes.keys().next().value);
      routes.set(url,{hosted,until:now()+600000});
    }
    if (!pinned || !known.hosted) {
      primary = await direct();
      if (primary.ok) { remember(false); return primary; }
      if (primary.headers.has('x-stream-error') || ![404,502,503,504].includes(primary.status) || req.signal?.aborted) return primary;
    }
    try {
      const headers = {cookie:await session(),'x-jplay-fallback':'1','accept-encoding':'identity'};
      if (range) headers.range = range;
      const ctrl = new AbortController();
      const timer = setTimeout(()=>ctrl.abort(),15000);
      let r;
      try {
        r = await request(base+'/stream-audio?u='+encodeURIComponent(url),{headers,redirect:'error',
          method:req.method==='HEAD'?'HEAD':'GET',signal:req.signal?AbortSignal.any([req.signal,ctrl.signal]):ctrl.signal});
      } finally { clearTimeout(timer); }
      if (r.headers.get('x-stream-error')==='age-verification') {
        r.body?.cancel().catch(()=>{});
        return new Response(null,{status:404,headers:{'x-stream-error':'age-verification'}});
      }
      check(r);
      if (![200,206].includes(r.status) || !/^audio\//i.test(r.headers.get('content-type')||'') ||
          (r.status===206 && !/^bytes \d+-\d+\/\d+$/.test(r.headers.get('content-range')||'')) ||
          (range && !range.startsWith('bytes=0-') && r.status!==206)) {
        r.body?.cancel().catch(()=>{});
        throw Error('Invalid audio');
      }
      primary?.body?.cancel().catch(()=>{});
      const out = {'cache-control':'private, no-store','x-jplay-source':'hosted'};
      for (const h of allowed) if (r.headers.has(h)) out[h] = r.headers.get(h);
      remember(true);
      return new Response(r.body,{status:r.status,headers:out});
    } catch {
      routes.delete(url);
      return primary || new Response(null,{status:502});
    }
  }
  return {serve,search,canUse};
}
module.exports = {createFallback};
