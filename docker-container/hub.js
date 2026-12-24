'use strict';
(() => {
  let mode=document.currentScript.dataset.mode;
  const account=mode.startsWith('account-');
  const linked=mode==='web'||account;
  if(linked){
    // Never persist another device's queue, resume point or recommendations into guest storage.
    const memory=new Map(),preferences=window.localStorage;
    const scoped=k=>k==='airwave.resume'?'jplay.resume.'+mode:k;
    const device=k=>k==='airwave.resume'||k==='jplay.web-audio'||k==='jplay.device-settings'||/^jplay\.auto-sync\.[\w-]{1,100}$/.test(k);
    Object.defineProperty(window,'localStorage',{value:{
      get length(){return memory.size},getItem:k=>device(k)?preferences.getItem(scoped(k)):memory.get(String(k))??null,
      setItem:(k,v)=>device(k)?preferences.setItem(scoped(k),v):memory.set(String(k),String(v)),removeItem:k=>device(k)?preferences.removeItem(scoped(k)):memory.delete(String(k)),
      key:i=>Array.from(memory.keys())[i]??null,clear:()=>memory.clear()
    }});
  }
  let switching=false;
  async function post(route, body) {
    // While a guest becomes an account, older discovery requests can return
    // after the cookie has changed. They must not reload over the queue import.
    const started=mode;
    const transition=started==='guest'&&['ticket','account','pair'].includes(route);
    if(transition)switching=true;
    try{
      const result=await fetch('/hub/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-jPlay':started},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
      if(!switching&&started===mode&&((result.status===401&&!['pair','account'].includes(route))||result.status===409))location.reload();
      const data=await result.json();
      if((route==='account'||(route==='ticket'&&data.upgraded))&&result.ok)mode=data.mode;
      return data;
    }finally{if(transition)switching=false}
  }
  const send=(id,cb,answer)=>answer.then(data=>window[cb]?.(id,JSON.stringify(data)),()=>window[cb]?.(id,JSON.stringify({error:'Music server unavailable'})));
  window.AirwaveNative={
    docker:true,linked,account,
    preloadPlan:{parallel:Number(document.currentScript.dataset.parallel),songs:Number(document.currentScript.dataset.songs)},get hubMode(){return mode},localRanges:true,version:()=> '0.20.137',
    request(id,json){send(id,'__awHttp',post('request',JSON.parse(json)))},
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
