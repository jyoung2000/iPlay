'use strict';
(() => {
  let mode=document.currentScript.dataset.mode;
  let stamp=document.currentScript.dataset.session;
  let changed=false;
  const account=mode.startsWith('account-');
  const linked=mode==='web'||account;
  if(linked && window.isSecureContext && navigator.serviceWorker?.register){
    void navigator.serviceWorker.register('/replay-worker.js').catch(()=>{});
  }
  if(linked){
    // Never persist another device's queue, resume point or recommendations into guest storage.
    const memory=new Map(),preferences=window.localStorage;
    // With sync enabled, only the current library handoff can restore a
    // selection. Do not race it with yesterday's track or a retired library.
    const library=document.currentScript.dataset.library;
    const resumeKey='jplay.resume.'+mode+'.'+library;
    const autoKey='jplay.auto-sync.'+library;
    const localResume=()=>library && preferences.getItem(autoKey)==='off';
    const scoped=k=>k==='airwave.resume'?resumeKey:k;
    const device=k=>k==='airwave.resume'?localResume():
      k==='jplay.web-audio'||k==='airwave.volume'||/^jplay\.auto-sync\.[\w-]{1,100}$/.test(k);
    try{
      preferences.removeItem('jplay.resume.'+mode);
      if(!localResume())preferences.removeItem(resumeKey);
    }catch{}
    Object.defineProperty(window,'localStorage',{value:{
      get length(){return memory.size},getItem:k=>device(k)?preferences.getItem(scoped(k)):memory.get(String(k))??null,
      setItem(k,v){
        if(k===autoKey){
          memory.delete('airwave.resume');
          if(v!=='off')preferences.removeItem(resumeKey);
        }
        if(device(k))preferences.setItem(scoped(k),v);
        else memory.set(String(k),String(v));
      },
      removeItem:k=>device(k)?preferences.removeItem(scoped(k)):memory.delete(String(k)),
      key:i=>Array.from(memory.keys())[i]??null,clear:()=>memory.clear()
    }});
  }
  let switching=false;
  const catalogReads=new Map();
  const readers=new Map();
  let catalogUntil=0;
  // Leave room below the server's 600/minute limit. Pace metadata bursts
  // without queuing controls, sync or media requests behind searches.
  let nextRead=-Infinity;
  // Tabs with the same session spend one server allowance. Exchange only
  // reservations and deadlines, never catalog data or credentials.
  let pace;
  function share(value){try{pace?.postMessage(value)}catch{}}
  if(stamp && typeof window.BroadcastChannel==='function')try{
    pace=new window.BroadcastChannel('jplay-catalog-'+stamp);
    pace.onmessage=({data})=>{
      if(!stamp)return;
      const now=Date.now();
      // Peer messages arrive after simultaneous reservations. Count those
      // slots beyond the four-second local queue, or every saturated tab
      // admits another request on every tick. Bound stale debt to one minute.
      if(data==='slot')nextRead=Math.min(now+60000,Math.max(now-4000,nextRead)+125);
      else if(Number.isFinite(data)&&data>now)catalogUntil=Math.max(catalogUntil,Math.min(data,now+60000));
    };
  }catch{}
  // Local Docker commonly serves HTTP/1.1. Slow catalog reads must leave
  // browser connections available for audio, the selected song and controls.
  const protocol=window.performance?.getEntriesByType?.('navigation')?.[0]?.nextHopProtocol;
  const serialConnections=protocol==='http/1.1'||protocol==='http/1.0';
  const waiting=[];
  let activeReads=0;
  async function catalogRequest(body,controller){
    const signal=controller.signal;
    const now=Date.now(), started=mode, session=stamp;
    const slot=Math.max(now-4000,nextRead);
    // Spend an earlier slot on the selected song. Every request still
    // advances the same shared clock. The extra second bounds priority debt.
    const priority=body.foreground===true;
    const delay=slot-now-(priority?4000:0);
    if(delay>(priority?1000:4000))return {status:429,error:'Catalog is busy. Try again shortly.'};
    nextRead=slot+125;
    share('slot');
    if(delay>0){
      await new Promise(resolve=>setTimeout(resolve,delay));
      if(signal.aborted)return {error:'Cancelled'};
      if(started!==mode||session!==stamp)return {error:'Session changed'};
      if(Date.now()<catalogUntil)return {status:429,error:'Catalog is busy. Try again shortly.'};
    }
    if(!serialConnections||priority)return post('request',body,controller);
    if(activeReads>=3){
      const granted=await new Promise(resolve=>{
        const grant=()=>{clearTimeout(timer);signal.removeEventListener('abort',drop);resolve(true)};
        const drop=()=>{
          clearTimeout(timer);
          signal.removeEventListener('abort',drop);
          const index=waiting.indexOf(grant);
          if(index!==-1)waiting.splice(index,1);
          resolve(false);
        };
        const timer=setTimeout(drop,Math.max(0,4000-(Date.now()-now)));
        signal.addEventListener('abort',drop,{once:true});
        grant.search=body.search===true;
        const index=grant.search?waiting.findIndex(other=>!other.search):-1;
        if(index<0)waiting.push(grant);else waiting.splice(index,0,grant);
      });
      if(!granted)return {status:429,error:'Catalog is busy. Try again shortly.'};
    }else activeReads++;
    try{
      if(signal.aborted)return {error:'Cancelled'};
      if(started!==mode||session!==stamp)return {error:'Session changed'};
      if(Date.now()<catalogUntil)return {status:429,error:'Catalog is busy. Try again shortly.'};
      return await post('request',body,controller);
    }finally{
      const next=waiting.shift();
      if(next)next();
      else activeReads--;
    }
  }
  // Share only identical in-flight reads, including the complete headers and
  // limits. Never share a mutation or reuse a response from another session.
  function cancelRequest(id){
    const flight=readers.get(id);
    if(!flight)return;
    readers.delete(id);
    if(--flight.count===0)flight.controller.abort();
  }
  async function catalog(id,json){
    const body=JSON.parse(json);
    const read=body.url&&!body.body&&['GET','HEAD'].includes(body.method||'GET');
    if(Date.now()<catalogUntil)return {status:429,error:'Catalog is busy. Try again shortly.'};
    let flight=read&&catalogReads.get(json);
    if(!flight||flight.controller.signal.aborted){
      const controller=new AbortController();
      flight={controller,count:0,charged:false,result:catalogRequest(body,controller)};
      if(read&&json.length<=16384&&catalogReads.size<128)catalogReads.set(json,flight);
    }
    readers.set(id,flight);
    flight.count++;
    try{
      const result=await flight.result;
      if(readers.get(id)!==flight)return {error:'Cancelled'};
      if(flight.charged&&!result.error)return {...result,wire:0};
      flight.charged=true;
      return result;
    }finally{
      if(readers.get(id)===flight)readers.delete(id);
      if(catalogReads.get(json)===flight)catalogReads.delete(json);
    }
  }
  // Safari can leave a request suspended when the tablet goes to sleep.
  // Only repeat reads and the idempotent cache plan, inside the UI's own
  // deadlines (6s for the guest offer, 30s for downloader commands).
  async function request(route,body,started,controller){
    const plan=route==='guest-start'?[2400,3200]:
      route==='downloads'&&['local','local-batch','cache-config'].includes(body.op)?[6000,10000]:[60000];
    const options={method:'POST',cache:'no-store',headers:{'Content-Type':'application/json','X-jPlay':started,
      ...(typeof navigator!=='undefined'&&navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1?{'X-jPlay-Tablet':'1'}:{}),
      ...(stamp?{'X-jPlay-Page':stamp}:{})},
      body:JSON.stringify(body),priority:route==='request'?(body.foreground?'high':'low'):
        plan.length>1||['admin','playhead','sync','account'].includes(route)?'high':'auto'};
    for(let attempt=0;;attempt++){
      const ms=plan[attempt];
      let timer;
      try{
        // Some WebKit versions have AbortController but no AbortSignal.timeout.
        let signal;
        if(controller&&typeof AbortSignal.any==='function'&&typeof AbortSignal.timeout==='function'){
          signal=AbortSignal.any([controller.signal,AbortSignal.timeout(ms)]);
        }else if(!controller&&typeof AbortSignal.timeout==='function')signal=AbortSignal.timeout(ms);
        else{
          const abort=controller||new AbortController();
          timer=setTimeout(()=>abort.abort(),ms);
          signal=abort.signal;
        }
        const result=await fetch('/hub/'+route,{...options,signal});
        if(started!==mode)throw Error('Session changed');
        if(!switching&&((result.status===401&&!['pair','account'].includes(route))||
          (result.status===409&&result.headers.get('X-jPlay-Refresh')==='session'))){
          if(window.jplayPageExpired)window.jplayPageExpired();
          else location.reload();
        }
        // Only the server's own per-session catalogue lane is exhausted.
        // Provider errors arrive inside a successful bridge envelope. Never
        // delay playback, downloads, sync or explicit YouTube metadata calls.
        if(route==='request'&&result.status===429){
          const seconds=Number(result.headers.get('Retry-After'));
          const wait=seconds>0&&Number.isFinite(seconds)?Math.min(60,seconds):5;
          if(started===mode&&options.headers['X-jPlay-Page']===stamp){
            catalogUntil=Math.max(catalogUntil,Date.now()+wait*1000);
            share(catalogUntil);
          }
          const data=await result.json().catch(()=>null);
          return {status:429,error:data?.error||'Catalog is busy. Try again shortly.'};
        }
        const data=await result.json();
        if(started!==mode)throw Error('Session changed');
        if([502,503,504].includes(result.status)&&attempt+1<plan.length)throw Error('Busy');
        if(result.ok&&(['account','pair','unlink'].includes(route)||(route==='ticket'&&data.upgraded)||(route==='signout-all'&&data.ok))){
          // Registration may still be importing the guest queue. Don't refresh
          // this tab during that handoff. Other tabs must recheck their cookies.
          stamp=undefined;
          pace?.close();
          pace=undefined;
          changed=true;
          try{
            const channel=new BroadcastChannel('jplay-session');
            channel.postMessage('recheck');
            channel.close();
          }catch{}
        }
        if((route==='account'||(route==='ticket'&&data.upgraded))&&result.ok){
          catalogReads.clear();
          catalogUntil=0;nextRead=-Infinity;
          mode=data.mode;
        }
        return data;
      }catch(error){
        if(switching||mode!==started||attempt+1>=plan.length)throw error;
      }finally{if(timer!==undefined)clearTimeout(timer)}
    }
  }
  async function post(route, body, controller) {
    // While a guest becomes an account, older discovery requests can return
    // after the cookie has changed. They must not reload over the queue import.
    const started=mode;
    const transition=started==='guest'&&['ticket','account','pair'].includes(route);
    if(transition)switching=true;
    try{
      return await request(route,body,started,controller);
    }finally{if(transition)switching=false}
  }
  const send=(id,cb,answer)=>answer.then(data=>window[cb]?.(id,JSON.stringify(data)),()=>window[cb]?.(id,JSON.stringify({error:'Music server unavailable'})));
  const musicLibrary=document.currentScript.dataset.library;
  window.AirwaveNative={
    localMusicScope:linked?musicLibrary:'guest',
    docker:true,linked,account,get changingSession(){return switching||changed;},
    preloadPlan:{parallel:Number(document.currentScript.dataset.parallel),songs:Number(document.currentScript.dataset.songs)},get hubMode(){return mode},localRanges:true,version:()=> '0.20.168',
    // Metadata only. The foreground stream handler owns delivery and range checks.
    warmStream(url){
      if(switching||changed||!/^https:\/\/(?:www\.|music\.)?youtube\.com\/watch\?v=[\w-]{11}$/.test(url))return;
      void post('prepare-stream',{url}).catch(()=>{});
    },
    request(id,json){send(id,'__awHttp',catalog(id,json))},
    cancelRequest,
    downloads(id,json){
      const p=JSON.parse(json);
      if(p.op==='export-json'){
        const link=document.createElement('a');
        link.href=URL.createObjectURL(new Blob([p.text],{type:'application/json'}));
        link.download=p.name||'jplay.json';link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),10000);
        send(id,'__awDl',Promise.resolve({saved:true}));
        return;
      }
      send(id,'__awDl',p.op==='hub' ? post(p.action,p.payload||{}) : post('downloads',p));
    }
  };
  document.documentElement.classList.add('is-docker');
})();
