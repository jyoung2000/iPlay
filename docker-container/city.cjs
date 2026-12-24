'use strict';
const fs=require('node:fs'),path=require('node:path');

// DB-IP City Lite (CC BY 4.0). Never transmit addresses to an API. Bound
// repeated lookups for media requests and avoid loading a second copy per user.
function cityDatabase(){
  const file=path.join(__dirname,'.geo/city.mmdb');
  if(!fs.existsSync(file))return null;
  const {Reader}=require('./.geo/node_modules/mmdb-lib');
  const reader=new Reader(fs.readFileSync(file));
  const cache=new Map();
  return function lookup(ip){
    if(cache.has(ip))return cache.get(ip);
    let location=null;
    try{
      const data=reader.get(ip);
      const parts=[data?.city?.names?.en,data?.subdivisions?.[0]?.names?.en,data?.country?.iso_code];
      location=[...new Set(parts.filter(Boolean))].join(', ')||null;
    }catch{ /* An unknown address does not block playback. */ }
    if(cache.size>=512)cache.delete(cache.keys().next().value);
    cache.set(ip,location);
    return location;
  };
}
module.exports={cityDatabase};
