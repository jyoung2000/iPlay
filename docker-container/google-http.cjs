'use strict';
const dns=require('node:dns');
const https=require('node:https');
const {publicIP}=require('./access.cjs');

// Keep the configured Docker resolver, but use its asynchronous DNS interface.
// dns.lookup competes for libuv threads with every discovery worker and file job.
// Share only simultaneous queries. Reconnects always validate fresh answers.
function googleLookup(resolver=new dns.promises.Resolver({timeout:1800,tries:2})){
  const pending=new Map();
  async function addresses(host,family){
    let rows;
    if(family!==6){
      try{rows=await resolver.resolve4(host)}
      catch(error){if(family===4||error.code!=='ENODATA')throw error}
      if(rows?.length)return rows.map(address=>({address,family:4}));
    }
    if(family===4)return [];
    return (await resolver.resolve6(host)).map(address=>({address,family:6}));
  }
  return (host,options,done)=>{
    const id=host+'/'+(options.family||0);
    if(!pending.has(id)){
      pending.set(id,addresses(host,options.family).then(rows=>{
        if(!rows.length||!rows.every(publicIP))throw Error('No public address for Google');
        return rows;
      }).finally(()=>pending.delete(id)));
    }
    pending.get(id).then(rows=>{
      if(options.all)done(null,rows.slice());
      else done(null,rows[0].address,rows[0].family);
    },done);
  };
}

const lookup=googleLookup();
const agent=new https.Agent({keepAlive:true,maxSockets:8,maxFreeSockets:2,timeout:4000});
// This adapter handles just the Google JSON endpoints used below. Never follow
// a redirect with a client secret, an API key or an access token.
async function googleRequest(address,{method='GET',headers,body,signal,timing={}}){
  const url=new URL(address);
  const token=url.origin==='https://oauth2.googleapis.com'&&url.pathname==='/token';
  const metadata=url.origin==='https://youtube.googleapis.com'&&/^\/youtube\/v3\/(search|videos|channels|playlists|playlistItems)$/.test(url.pathname);
  const identity=url.origin==='https://openidconnect.googleapis.com'&&url.pathname==='/v1/userinfo'&&method==='GET';
  if(url.username||url.password||!(token&&method==='POST'||metadata&&method==='GET'||identity))
    throw Error('Unexpected Google endpoint');
  const data=token?body.toString():undefined;
  if(token)headers={'Content-Type':'application/x-www-form-urlencoded','Content-Length':Buffer.byteLength(data)};
  return new Promise((resolve,reject)=>{
    const start=Date.now();
    const req=https.request(url,{method,headers,agent,signal,lookup},res=>{
      timing.headersMs=Date.now()-start;
      const chunks=[];
      let size=0;
      res.on('error',reject);
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>1024*1024)res.destroy(Error('Google response too large'));
        else chunks.push(chunk);
      });
      res.on('end',()=>{
        const headers=new Headers();
        const retry=res.headers?.['retry-after'];
        if(typeof retry==='string')headers.set('retry-after',retry);
        resolve({status:res.statusCode,ok:res.statusCode===200,headers,
          json:async()=>JSON.parse(Buffer.concat(chunks).toString())});
      });
    });
    req.on('socket',socket=>{
      timing.reused=req.reusedSocket;
      if(!socket.connecting)return;
      socket.once('lookup',()=>{timing.dnsMs=Date.now()-start});
      socket.once('secureConnect',()=>{timing.tlsMs=Date.now()-start});
    });
    req.on('error',reject);
    req.end(data);
  });
}
module.exports={googleRequest,googleLookup};
