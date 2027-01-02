'use strict';

// One-shot, operator-supplied list of missing positions in a linked phone's
// queue. Neither the plan nor its progress contains a title, URL or token.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {queueTracks,queueSources}=require('./queue-sources.cjs');
const digest=value=>createHash('sha256').update(value).digest('hex');
const lifetime=2*3600000,spacing=12000;

function queryFor(track){
  const artists=(Array.isArray(track.artists)&&track.artists.length?track.artists:[track.artist])
    .filter(a=>typeof a==='string'&&a.trim()).map(a=>a.trim());
  const first=artists[0]||'';
  const lead=artists.length===1&&/, .*?(?:, | & )/.test(first)?first.split(', ')[0].trim():first;
  if(!lead||typeof track.title!=='string'||!track.title.trim())return;
  const q=(lead+' '+track.title.trim()).replace(/\s+/g,' ');
  if(q.length<=240)return q;
}

function phones(db){
  const rows=db.prepare(`SELECT DISTINCT a.account id,c.directory cacheId FROM account_sessions a
    JOIN devices d ON a.device=d.id JOIN accounts u ON u.id=a.account
    LEFT JOIN account_cache c ON c.account=a.account WHERE d.kind='phone' AND u.disabled=0`).all();
  if(db.prepare("SELECT 1 FROM devices WHERE kind='android'").get())rows.push(null);
  return rows;
}

function locate({root,db},plan,workerFor,slot){
  const found=[];
  for(const owner of phones(db)){
    if(owner&&!/^[\w-]{43}$/.test(owner.id))continue;
    const file=owner&&path.join(root,'Accounts',owner.id,'jplay.db');
    if(file&&!fs.existsSync(file))continue;
    const source=file?new DatabaseSync(file,{readOnly:true,timeout:1500}):db;
    try{
      const body=source.prepare("SELECT body FROM records WHERE id='queue'").get()?.body;
      if(!body)continue;
      const tracks=queueTracks(JSON.parse(body)),rows=new Map();
      for(const [key,t] of tracks){
        const tag=digest(key).slice(0,12);
        rows.set(tag,rows.has(tag)?null:t);
      }
      if(!plan.window.every(tag=>rows.get(tag)))continue;
      const selected=plan.slots.map(n=>rows.get(plan.window[n-1]));
      if(!slot){found.push({count:selected.filter(queryFor).length});continue}
      const track=rows.get(plan.window[slot-1]);
      const worker=workerFor(owner);
      const hints=queueSources({db:source},{wantSources:true,wantAllSources:true},{conflicts:[]},
        worker.hasLocal,worker.savedSources?.()||[],{selection:new Set([track.key])});
      found.push({held:hints.ready.has(track.key),query:queryFor(track),
        valid:()=>phones(db).some(row=>row?.id===owner?.id)});
    }finally{if(file)source.close()}
  }
  if(found.length===1)return found[0];
}

function scheduleLookups({root,db,youtube,workerFor,now=Date.now,later=setTimeout}){
  const file=path.join(root,'lookup-retry.json');
  if(!fs.existsSync(file))return;
  const report=path.join(root,'lookup-retry-status.json');
  function save(state){
    fs.writeFileSync(report+'.tmp',JSON.stringify(state),{mode:0o600});
    fs.renameSync(report+'.tmp',report);
  }
  try{
    const raw=fs.readFileSync(file,'utf8'),plan=JSON.parse(raw),id=digest(raw);
    const {window,slots,start}=plan,at=Date.parse(start);
    if(!Number.isFinite(at)||!Array.isArray(window)||!window.length||window.length>50||
      !window.every(tag=>/^[a-f0-9]{12}$/.test(tag))||new Set(window).size!==window.length||
      !Array.isArray(slots)||!slots.length||slots.length>50||new Set(slots).size!==slots.length||
      !slots.every(n=>Number.isInteger(n)&&n>0&&n<=window.length))throw Error();
    let state=fs.existsSync(report)&&JSON.parse(fs.readFileSync(report,'utf8'));
    if(!state||state.id!==id)state={id,start,next:at,results:[]};
    if(state.done)return;
    function finish(reason){
      state.done=reason;state.finished=now();save(state);
    }
    function wait(){
      save(state);
      later(()=>step().catch(()=>console.warn('Catalog retry stopped')),Math.max(0,Math.min(3600000,state.next-now()))).unref();
    }
    async function step(){
      if(now()>=at+lifetime)return finish('expired');
      if(now()<state.next)return wait();
      if(!fs.existsSync(file)||digest(fs.readFileSync(file))!==id)return finish('cancelled');
      if(!youtube.publicEnabled())return finish('disabled');
      const slot=slots[state.results.length];
      if(!slot)return finish('complete');
      const row=locate({root,db},plan,workerFor,slot);
      if(!row)return finish('queue-changed');
      const result={slot,status:'interrupted'};
      // Claim before calling the provider. Restarting during a request must
      // not charge the same recording twice.
      state.results.push(result);state.next=now()+spacing;save(state);
      if(row.held)result.status='held';
      else if(!row.query)result.status='incomplete-credit';
      else {
        const page=await youtube.searchResult(row.query,10,true,row.valid);
        if(page.status==='cooldown'&&page.retryAt>now()&&page.retryAt<at+lifetime&&(state.pauses||0)<6){
          state.pauses=(state.pauses||0)+1;
          state.results.pop();state.next=Math.max(state.next,page.retryAt+1000);return wait();
        }
        Object.assign(result,{status:page.status,count:page.items.length,cached:!!page.cached});
        if(!['ok','empty'].includes(page.status))return finish(page.status);
      }
      if(state.results.length===slots.length)return finish('complete');
      state.next=now()+spacing;wait();
    }
    wait();
  }catch{console.warn('Catalog retry plan could not be armed')}
}
module.exports={locate,scheduleLookups};
