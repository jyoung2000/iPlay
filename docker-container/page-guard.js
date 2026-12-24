'use strict';
// Run before the bridge and module graph. Safari can restore a live document
// from its page cache without issuing a request for index.html.
(()=>{
  const build=document.currentScript.dataset.build;
  const address=new URL(location.href);
  const retry='jp_recover';
  const retried=/^\d{12,16}$/.test(address.searchParams.get(retry)||'');
  const ready=()=>!!document.querySelector('#root > .app #main');
  let pending=false,broken=false,updating=false,checking=false,notice;
  let lastCheck=0;
  function fresh(){
    const url=new URL(location.href);
    url.searchParams.set(retry,String(Date.now()));
    return url.href;
  }
  function offer(message){
    if(!document.body)return;
    if(!notice){
      notice=document.createElement('div');
      notice.setAttribute('role','alert');
      notice.style.cssText='position:fixed;top:max(12px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);z-index:2147483646;background:#202329;color:white;font:15px system-ui;padding:12px 18px;box-shadow:0 2px 14px #0003;border-radius:16px;width:max-content;max-width:85vw';
      document.body.append(notice);
    }
    const link=document.createElement('a');
    link.href=fresh();link.textContent='Reload jPlay';link.style.color='#a8d4ff';
    notice.replaceChildren(message+' ',link);
  }
  function recover(){
    if(updating||document.hidden||!document.body)return;
    const busy=Array.from(document.querySelectorAll('audio,video')).some(a=>!a.paused&&!a.ended)
      ||navigator.mediaSession?.playbackState==='playing'
      ||document.activeElement?.matches('input,textarea,select,[contenteditable=true]')
      ||document.querySelector('[role=dialog],dialog[open]');
    let limited=retried&&broken;
    try{limited=limited||Date.now()-Number(sessionStorage.getItem('jplay.page-retry'))<60000;}catch{}
    if(busy||limited){
      offer(broken?'Part of jPlay failed to load.':'An update is ready.');
      return;
    }
    updating=true;
    try{sessionStorage.setItem('jplay.page-retry',String(Date.now()));}catch{}
    location.replace(fresh());
  }
  async function check(force=false){
    if(checking||updating||document.hidden||!document.body)return;
    if(!force&&!broken&&!pending&&Date.now()-lastCheck<15000)return;
    checking=true;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),6000);
    try{
      const r=await fetch('/page-revision?t='+Date.now(),{cache:'no-store',signal:controller.signal});
      if(!r.ok)throw Error();
      const data=await r.json();
      if(!/^[a-f0-9]{16}$/.test(data.build))throw Error();
      lastCheck=Date.now();
      pending=data.build!==build;
      if(pending||broken)recover();
    }catch{
      // A failed tunnel or offline tablet must never replace a working page.
      if(broken)offer('Couldn’t reach jPlay.');
    }finally{
      clearTimeout(timer);
      checking=false;
    }
  }
  function failed(){
    broken=true;
    void check(true);
  }
  window.addEventListener('error',event=>{
    const element=event.target;
    if(element?.tagName!=='SCRIPT'&&!(element?.tagName==='LINK'&&element.rel==='stylesheet'))return;
    const url=new URL(element.src||element.href,location.href);
    if(url.origin===location.origin&&/^\/(hub\.js$|(?:fresh-\d+\/)?assets\/)/.test(url.pathname))failed();
  },true);
  window.addEventListener('vite:preloadError',failed);
  window.addEventListener('online',()=>check(true));
  window.addEventListener('pageshow',event=>check(event.persisted));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void check(true);});
  const deadline=setTimeout(()=>{if(!ready())failed();},45000);
  document.addEventListener('DOMContentLoaded',()=>{
    if(broken)void check(true);
    // A failed module graph may never dispatch an element error. The
    // application can legitimately wait for account sync before mounting.
    const mounted=()=>{
      if(!ready())return false;
      clearTimeout(deadline);
      if(retried&&!broken){
        address.searchParams.delete(retry);
        try{history.replaceState(history.state,'',address.href);}catch{}
      }
      return true;
    };
    if(!mounted()){
      const observer=new MutationObserver(()=>{if(mounted())observer.disconnect();});
      observer.observe(document.getElementById('root')||document.body,{childList:true,subtree:true});
    }
  },{once:true});
})();
