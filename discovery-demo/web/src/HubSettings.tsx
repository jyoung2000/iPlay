import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, type Track } from './api';
import { hubRequest } from './engine/downloads';
import { queueAudio } from './engine/queue-audio';
import { ownVideoId } from './engine/explicit-pref';
import { sourceUrlFor } from './engine/local-audio';
import { folderSaves } from './engine/folder-saves';
import { mobileWeb, directAudio } from './engine/mobile-browser';
import { AdminUnlock } from './DockerAdmin';
import './hub.css';

type Work = {personal?:boolean;enabled:boolean};
type Status = { plan?:{parallel:number;songs:number}; email?:string; viewer?:boolean; phones?:number; connected:boolean; account?:string; library?:string; web?:boolean; url?:string; preload?:boolean; folders?:boolean; work?:Work };
type Session = {id:string; kind:'android'|'web'|'guest'; label:string; seen:number};
type Choice = 'server'|'local'|undefined;
const signal = 'jplay-hub-change';
const supported = () => !!(window.AirwaveNative?.docker || window.AirwaveNative?.desktopHub || window.AirwaveNative?.hubAvailable?.());
let info:Status = {connected:false};
let message='', conflicts:string[]=[];
let syncNow: ((choice?:Choice)=>Promise<void>) | undefined;
const notify=()=>{
  folderSaves.setDestination(info.folders && info.library ? info.library : '');
  window.dispatchEvent(new Event(signal));
};

export function useHubSync(refresh:()=>Promise<void>, tracks:Track[], busy:()=>boolean) {
  const latest=useRef({refresh,tracks,busy});
  latest.current={refresh,tracks,busy};
  useEffect(()=>{
    if(!supported())return;
    let live=true, running=false, previous='', lastWarm=0;
    const sync=async (choice?:Choice)=>{
      if(!live||running)return;
      running=true;
      try{
        info=await hubRequest<Status>('info');
        if(!info.connected){message='';conflicts=[];return}
        if(!info.web&&!info.work)info.work=await hubRequest<Work>('work').catch(()=>undefined);
        const current=latest.current;
        if(!info.account && info.work?.enabled!==false && (info.preload||info.web) && !window.AirwaveNative?.musicPaused?.()){
          const urls=current.tracks.slice(0,info.plan?.songs??100).map(t=>queueAudio.sourceHint(t)??sourceUrlFor(ownVideoId(t))).filter(Boolean);
          const key=JSON.stringify(urls);
          if(urls.length && (key!==previous || Date.now()-lastWarm>180000)){
            previous=key;lastWarm=Date.now();
            void hubRequest('preload',{urls}).catch(()=>{previous=''});
          }
        }
        if(!info.account&&!choice&&current.busy()){message='Sync will resume after discovery finishes.';return}
        const status=await api.hubSync(choice);
        if(!live)return;
        conflicts=status.conflicts;
        if(status.changed)await latest.current.refresh();
        message=conflicts.length?'Changes on both devices need your choice.':'Last synced '+new Date().toLocaleTimeString();
      }catch{message='Sync unavailable. Local changes stay on this device. Retrying automatically.'}
      finally{running=false;if(live)notify()}
    };
    syncNow=sync;void sync();
    let later: number | undefined;
    const settingsSaved=()=>{
      if(!info.connected)return;
      window.clearTimeout(later);
      later=window.setTimeout(()=>void sync(),400);
    };
    window.addEventListener('jplay-settings-saved',settingsSaved);
    const timer=window.setInterval(()=>void sync(),12000);
    const wake=()=>{if(!document.hidden)void sync()};
    document.addEventListener('visibilitychange',wake);
    return ()=>{live=false;window.clearTimeout(later);window.removeEventListener('jplay-settings-saved',settingsSaved);window.clearInterval(timer);document.removeEventListener('visibilitychange',wake);syncNow=undefined};
  },[]);
}
function subscribeAccount(listener:()=>void) {
  window.addEventListener(signal,listener);
  return ()=>window.removeEventListener(signal,listener);
}
// Keep the Docker scheduler in step with Admin without a second polling loop.
export function useDockerPreload(){
  const current=useSyncExternalStore(subscribeAccount,()=>info.plan?.parallel);
  const count=useSyncExternalStore(subscribeAccount,()=>info.plan?.songs);
  const shell=window.AirwaveNative;
  if(!shell?.docker)return;
  return {parallel:current??shell.preloadPlan?.parallel??10,songs:count??shell.preloadPlan?.songs??500};
}
export function AccountMenu({openSettings}:{openSettings:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  const name=useSyncExternalStore(subscribeAccount,()=>info.account);
  if(!window.AirwaveNative?.docker)return null;
  const displayName=window.AirwaveNative.linked ? name || 'Linked library' : 'Guest';
  return <>
    <button type="button" className="account-icon" aria-label={window.AirwaveNative.linked?'My account':'Sign in'} title={displayName}
      onClick={()=>{setOpen(true);dialog.current?.showModal()}}>
      <span className="account-avatar" aria-hidden="true">
        <svg width="32" height="32" viewBox="0 0 32 32" fill="currentColor">
          <circle cx="16" cy="11.5" r="5.6"/>
          <path d="M4 29c.6-6.2 5.4-10 12-10s11.4 3.8 12 10a17 17 0 0 1-24 0Z"/>
        </svg>
      </span>
      <span className="account-name">{displayName}</span>
    </button>
    <dialog ref={dialog} className="account-dialog" aria-label="jPlay sign in" onClose={()=>setOpen(false)}>
      <button type="button" className="account-close" aria-label="Close" onClick={()=>dialog.current?.close()}>×</button>
      {open&&(window.AirwaveNative.linked?<div className="hub-panel"><h3>{info.account||'Linked library'}</h3>
        <button onClick={()=>{dialog.current?.close();openSettings()}}>Account settings</button></div>:<AccountForm/>)}
    </dialog>
  </>;
}

function AccountForm(){
  const [register,create]=useState(false);
  const [code,setCode]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  if(!window.isSecureContext)return <p>Open jPlay over HTTPS to create an account or sign in.</p>;
  return <form className="hub-panel" aria-label="jPlay account" onSubmit={async e=>{
    e.preventDefault();
    const fields=new FormData(e.currentTarget);
    setBusy(true);setError('');
    try{
      const name=String(fields.get('name')??'').trim(), sync=String(fields.get('code')??'').trim();
      if(!register&&!name&&!sync){setError('Enter a name, email or sync code.');setBusy(false);return;}
      await hubRequest('account',!register&&sync?{action:'login',code:sync,password:fields.get('password')}
        :{action:register?'register':'login',name,email:register?fields.get('email'):name.includes('@')?name:undefined,password:fields.get('password')});
      // Only a new, empty profile imports this browser's guest library.
      if(register)await api.hubSync();
      window.location.reload();
    }catch(e){setError((e as Error).message);setBusy(false)}
  }}>
    <h3>jPlay account</h3>
    <p>{register?'Your current guest playlists, taste and listening mood will be copied to your new account.':'Sign in to restore your playlists, taste and listening mood. You can also keep listening as a guest.'}</p>
    <label>{register?'Name':'Name or email'}<input name="name" required={register||!code.trim()} autoComplete="username" maxLength={register?80:254}/></label>
    {!register&&<label>Sync code (for a phone-created library)<input name="code" value={code} onChange={e=>setCode(e.target.value)} autoComplete="off" maxLength={80}/></label>}
    {register&&<label>Email (optional)<input name="email" type="email" autoComplete="email" maxLength={254}/></label>}
    <label>Password<input name="password" type="password" minLength={10} maxLength={256} required autoComplete={register?'new-password':'current-password'}/></label>
    {register&&<p>Use at least 10 characters.</p>}
    {error&&<p role="alert">{error}</p>}
    <button type="submit" className="btn btn--primary" disabled={busy}>{register?'Create account':'Sign in'}</button>
    <button type="button" disabled={busy} onClick={()=>{create(!register);setError('')}}>{register?'Back to sign in':'Create account'}</button>
  </form>;
}
export function HubSettings(){
  const [,draw]=useState(0);
  const [email,setEmail]=useState('');
  const [displayName,setDisplayName]=useState('');
  const [password,setPassword]=useState('');
  const [url,setUrl]=useState('https://jplay.jymedia.cc');
  const [code,setCode]=useState('');
  const [key,setKey]=useState('');
  const [sessions,setSessions]=useState<Session[]>([]);
  const [error,setError]=useState('');
  const [working,setWorking]=useState(false);
  const [total,setTotal]=useState(0);
  useEffect(()=>folderSaves.subscribe(()=>draw(v=>v+1)),[]);
  const progress=folderSaves.state('list','All saved',total);
  const desktop=!!window.AirwaveNative?.desktopHub;
  const web=!!window.AirwaveNative?.docker||desktop;
  useEffect(()=>{
    const update=()=>draw(t=>t+1);
    window.addEventListener(signal,update);
    return ()=>window.removeEventListener(signal,update);
  },[]);
  useEffect(()=>{if(!key)return;const timer=setTimeout(()=>setKey(''),info.account?300000:60000);return ()=>clearTimeout(timer)},[key]);
  useEffect(()=>{setDisplayName(info.account || '')},[info.account]);
  if(!supported())return null;
  async function run(action:string,payload:Record<string,unknown>={}){
    setWorking(true);setError('');
    try{
      if(action==='pair'&&!window.isSecureContext){setError('Open this server over HTTPS before entering a sync code.');return}
      if(action==='unlink'&&info.account){
        try{
          const result=await api.hubSync();
          if(result.conflicts.length)throw Error('Conflicts');
        }catch{if(!confirm('The latest changes could not be saved. Sign out anyway?'))return}
      }
      const out=await hubRequest<{sessions?:Session[];code?:string}>(action,payload);
      if(!desktop&&web&&(action==='pair'||action==='unlink')){window.location.reload();return}
      if(out.code)setKey(out.code);
      if(out.sessions)setSessions(out.sessions);
      if(action==='revoke'||action==='rotate')setSessions((await hubRequest<{sessions:Session[]}>('sessions')).sessions);
      if(action==='rotate')setKey('');
      if(action==='email'||action==='disconnect'){setEmail('');setKey('');info=await hubRequest('info');notify()}
      if(action==='name'){info=await hubRequest('info');notify();setDisplayName(info.account||'')}
      if(action==='password'){setPassword('');message='Password saved. Sign in with the sync code and this password.';notify()}
      if(action==='unlink'||action==='forget'){setKey('');setSessions([]);info={connected:false};message='';conflicts=[]}
      setCode('');
      if(['connect','config','unlink','pair'].includes(action)){info=await hubRequest('info');notify();await syncNow?.()}
    }catch(e){setError(action==='pair'?'Check the sync code and try again.':(e as Error).message)}
    finally{setWorking(false)}
  }
  // ANDROID-SYNC-CODE-GENERATE-001: Android can start a private library and show the persistent
  // sync code for Docker/Windows Settings -> Link to Android in one press.
  async function generateSyncCode(){
    await run('connect',{url:url.trim(),code:'new-private-library'});
    if(info.connected) await run('show');
  }
  const accountView=!!(window.AirwaveNative?.docker&&info.account);
  const initials=(info.account||'?').split(/\s+/).filter(Boolean).slice(0,2).map(w=>w[0]?.toUpperCase()).join('')||'?';
  return <>
    <AdminUnlock/>
    <section id="music-server" className={`hub-panel${accountView?' account-settings':''}`}>
    {accountView?<div className="acct-redesign">
      <header className="acct-head">
        <div className="acct-avatar" aria-hidden="true">{initials}</div>
        <div className="acct-id"><h3>{info.account}</h3><p>{info.email||(info.viewer?'Linked Android library':'No email yet')}</p></div>
        <button type="button" className="acct-signout" disabled={working} onClick={()=>{if(confirm('Sign out of this jPlay account on this browser? Your library stays on the server.'))void run('unlink')}}>Sign out</button>
      </header>
      {conflicts.length>0&&<div role="alert" className="acct-alert"><p>Conflicting changes to {conflicts.map(k=>k.split(':')[0]).join(', ')}. Choose which copy to keep.</p>
        <button onClick={()=>void syncNow?.('server')}>Keep server copy</button>
        <button onClick={()=>void syncNow?.('local')}>Keep this device’s copy</button></div>}
      <p className="acct-status" role="status">{message||'Signed in'}</p>
      <div className="acct-grid">
        {!info.viewer&&<section className="acct-card" aria-labelledby="acct-profile-h">
          <h4 id="acct-profile-h">Profile</h4>
          <p className="acct-hint">This name appears in jPlay on every signed-in device.</p>
          <form onSubmit={e=>{e.preventDefault();void run('name',{name:displayName.trim()})}}>
            <label>Display name<input value={displayName} maxLength={80} required autoComplete="nickname" onChange={e=>setDisplayName(e.target.value)}/></label>
            <button className="btn--primary" disabled={!displayName.trim()||working}>Save display name</button>
          </form>
          <form onSubmit={e=>{e.preventDefault();void run('email',{email})}}>
            <label>{info.email?'Email':'Add email (optional)'}<input type="email" value={email} autoComplete="email" maxLength={254} required onChange={e=>setEmail(e.target.value)}/></label>
            <button disabled={!email||working}>{info.email?'Update email':'Save email'}</button>
          </form>
        </section>}
        <section className="acct-card" aria-labelledby="acct-password-h">
          <h4 id="acct-password-h">Sync code password</h4>
          <p className="acct-hint">Set a password so you can sign in on any browser with your sync code and this password.</p>
          <form onSubmit={e=>{e.preventDefault();void run('password',{password:password.trim()})}}>
            <label>Password for sync code<input type="password" value={password} minLength={10} maxLength={256} required autoComplete="new-password" onChange={e=>setPassword(e.target.value)}/></label>
            <button className="btn--primary" disabled={password.trim().length<10||working}>Set password</button>
          </form>
        </section>
        {!info.viewer&&<section className="acct-card" aria-labelledby="acct-link-h">
          <h4 id="acct-link-h">Link to Android</h4>
          <p className="acct-hint">{info.phones||0} connected. On Android, open Settings → Accept sync code and enter this one-time code within five minutes.</p>
          <button disabled={working} onClick={()=>void run('ticket')}>Generate Android code</button>
          {key&&<input aria-label="One-time Android code" readOnly value={key} onFocus={e=>e.target.select()}/>}
          {!!info.phones&&<button disabled={working} onClick={()=>{if(confirm('Disconnect all Android links for this account?'))void run('disconnect')}}>Disconnect Android links</button>}
        </section>}
        <section className="acct-card" aria-labelledby="acct-data-h">
          <h4 id="acct-data-h">Sync &amp; data</h4>
          <div className="acct-actions">
            <button disabled={working} onClick={()=>void syncNow?.()}>Sync now</button>
            {!info.viewer&&<button type="button" disabled={working} onClick={async()=>{
              try{
                const result=await api.hubSync();
                if(result.conflicts.length)throw Error('Resolve sync conflicts before exporting.');
                const data=await hubRequest('export');
                const link=document.createElement('a');
                link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
                link.download='jplay-account.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
              }catch(e){setError((e as Error).message)}
            }}>Export account data</button>}
          </div>
          {error&&<p role="status" className="acct-error">{error}</p>}
        </section>
      </div>
      {!web&&error&&null}
    </div>:<>
    <h3>{info.account?'jPlay account':web?(info.connected?'Synced with Android':'Link to Android'):(info.connected?'Synced with Docker':'Accept sync code')}</h3>
    {!info.connected ? <form onSubmit={e=>{e.preventDefault();void run(web?'pair':'connect',{url:url.trim(),code:code.trim()})}}>
      <p>{desktop?'Enter the Android code to sync this PC’s playlists, queue, mood and listening data with jplay.jymedia.cc. Disconnecting keeps a local copy.':web?'You are listening as a guest. Your library stays in this browser. Enter the code shown in jPlay on Android to use its shared library.':'Enter the sync code from jPlay on Docker or your account to sync this phone’s playlists, queue, mood and listening data. You can also create a private library.'}</p>
      {!web&&<><label>Server address<input required type="url" value={url} onChange={e=>setUrl(e.target.value)}/></label>
      <button type="button" disabled={working} onClick={()=>void generateSyncCode()}>Generate sync code</button>
      <p className="note">Creates a private library if needed and shows the sync code to enter in jPlay on Docker or Windows under Settings → Link to Android.</p></>}
      {web&&!window.isSecureContext&&<p>Use the HTTPS tunnel to link your Android library. Guest listening is available here.</p>}
      <label>{web?'Android sync code':'Sync code'}<input required disabled={web&&!window.isSecureContext} autoComplete="off" type="password" maxLength={80} value={code} onChange={e=>setCode(e.target.value)}/></label>
      <button className="btn btn--primary" disabled={working||!code.trim()}>{web?'Link to Android':'Accept sync code'}</button>
      {window.AirwaveNative?.docker&&!info.account&&<div className="hub-generate">
        <h4>Generate a code for Android</h4>
        <p>Generate a five-minute code, then open Settings → Accept sync code on Android and enter this server's address and the code. After Android connects, use Show sync code there and enter that code above to bring this browser into the shared library.</p>
        <button type="button" disabled={working} onClick={()=>void run('ticket')}>Generate Android code</button>
        {key&&<input aria-label="One-time Android code" readOnly value={key} onFocus={e=>e.target.select()}/>}
      </div>}
    </form> : <>
      <p>{info.account ? 'Signed in as '+info.account : info.url || 'Linked to Android'} · {message}</p>
      {conflicts.length>0&&<div role="alert"><p>Conflicting changes to {conflicts.map(k=>k.split(':')[0]).join(', ')}. Choose which copy to keep for these changes.</p>
        <button onClick={()=>void syncNow?.('server')}>Keep server copy</button>
        <button onClick={()=>void syncNow?.('local')}>Keep this device’s copy</button></div>}
      <button onClick={()=>void syncNow?.()}>Sync now</button>
      {window.AirwaveNative?.docker&&info.account&&<form onSubmit={e=>{e.preventDefault();void run('password',{password:password.trim()})}}>
        <label>Password for sync code<input type="password" value={password} minLength={10} maxLength={256} required autoComplete="new-password" onChange={e=>setPassword(e.target.value)}/></label>
        <button disabled={password.trim().length<10||working}>Set password</button>
        <p className="note">Use this password with the sync code to sign in on another device.</p>
      </form>}
      {window.AirwaveNative?.docker&&info.account&&!info.viewer&&<>
        <form onSubmit={e=>{e.preventDefault();void run('name',{name:displayName.trim()})}}>
          <label>Display name<input value={displayName} maxLength={80} required autoComplete="nickname" onChange={e=>setDisplayName(e.target.value)}/></label>
          <button disabled={!displayName.trim()||working}>Save display name</button>
        </form>
        <form onSubmit={e=>{e.preventDefault();void run('email',{email})}}>
          <label>{info.email?'Email · '+info.email:'Add email (optional)'}<input type="email" value={email} autoComplete="email" maxLength={254} required onChange={e=>setEmail(e.target.value)}/></label>
          <button disabled={!email||working}>{info.email?'Update email':'Save email'}</button>
        </form>
        <button type="button" disabled={working} onClick={async()=>{
          try{
            const result=await api.hubSync();
            if(result.conflicts.length)throw Error('Resolve sync conflicts before exporting.');
            const data=await hubRequest('export');
            const link=document.createElement('a');
            link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
            link.download='jplay-account.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
          }catch(e){setError((e as Error).message)}
        }}>Export account data</button>
        <h4>Link to Android</h4>
        <p>{info.phones||0} connected. On Android, open Settings → Accept sync code and enter this one-time code within five minutes.</p>
        <button disabled={working} onClick={()=>void run('ticket')}>Generate Android code</button>
        {key&&<input aria-label="One-time Android code" readOnly value={key} onFocus={e=>e.target.select()}/>}
        {!!info.phones&&<button disabled={working} onClick={()=>{if(confirm('Disconnect all Android links for this account?'))void run('disconnect')}}>Disconnect Android links</button>}
      </>}
      {!web&&<>
        {!info.work?.personal&&<>
        <label><input type="checkbox" checked={!!info.preload} disabled={working} onChange={e=>void run('config',{preload:e.target.checked})}/> Preload upcoming music on Docker and use its cache first</label>
        <label><input type="checkbox" checked={!!info.folders} disabled={working} onChange={e=>void run('config',{folders:e.target.checked})}/> Save playlist and album folders on Docker</label>
        {info.folders&&<><p>Use Save folder on a playlist or copy your saved songs now. This sends audio to your server and can use mobile data.</p>
        <button disabled={working||progress.phase==='running'} onClick={async()=>{try{
          const saved=await api.saved();
          folderSaves.start('list','All saved',saved.items.map(s=>s.track));
          setTotal(saved.items.length);
          setError(saved.items.length ? '' : 'There are no saved songs to copy.');
        }catch{setError('Could not load saved music.')}}}>Copy saved music to Docker</button>
        {total>0&&<p role="status">{progress.error || (progress.held+' of '+total+' saved on Docker'+(progress.phase==='running'?' · Copying…':''))}</p>}</>}
        </>}
        <h4>Manage linked devices</h4>
        <button disabled={working} onClick={()=>key?setKey(''):void run('show')}>{key?'Hide sync code':'Show sync code'}</button>
        <button disabled={working} onClick={()=>void run('sessions')}>View sessions</button>
        {key&&<><p>Anyone with this code can read and edit your library. It stays valid until rotated.</p><input aria-label="Persistent sync code" value={key} readOnly onFocus={e=>e.target.select()}/></>}
        {sessions.map(s=><div className="hub-session" key={s.id}><div><strong>{s.kind==='android'?'Android':s.kind==='guest'?'Guest':'Synced browser'}</strong><small>{s.label} · {new Date(s.seen).toLocaleString()}</small></div>
          {s.kind!=='android'&&s.kind!=='guest'&&<button disabled={working} onClick={()=>void run('revoke',{id:s.id})}>Disconnect</button>}</div>)}
        <button disabled={working} onClick={()=>{if(confirm('Replace the sync code and disconnect all synced browsers?'))void run('rotate')}}>Rotate code</button>
      </>}
      <button disabled={working} onClick={()=>{if(web||confirm('Disconnect this phone and all linked browsers? Server files stay saved.'))void run('unlink')}}>{info.account?'Sign out':web&&!desktop?'Return to guest mode':'Disconnect server'}</button>
      {!web&&error&&<button disabled={working} onClick={()=>{if(confirm('Forget on this phone only? Linked browsers retain access. Run docker exec jplay node pair.cjs revoke-all on the server to disconnect them.'))void run('forget')}}>Forget offline server</button>}
    </>}
    {mobileWeb()&&<>
      <h4>Screen-off playback</h4>
      <label><input type="checkbox" checked={directAudio()} onChange={e=>{
        if(!confirm('Reload jPlay to change the audio output? Playback will stop.'))return;
        localStorage.setItem('jplay.web-audio',e.target.checked?'direct':'effects');
        window.location.reload();
      }}/> Use browser audio</label>
      <p>Direct playback supports the lock screen. Turn it off for the equalizer, boost and crossfade. Docker can continue discovery while the screen is off.</p>
    </>}
    {error&&<p role="status">{error}</p>}
    </>}
    {accountView&&error&&<p role="status" className="acct-error">{error}</p>}
  </section></>
}
