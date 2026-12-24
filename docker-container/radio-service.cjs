'use strict';
// Docker handles many listeners. Share only public directory results, never a
// decoder or rewind buffer. A saved URL from sync is not a network capability.
const {publicIP,toolEnv}=require('./access.cjs');
const directories=['de1','fi1','at1'].map(id=>id+'.api.radio-browser.info');
const feeds=new Map([
  ['api.iheart.com',/^\/api\/(v2\/content\/liveStations|v3\/search\/all)$/],
  ['us.api.iheart.com',/^\/api\/(v2\/content\/liveStations\/\d+|v3\/live-meta\/stream\/\d+\/currentTrackMeta)$/],
  ['webapi.radioedit.iheart.com',/^\/graphql$/],
  ['nominatim.openstreetmap.org',/^\/search$/],
  ['opml.radiotime.com',/^\/(Search|Describe)\.ashx$/],
  ['feed.tunein.com',/^\/profiles\/s\d+\/nowPlaying$/],
  ['api.deezer.com',/^\/search$/],
  ['somafm.com',/^\/songs\/\w+\.json$/],
  ['np.tritondigital.com',/^\/public\/nowplaying$/],
  ['public.radio.co',/^\/stations\/\w+\/status$/],
  ['yp.cdnstream1.com',/^\/metadata\/\w+\/\w+\/current\.json$/],
  ['ess.api.bbci.co.uk',/^\/schedules$/],
  ['api.radioparadise.com',/^\/api\/now_playing$/],
  ['api.kexp.org',/^\/v2\/plays\/$/],
]);
const stationPath=/^\/json\/stations\/(?:search|byuuid\/[a-f0-9-]{36})$/i;
function directory(u){
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash)return false;
  if(directories.includes(u.hostname))return stationPath.test(u.pathname)||['/json/stats','/json/countrycodes'].includes(u.pathname);
  if(u.hostname==='webapi.radioedit.iheart.com'&&!/^query\b/.test(u.searchParams.get('query')?.trim()||''))return false;
  return !!feeds.get(u.hostname)?.test(u.pathname);
}
function stationAddress(u){
  return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password&&
    (!u.port||Number(u.port)>=1024)&&!u.hostname.endsWith('.local');
}
function urlOf(raw){
  if(typeof raw!=='string'||!raw||raw.length>4096)throw Error('Invalid radio URL');
  const u=new URL(raw);
  if(!stationAddress(u))throw Error('Invalid station');
  return u;
}
const commands=new Set(['pull','state','sample','pause','rewind','shuffle','live']);
function radioService({createRadio,openPublic,now=Date.now}){
  const sessions=new Map(),stations=new Map(),origins=new Set(),pending=new Map();
  const engine=allow=>createRadio({toolsDir:'/tools',env:toolEnv(),
    open:(url,headers)=>openPublic(url,headers,0,{allow,publicIP})});
  const player=()=>engine(stationAddress);
  const probes=player();
  let activeProbes=0;
  const catalogue=engine(u=>directory(u)||(u.pathname==='/status-json.xsl'&&!u.search&&origins.has(u.origin)));
  function remember(raw){
    try{
      const u=urlOf(raw);
      stations.delete(u.href);stations.set(u.href,now());
      origins.add(u.origin);
      if(stations.size>20000)stations.delete(stations.keys().next().value);
      if(origins.size>20000)origins.delete(origins.values().next().value);
      return u.href;
    }catch{return null}
  }
  function listed(u){
    if(u.origin==='https://opml.radiotime.com'&&u.pathname==='/Tune.ashx'&&/^\?id=s\d{1,9}$/.test(u.search))return true;
    return stations.has(u.href)&&now()-stations.get(u.href)<86400000;
  }
  async function request(u){
    if(!directory(u)&&!(u.pathname==='/status-json.xsl'&&!u.search&&origins.has(u.origin)))throw Error('Invalid directory');
    if(pending.has(u.href))return pending.get(u.href);
    if(pending.size>=48)throw Error('Directory busy');
    const work=catalogue.handle({op:'request',url:u.href}).then(result=>{
      if(directories.includes(u.hostname)&&stationPath.test(u.pathname)){
        const records=JSON.parse(result.text);
        if(!Array.isArray(records))throw Error('Invalid directory');
        for(const r of records.slice(0,1000))if(r?.stationuuid){
          remember(r.url_resolved);remember(r.url);
        }
      }else if(u.hostname==='api.iheart.com'&&u.pathname==='/api/v2/content/liveStations'){
        const records=JSON.parse(result.text)?.hits;
        if(Array.isArray(records))for(const r of records.slice(0,300)){
          for(const field of ['secure_shoutcast_stream','shoutcast_stream','secure_hls_stream','hls_stream'])remember(r?.streams?.[field]);
        }
      }
      return result;
    }).finally(()=>pending.delete(u.href));
    pending.set(u.href,work);
    return work;
  }
  async function selected(cmd){
    const u=urlOf(cmd.url);
    if(listed(u))return u.href;
    // Rehydrate previously starred entries after a restart, including an
    // updated broadcaster URL. Never trust a client-supplied stream address.
    const id=cmd.stationId;
    const ihr=cmd.iheartId||/^ihr-(\d+)$/.exec(id)?.[1];
    if(/^\d{1,9}$/.test(ihr)){
      const r=await request(new URL('https://api.iheart.com/api/v2/content/liveStations?limit=1&id='+ihr));
      const item=JSON.parse(r.text).hits?.find(s=>String(s.id)===String(ihr));
      for(const field of ['secure_shoutcast_stream','shoutcast_stream','secure_hls_stream','hls_stream']){
        const found=item?.streams?.[field];
        if(found){const fresh=remember(found);if(fresh)return fresh;}
      }
    }
    if(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)){
      for(const host of directories){
        try{
          const result=await request(new URL('https://'+host+'/json/stations/byuuid/'+id));
          const row=JSON.parse(result.text).find(s=>s?.stationuuid===id);
          if(listed(u))return u.href;
          const fresh=row&&(remember(row.url_resolved)||remember(row.url));
          if(fresh)return fresh;
        }catch{/* another mirror may know this station */}
      }
    }
    throw Error('Station unavailable');
  }
  function close(key){
    const entry=sessions.get(key);
    sessions.delete(key);
    entry?.player.shutdown();
  }
  function expire(){
    for(const [key,s] of sessions)if(now()-s.at>90000)close(key);
  }
  const timer=setInterval(expire,15000);
  timer.unref();
  async function handle(owner,cmd){
    if(typeof cmd.listener!=='string'||!/^[a-f0-9]{32}$/.test(cmd.listener))throw Error('Missing listener');
    const key=owner+':'+cmd.listener;
    const op=cmd.op;
    if(op==='request')return request(urlOf(cmd.url));
    if(op==='metadata'){
      const u=urlOf(cmd.url);
      if((!listed(u)&&!cmd.stationId)||activeProbes>=16)return {state:'unavailable',title:null,checkedAt:now()};
      activeProbes++;
      try{
        const data=await probes.handle({op,url:listed(u)?u.href:await selected(cmd)});
        return data.state==='failed'?{state:'failed',title:null,checkedAt:now()}:data;
      }finally{activeProbes--}
    }
    if(op==='stop'){close(key);return {stopped:true}}
    if(op==='start'){
      if(typeof cmd.stationId!=='string'||cmd.stationId.length>500||!cmd.stationId)throw Error('Missing station');
      expire();close(key);
      if(sessions.size>=8||[...sessions.values()].filter(s=>s.owner===owner).length>=2)throw Error('Player busy');
      const s={owner,player:player(),at:now()};
      sessions.set(key,s);
      try{
        const url=await selected(cmd);
        if(sessions.get(key)!==s)throw Error('Selection changed');
        return await s.player.handle({op,stationId:cmd.stationId,url});
      }catch(error){if(sessions.get(key)===s)close(key);throw error}
    }
    const s=sessions.get(key);
    if(!s||!commands.has(op))throw Error('Radio session unavailable');
    s.at=now();
    const answer=await s.player.handle({op,id:cmd.id,paused:cmd.paused===true,on:cmd.on===true,
      seconds:Math.max(0,Math.min(600,Number(cmd.seconds)||0))});
    if(answer.error)answer.error='This station is unavailable. Try a different station.';
    return answer;
  }
  return {handle,shutdown(){clearInterval(timer);for(const k of sessions.keys())close(k);probes.shutdown();catalogue.shutdown()}};
}
module.exports={radioService,directory,stationAddress};
