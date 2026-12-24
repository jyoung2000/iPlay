'use strict';
// Run before the bridge and module graph. Safari can restore a live document
// from its page cache without issuing a request for index.html.
(()=>{
  const {build,session}=document.currentScript.dataset;
  const address=new URL(location.href);
  const retry='jp_recover';
  const retried=/^\d{12,16}$/.test(address.searchParams.get(retry)||'');
  const ready=()=>!!document.querySelector('#root > .app #main');
  let pending=false,broken=false,updating=false,checking=false,notice;
  let lastCheck=0,recheck=false;
  let channel;
  function subscribe(){
    try{
      channel=new BroadcastChannel('jplay-session');
      channel.onmessage=()=>check(true);
    }catch{ /* pageshow and visibilitychange also verify the session */ }
  }
  subscribe();
  // Never leave a previous user's account or player visible on a restored page.
  // Normal build updates still defer to playback and unfinished forms.
  function expired(restored=false){
    if(updating||(!restored&&window.AirwaveNative?.changingSession))return;
    updating=true;
    document.querySelectorAll('audio,video').forEach(a=>a.pause());
    if(document.body)document.body.replaceChildren();
    document.documentElement.style.visibility='';
    if(retried&&new URL(location.href).searchParams.has(retry)){
      offer('Your session changed. Check that cookies are enabled.');
      return;
    }
    location.replace(fresh());
  }
  window.jplayPageExpired=expired;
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
    try{
      const last=JSON.parse(sessionStorage.getItem('jplay.page-retry')||'null');
      limited=limited||(last?.session===session&&last?.build===build&&Date.now()-last.at<60000);
    }catch{}
    if(busy||limited){
      offer(broken?'Part of jPlay failed to load.':'An update is ready.');
      return;
    }
    updating=true;
    try{sessionStorage.setItem('jplay.page-retry',JSON.stringify({session,build,at:Date.now()}));}catch{}
    location.replace(fresh());
  }
  async function check(force=false){
    if(updating||document.hidden||!document.body||window.AirwaveNative?.changingSession)return;
    if(checking){recheck=recheck||force;return;}
    if(!force&&!broken&&!pending&&Date.now()-lastCheck<15000)return;
    checking=true;
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),6000);
    try{
      const r=await fetch('/page-revision?t='+Date.now(),{cache:'no-store',signal:controller.signal});
      if(!r.ok)throw Error();
      const data=await r.json();
      if(!/^[a-f0-9]{16}$/.test(data.build))throw Error();
      if(window.AirwaveNative?.changingSession)return;
      if(session&&data.session!==session){expired();return;}
      document.documentElement.style.visibility='';
      if(!broken&&notice){notice.remove();notice=undefined;}
      lastCheck=Date.now();
      pending=data.build!==build;
      if(pending||broken)recover();
    }catch{
      // A failed tunnel or offline tablet must never replace a working page.
      if(broken||document.documentElement.style.visibility==='hidden'){
        offer('Couldn’t reach jPlay.');
        if(notice)notice.style.visibility='visible';
      }
    }finally{
      clearTimeout(timer);
      checking=false;
      if(recheck){recheck=false;void check(true);}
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
  window.addEventListener('pagehide',event=>{
    channel?.close();
    if(event.persisted&&session)document.documentElement.style.visibility='hidden';
  });
  window.addEventListener('pageshow',event=>{
    if(event.persisted){
      // A completed sign-in can be restored by Back after its import finished.
      // Never show the old guest document again in the new account.
      if(window.AirwaveNative?.changingSession){expired(true);return;}
      channel?.close();subscribe();
    }
    void check(event.persisted);
  });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void check(true);});
  const deadline=setTimeout(()=>{if(!ready())failed();},45000);
  document.addEventListener('DOMContentLoaded',()=>{
    void check(true);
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
