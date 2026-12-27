'use strict';
const dns=require('node:dns');
const net=require('node:net');

// The bridge verifies each provider hostname. Supply only the validated IPs
// to the actual TLS connection, including on dual-stack connections.
const internal=new net.BlockList();
for(const [host,bits] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.168.0.0',16],['192.88.99.0',24],
  ['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]
])internal.addSubnet(host,bits);
const global6=new net.BlockList();
global6.addSubnet('2000::',3,'ipv6');
for(const [host,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])internal.addSubnet(host,bits,'ipv6');
function publicIP({address,family}){
  if(![4,6].includes(family)||net.isIP(address)!==family||address.includes('%'))return false;
  if(family===6&&!global6.check(address,'ipv6'))return false;
  return !internal.check(address,family===6?'ipv6':'ipv4');
}
function publicLookup(host,options,done,resolve=dns.lookup){
  resolve(host,{...options,all:true},(error,records)=>{
    if(error||!records?.length||!records.every(publicIP))return done(Error('No public address for provider'));
    if(options.all)return done(null,records);
    done(null,records[0].address,records[0].family);
  });
}
function securityHeaders(res){
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Cross-Origin-Opener-Policy','same-origin-allow-popups');
  res.setHeader('Permissions-Policy','camera=(), geolocation=(), payment=(), usb=(), microphone=(self)');
  res.setHeader('Content-Security-Policy',[
    "default-src 'none'","base-uri 'none'","frame-ancestors 'none'","object-src 'none'","form-action 'self'",
    "script-src 'self' 'wasm-unsafe-eval'","style-src 'self' 'unsafe-inline'","worker-src 'self' blob:",
    "connect-src 'self' blob: https:","img-src 'self' data: blob: https:","font-src 'self' data:",
    "media-src 'self' blob: https:","manifest-src 'self'","frame-src https://www.youtube.com https://www.youtube-nocookie.com https://w.soundcloud.com https://open.spotify.com"
  ].join('; '));
}
function allowedHost(host,configured){
  if(!host||/[\\/@?#\s]/.test(host))return false;
  let name;
  try{name=new URL('http://'+host).hostname.toLowerCase()}catch{return false}
  if(!configured)return true;
  return ['localhost','127.0.0.1','[::1]',...configured.toLowerCase().split(',').map(v=>v.trim())].includes(name);
}
// Server paths, tool output and provider errors never need to leave Docker.
// Retain the categories used for retries and cache-pressure handling.
function message(value){
  if(value==='Background retry deferred.')return value;
  if(/cache limit|cache full|larger than/i.test(value))return 'Queue cache limit reached.';
  if(/storage|free space|disk full|ENOSPC/i.test(value))return 'Storage unavailable.';
  if(/age.restricted|confirm your age/i.test(value))return 'Age-restricted source.';
  if(/403|401|sign in|forbidden/i.test(value))return 'Source denied access (403).';
  if(/429|rate limit/i.test(value))return 'Source rate limit (429).';
  if(/timed out|timeout/i.test(value))return 'Network timeout.';
  return 'Source unavailable.';
}
function publicDownloads(value){
  if(!value||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(publicDownloads);
  const result=Object.create(null);
  for(const [name,x] of Object.entries(value)){
    if(['path','dir','exe','command','args','stderr','stdout','trace','stack','log','filePath','cookies'].includes(name))continue;
    if(name==='message'){result[name]=null;continue}
    if(name==='error'&&x){result.error=message(String(x));continue}
    if(name==='folder'||name==='saved_to'||name==='saves_to'){result[name]=x?'jPlay storage':null;continue}
    result[name]=publicDownloads(x);
  }
  return result;
}
function toolEnv(){
  // A media helper never needs the admin secret, session settings or proxy
  // configuration of its parent. Keep temporary files out of the data volume.
  return {PATH:process.env.PATH,HOME:'/tmp',LANG:'C.UTF-8',LC_ALL:'C.UTF-8',
    PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1',PYTHONPATH:'/app/guard'};
}
module.exports={publicIP,publicLookup,securityHeaders,allowedHost,publicDownloads,toolEnv};
