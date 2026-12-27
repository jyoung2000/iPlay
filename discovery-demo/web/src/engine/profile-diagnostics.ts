import { dl, hubRequest } from './downloads';

export interface Diagnostics {
  lastSuccess?:number; lastFailure?:number; reason?:string; requestsToday:number;
  cooldownUntil?:number; inFlight:number; native?:boolean; verdict?:string;
}
type Observation = Diagnostics & {day:string; savedAt:number|null};
const running=new Map<string,Promise<Diagnostics>>();
const key=(id:string)=>`jplay.yt.check.${encodeURIComponent(id)}`;
const today=()=>new Date().toISOString().slice(0,10);
const reasons:Record<string,string>={rotated:'Sign in again on this device.',none:'No sign-in saved here.',bot:'YouTube refused this check. Wait before retrying.',network:'Check the network connection.'};
// Native accounts hold local sign-ins, not server catalog tokens. Count checks only.
async function local(id:string):Promise<Observation> {
  const status=await dl.ytCookies(id);
  const empty={day:today(),savedAt:status.saved_at,requestsToday:0,native:true,inFlight:Number(running.has(id))};
  try {
    const saved=JSON.parse(localStorage.getItem(key(id))||'null') as Observation|null;
    if(status.saved && saved && saved.savedAt===status.saved_at) {
      return {...saved,...empty,requestsToday:saved.day===today()?saved.requestsToday:0};
    }
    if(saved)localStorage.removeItem(key(id));
  } catch { /* Local storage can be unavailable in a private session. */ }
  return empty;
}
async function server(id:string,action:'status'|'test'|'retry') {
  const reply=await hubRequest<{diagnostics?:Diagnostics}>('youtube',{action,accountId:id});
  return reply.diagnostics;
}
export async function profileDiagnostics(id:string):Promise<Diagnostics|undefined>{
  if(window.AirwaveNative?.docker)return server(id,'status');
  return local(id);
}
async function check(id:string,retry:boolean):Promise<Diagnostics>{
  if(window.AirwaveNative?.docker){
    const result=await server(id,retry?'retry':'test');
    if(!result)throw Error('Update the music server to check this account.');
    return result;
  }
  const d=await local(id);
  if((d.cooldownUntil??0)>Date.now())return {...d,inFlight:0};
  const outcome=await dl.ytCookiesTest(id).catch(()=>({ok:false,verdict:'network'}));
  const now=Date.now();
  const latest=await dl.ytCookies(id);
  if(!latest.saved||latest.saved_at!==d.savedAt)throw Error('The local sign-in changed. Check it again.');
  const verdict=outcome.ok?'ok':Object.hasOwn(reasons,outcome.verdict)?outcome.verdict:'unknown';
  const next:Observation={...d,verdict,inFlight:0,requestsToday:d.requestsToday+1};
  if(outcome.ok){next.lastSuccess=now;delete next.cooldownUntil;}
  else {
    next.lastFailure=now;next.reason=reasons[verdict]??'Could not verify the local sign-in.';
    next.cooldownUntil=now+(verdict==='bot'?60000:10000);
  }
  try{localStorage.setItem(key(id),JSON.stringify(next));}catch{ /* Display even when persistence is off. */ }
  return next;
}
export function testProfileAccount(id:string,retry:boolean):Promise<Diagnostics>{
  const current=running.get(id);
  if(current)return current;
  const job=check(id,retry).finally(()=>running.delete(id));running.set(id,job);return job;
}
