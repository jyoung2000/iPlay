'use strict';
const {isIP,SocketAddress}=require('node:net');

function address(value){
  if(typeof value!=='string'||value.length>45||value.includes('%'))return null;
  const family=isIP(value);
  if(family===4)return value;
  if(family!==6)return null;
  // Node can report an IPv4 peer as an IPv6-mapped address on dual-stack listeners.
  const ip=new SocketAddress({address:value,family:'ipv6'}).address;
  return ip.startsWith('::ffff:')&&isIP(ip.slice(7))===4?ip.slice(7):ip;
}
function local(ip){
  return ip==='::1'||/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|f[cd][a-f0-9]{2}:|fe[89ab][a-f0-9]:)/.test(ip);
}
function place(value){
  if(typeof value!=='string'||value.length>192)return null;
  try{value=decodeURIComponent(value).trim()}catch{return null}
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'-]{0,63}$/u.test(value)?value:null;
}
function peer(req,proxies,tunnel,lookup){
  const direct=address(req.socket?.remoteAddress);
  if(!proxies.has(direct)&&!tunnel?.trusts(req))return {ip:direct,location:direct&&local(direct)?'Local network':direct&&lookup?.(direct)||null};
  const headers=req.headers||{};
  const client=address(headers['cf-connecting-ip']);
  const ip=client && isIP(client)===4 && Number(client.split('.')[0])>=240
    ?address(headers['cf-connecting-ipv6'])||client:client;
  if(!ip)return {ip:null,location:null};
  const country=headers['cf-ipcountry'];
  const code=typeof country==='string'&&/^[A-Z]{2}$/.test(country)&&country!=='XX'?country:null;
  const city=place(headers['cf-ipcity']),region=place(headers['cf-region'])||place(headers['cf-region-code']);
  return {ip,location:lookup?.(ip)||[...new Set([city,region,code].filter(Boolean))].join(', ')||null};
}

const size=(value,encoding)=>typeof value==='string'?Buffer.byteLength(value,typeof encoding==='string'?encoding:undefined)
  :ArrayBuffer.isView(value)?value.byteLength:0;

// Observe bytes without a 'data' listener, which would start reading the request
// before an async upload handler was ready. Never inspect or retain the content.
function observe(req,res,add,flush){
  let closed=false,pending=0,tail=0;
  const push=req.push,write=res.write,end=res.end;
  add(req.readableLength||0);
  req.push=function(chunk,encoding){
    if(!closed&&chunk!=null)add(size(chunk,encoding));
    return push.apply(this,arguments);
  };
  const sendsBody=()=>!closed&&!res.writableEnded&&!res.destroyed&&req.method!=='HEAD'&&
    res.statusCode>=200&&res.statusCode!==204&&res.statusCode!==304;
  // Count successful writes, not advertised Content-Length or chunk framing.
  // A closed connection may have many bytes still buffered behind backpressure.
  function completion(n,callback){
    return function(error){
      if(!closed&&!error){pending-=n;add(n)}
      if(typeof callback==='function')return callback.apply(this,arguments);
    };
  }
  res.write=function(chunk,encoding,callback){
    if(!sendsBody())return write.apply(this,arguments);
    const n=size(chunk,encoding);
    if(typeof encoding==='function'){callback=encoding;encoding=undefined}
    pending+=n;
    try{return write.call(this,chunk,encoding,completion(n,callback))}
    catch(error){pending-=n;throw error}
  };
  res.end=function(chunk,encoding){
    if(sendsBody())tail=size(chunk,encoding);
    return end.apply(this,arguments);
  };
  function close(complete){
    if(closed)return;
    closed=true;
    req.push=push;res.write=write;res.end=end;
    add(complete?pending+tail:0);
    flush();
  }
  res.once('finish',()=>close(true));
  res.once('close',()=>close(false));
  req.once('aborted',()=>close(false));
}

// Each window includes this partial minute and 9 or 1,439 preceding minutes.
// Lifetime totals survive bucket expiry. No URL, body, cookie, or IP history.
function accountUsage(db,{now=Date.now,trustedProxies=process.env.JPLAY_TRUSTED_PROXIES||'',tunnel,lookup}={}){
  const proxies=new Set(trustedProxies.split(',').map(s=>address(s.trim())).filter(Boolean));
  const tracked=new WeakSet(),pending=new Map();
  db.exec(`CREATE TABLE IF NOT EXISTS account_usage(
      account TEXT PRIMARY KEY,total INTEGER NOT NULL,since INTEGER NOT NULL,last_seen INTEGER NOT NULL,ip TEXT,location TEXT);
    CREATE TABLE IF NOT EXISTS account_usage_minutes(
      account TEXT NOT NULL,minute INTEGER NOT NULL,bytes INTEGER NOT NULL,PRIMARY KEY(account,minute)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS account_usage_expiry ON account_usage_minutes(minute);`);
  const summary=db.prepare(`INSERT INTO account_usage VALUES(?,?,?,?,?,?) ON CONFLICT(account) DO UPDATE SET
    total=total+excluded.total,last_seen=excluded.last_seen,ip=excluded.ip,location=excluded.location`);
  const bucket=db.prepare(`INSERT INTO account_usage_minutes VALUES(?,?,?)
    ON CONFLICT(account,minute) DO UPDATE SET bytes=bytes+excluded.bytes`);
  const prune=db.prepare('DELETE FROM account_usage_minutes WHERE minute<?');
  const get=db.prepare(`SELECT a.total AS totalBytes,a.since,a.last_seen AS lastSeen,a.ip,a.location,
    COALESCE(SUM(m.bytes),0) AS dayBytes,COALESCE(SUM(m.bytes) FILTER(WHERE m.minute>=?),0) AS tenMinuteBytes
    FROM account_usage a LEFT JOIN account_usage_minutes m ON a.account=m.account AND m.minute BETWEEN ? AND ?
    WHERE a.account=? GROUP BY a.account`);
  let cleaned=null;
  function flush(id){
    const row=pending.get(id);
    if(!row)return;
    pending.delete(id);
    try{
      db.exec('SAVEPOINT usage_write');
      summary.run(id,row.bytes,row.since,row.at,row.ip,row.location);
      if(row.bytes)bucket.run(id,row.minute,row.bytes);
      if(cleaned!==row.minute)prune.run(row.minute-1439);
      db.exec('RELEASE usage_write');
      cleaned=row.minute;
    }catch{
      // A read-only/full diagnostics store must never interrupt playback.
      try{db.exec('ROLLBACK TO usage_write; RELEASE usage_write')}catch{}
    }
  }
  function track(req,res,id){
    if(typeof id!=='string'||!id||id.length>128||tracked.has(res))return;
    tracked.add(res);
    const {ip,location}=peer(req,proxies,tunnel,lookup);
    function add(bytes){
      const at=now(),minute=Math.floor(at/60000);
      let row=pending.get(id);
      if(row&&row.minute!==minute){flush(id);row=null}
      if(!row){
        row={since:at,minute,bytes:0};
        pending.set(id,row);
      }
      row.bytes+=bytes;
      row.at=at;row.ip=ip;row.location=location;
      if(at-row.since>=15000)flush(id);
    }
    observe(req,res,add,()=>flush(id));
  }
  function status(id){
    flush(id);
    const minute=Math.floor(now()/60000);
    const row=get.get(minute-9,minute-1439,minute,id);
    return row?{...row}:{totalBytes:0,dayBytes:0,tenMinuteBytes:0,since:null,lastSeen:null,ip:null,location:null};
  }
  return {track,status,clientIp:req=>peer(req,proxies,tunnel).ip||req.socket.remoteAddress};
}
module.exports={accountUsage};
