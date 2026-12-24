'use strict';
// Package DB-IP City Lite locally. No user addresses are sent to this service.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {gunzipSync}=require('node:zlib');
const {execFileSync}=require('node:child_process');
const dir=path.join(__dirname,'.geo');
const month='2026-12';
const digest='dc396b232a99182db699de768ac8348556b8c6a4c7c5b2bd50620c521560a9dd';
const file=path.join(dir,'city.mmdb');
function valid(bytes){return crypto.createHash('sha256').update(bytes).digest('hex')===digest}
async function prepare(){
  fs.mkdirSync(dir,{recursive:true});
  if(!fs.existsSync(file)||!valid(fs.readFileSync(file))){
    const response=await fetch('https://download.db-ip.com/free/dbip-city-lite-'+month+'.mmdb.gz',{signal:AbortSignal.timeout(120000)});
    if(!response.ok)throw Error('DB-IP download failed, check the pinned database release');
    const data=gunzipSync(Buffer.from(await response.arrayBuffer()),{maxOutputLength:200000000});
    if(!valid(data))throw Error('Unexpected city database digest');
    fs.writeFileSync(file,data);
  }
  const reader=path.join(dir,'node_modules/mmdb-lib');
  if(!fs.existsSync(reader)||require(path.join(reader,'package.json')).version!=='3.0.5'){
    execFileSync('npm',['install','--prefix','.','--omit=dev','--no-fund','--ignore-scripts','--no-audit','--save-exact','mmdb-lib@3.0.5'],
      {cwd:dir,shell:process.platform==='win32',stdio:'inherit'});
  }
  const {Reader}=require(reader);
  if(!new Reader(fs.readFileSync(file)).get('1.1.1.1')?.country?.iso_code)throw Error('DB-IP reader unavailable');
  console.log('DB-IP City Lite '+month+' verified');
}
prepare().catch(err=>{console.error(err.message);process.exitCode=1});
