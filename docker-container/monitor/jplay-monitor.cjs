// SPDX-License-Identifier: MIT
// Windows stdio bridge for Codex. Pin the server at enrollment. The model can
// supply an MCP request, never a target URL, credential, file or command.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createInterface}=require('node:readline');
const target=new URL(fs.readFileSync(path.join(__dirname,'endpoint.txt'),'utf8').trim());
if(target.protocol!=='https:'||target.pathname!=='/mcp/diagnostics'||target.username||target.password||target.search||target.hash)
  throw Error('Invalid jPlay monitor endpoint');
const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
// A parent running PowerShell 7 can pass its module directory to Windows
// PowerShell 5.1. Scope discovery to the matching Windows modules here.
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>k.toLowerCase()!=='psmodulepath'));
env.PSModulePath=path.join(path.dirname(ps),'Modules');
function credential(){
  try{
    return execFileSync(ps,['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop';$protected=Get-Content -LiteralPath './credential.dpapi' -Raw;[Console]::Write([Net.NetworkCredential]::new('',(ConvertTo-SecureString $protected)).Password)"],
      {encoding:'utf8',env,windowsHide:true,cwd:__dirname,stdio:['ignore','pipe','ignore']});
  }catch{throw Error('Could not open the Windows jPlay enrollment')}
}
const token=credential();
if(!/^[\w-]{43}$/.test(token))throw Error('Invalid monitor enrollment');
async function main(){
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    let id;
    try{
      if(Buffer.byteLength(line)>8192)throw Error();
      const req=JSON.parse(line);
      id=req.id;
      const res=await fetch(target,{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),
        headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'application/json, text/event-stream'},body:line});
      if(!res.ok)throw Error();
      if(res.status===202)continue;
      const reply=await res.json();
      if(reply.jsonrpc!=='2.0'||reply.id!==id)throw Error();
      process.stdout.write(JSON.stringify(reply)+'\n');
    }catch{
      if(id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32000,message:'jPlay monitor unavailable. Check HTTPS and enrollment.'}})+'\n');
    }
  }
}
main().catch(()=>{process.exitCode=1});
