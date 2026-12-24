// SPDX-License-Identifier: MIT
'use strict';
const {readFileSync}=require('node:fs');
const {createHash,timingSafeEqual}=require('node:crypto');
const path=require('node:path');
const day=86400000;
const sources=['server','android','web','windows'];
const annotations={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const page={type:'integer',minimum:0};
const tools=[
  {name:'jplay_sessions',description:'Linked clients and guest sessions. Anonymous labels, reported browser/device types, last seen and pre-sync queue observations. Follow nextOffset to see every page.',
    inputSchema:{type:'object',additionalProperties:false,properties:{guestsOnly:{type:'boolean'},offset:page}},annotations},
  {name:'jplay_logs',description:'Last 24 hours of sanitized jPlay events across all sessions. Filter by session scope, platform or event area. Pass nextBefore as before for older events.',
    inputSchema:{type:'object',additionalProperties:false,properties:{scope:{type:'string',maxLength:32},source:{type:'string',enum:sources},area:{type:'string',maxLength:32},before:page}},annotations},
];
function authorized(root,req){
  if(req.method!=='POST'||req.headers.origin||req.headers.cookie)return false;
  const match=/^Bearer ([\w-]{43})$/.exec(req.headers.authorization||'');
  if(!match)return false;
  try{
    const digest=readFileSync(path.join(root,'.diagnostics-mcp.sha256'),'ascii').trim();
    return /^[a-f0-9]{64}$/.test(digest)&&timingSafeEqual(createHash('sha256').update(match[1]).digest(),Buffer.from(digest,'hex'));
  }catch{return false}
}
function classify(ua='',tablet=false){
  const device=tablet||/iPad/.test(ua)?'iPad':/iPhone|iPod/.test(ua)?'iPhone':
    /Android/.test(ua)?(/Mobile/.test(ua)?'Android phone':'Android tablet'):
    /Windows/.test(ua)?'Windows':/Macintosh/.test(ua)?'Mac':/CrOS/.test(ua)?'ChromeOS':/Linux/.test(ua)?'Linux':'Unknown';
  const browser=/Edg[AiOS]*\//.test(ua)?'Edge':/Firefox|FxiOS/.test(ua)?'Firefox':
    /SamsungBrowser/.test(ua)?'Samsung Internet':/OPR\//.test(ua)?'Opera':
    /; wv\)/.test(ua)?'WebView':/Chrome|CriOS/.test(ua)?'Chrome':/Safari/.test(ua)?'Safari':'Unknown';
  return {device,browser};
}
const scopePattern=/^(?:Shared|Apple check|Discovery pool|(?:Account|Guest) [a-f0-9]{6})$/;
const validInt=n=>Number.isSafeInteger(n)&&n>=0;
function monitor(db,{guestScope,accountScope},clock=Date.now){
  db.exec('CREATE TABLE IF NOT EXISTS diagnostic_clients(id TEXT PRIMARY KEY, browser TEXT, device TEXT, at INTEGER, synced INTEGER, base INTEGER, rev INTEGER, count INTEGER, ordering TEXT, conflicts INTEGER)');
  const put=db.prepare('INSERT INTO diagnostic_clients(id,browser,device,at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET browser=excluded.browser,device=excluded.device,at=excluded.at');
  const update=db.prepare('UPDATE diagnostic_clients SET synced=?,base=?,rev=?,count=?,ordering=?,conflicts=? WHERE id=?');
  const recent=new Map();
  function observe(id,req,kind){
    const tablet=req.headers['x-jplay-tablet']==='1';
    const now=clock(), prior=recent.get(id);
    if(prior && prior.until>now && (!tablet||prior.tablet))return;
    const raw=req.headers['user-agent']||'';
    const info=classify(raw,tablet||!!prior?.tablet);
    if(kind==='phone'||kind==='android'){info.browser='jPlay APK';info.device='Android'}
    try{
      put.run(id,info.browser,info.device,now);
      if(recent.size>=2048)recent.delete(recent.keys().next().value);
      recent.set(id,{until:now+60000,tablet:info.device==='iPad'});
    }catch{}
  }
  function synced(id,p,answer){
    const probe=p.queueProbe;
    const valid=validInt(probe?.count)&&probe.count<=20000&&typeof probe.order==='string'&&/^[a-f0-9]{8}$/.test(probe.order);
    try{
      // A service-only tick has no rendered queue. Never claim a server
      // response is proof that the screen has applied it.
      if(valid)update.run(clock(),p.queueBaseRev??null,answer.queueRev??null,probe.count,probe.order,answer.conflicts?.length??0,id);
    }catch{}
  }
  function prune(){db.prepare('DELETE FROM diagnostic_clients WHERE at<? OR id NOT IN (SELECT id FROM devices)').run(clock()-day)}
  function list({guestsOnly=false,offset=0}){
    if(!validInt(offset)||typeof guestsOnly!=='boolean')return;
    const rows=db.prepare("SELECT d.id,d.kind,s.label,s.seen,a.account,c.browser,c.device,c.synced,c.base,c.rev,c.count,c.ordering,c.conflicts FROM devices d JOIN sessions s USING(id) LEFT JOIN account_sessions a ON d.id=a.device LEFT JOIN diagnostic_clients c ON d.id=c.id AND c.at>? WHERE (?=0 OR d.kind='guest') AND (d.kind!='guest' OR s.seen>?) ORDER BY s.seen DESC,d.id LIMIT 51 OFFSET ?").all(clock()-day,Number(guestsOnly),clock()-day,offset);
    return {nextOffset:rows.length>50?offset+50:null,sessions:rows.slice(0,50).map(row=>{
      const info=classify(row.label||'');
      const scope=row.kind==='guest'?guestScope(row.id):row.account?accountScope(row.account):'Shared';
      return {scope,kind:row.kind,browser:row.browser||info.browser,device:row.device||info.device,seen:new Date(row.seen).toISOString(),
        ...(row.synced?{screenBeforeSync:{at:new Date(row.synced).toISOString(),count:row.count,order:row.ordering,base:row.base,serverRevision:row.rev,conflicts:row.conflicts}}:{})};
    })};
  }
  function logs({scope,source,area,before=Number.MAX_SAFE_INTEGER}){
    if(!validInt(before)||scope!==undefined&&(typeof scope!=='string'||!scopePattern.test(scope))||
       source!==undefined&&!sources.includes(source)||area!==undefined&&(typeof area!=='string'||!/^[-a-z]{1,32}$/.test(area)))return;
    const filters=['id<?','at>?'], values=[before,clock()-day];
    if(scope){filters.push('scope=?');values.push(scope)}
    if(source){filters.push('source=?');values.push(source)}
    if(area){filters.push("event LIKE ?");values.push(area+' %')}
    // Only the existing fixed-vocabulary, independently validated log is read.
    const rows=db.prepare('SELECT id,at,scope,source,event FROM user_events WHERE '+filters.join(' AND ')+' ORDER BY id DESC LIMIT 101').all(...values);
    return {nextBefore:rows.length>100?rows[99].id:null,events:rows.slice(0,100).map(({at,scope,source,event})=>({at:new Date(at).toISOString(),scope,source,event}))};
  }
  function rpc(request){
    const {id,method,params}=request;
    const msg={jsonrpc:'2.0',id:id??null};
    const error=(code,message)=>({...msg,error:{code,message}});
    if(request.jsonrpc!=='2.0'||typeof method!=='string')return error(-32600,'Invalid request');
    if(id===undefined&&method.startsWith('notifications/'))return null;
    if(typeof id!=='string'&&!Number.isSafeInteger(id))return error(-32600,'Invalid id');
    if(method==='initialize')return {...msg,result:{protocolVersion:['2025-11-25','2025-06-18','2025-03-26','2024-11-05'].includes(params?.protocolVersion)?params.protocolVersion:'2025-06-18',
      capabilities:{tools:{}},serverInfo:{name:'jplay-diagnostics',version:'1.0.0'}}};
    if(method==='ping')return {...msg,result:{}};
    if(method==='tools/list')return {...msg,result:{tools}};
    if(method!=='tools/call')return error(-32601,'Method not found');
    const tool=tools.find(t=>t.name===params?.name), args=params?.arguments??{};
    if(!tool||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(tool.inputSchema.properties,k)))return error(-32602,'Invalid tool or arguments');
    const data=tool.name==='jplay_sessions'?list(args):logs(args);
    return data?{...msg,result:{content:[{type:'text',text:JSON.stringify(data)}]}}:error(-32602,'Invalid filters');
  }
  return {observe,synced,prune,rpc};
}
module.exports={monitor,authorized,classify};
