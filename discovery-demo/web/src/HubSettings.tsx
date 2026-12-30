import { accountScope } from './engine/account-storage';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api, type Track } from './api';
import { hubRequest } from './engine/downloads';
import { relayDiagnostics } from './engine/hub-diagnostics';
import { queueFingerprint, readOrder } from './engine/linked-order';
import { SyncRetry } from './engine/sync-retry';
import { queueAudio } from './engine/queue-audio';
import { ownVideoId } from './engine/explicit-pref';
import { sourceUrlFor } from './engine/local-audio';
import { folderSaves } from './engine/folder-saves';
import { mobileWeb, directAudio } from './engine/mobile-browser';
import { RefreshGlyph } from './icons';
import { AccountEditor, PasswordForm, type AccountDetails, type Change } from './AccountEditor';
import { ProfileIcon } from './ProfileIcon';
import { phoneProfile, forgetPhoneProfile, receiveProfile, type PhoneProfile } from './engine/phone-profile';
import { hubSource, refreshLinkedSources, requestSources, shareable } from './engine/hub-sources';
import { readySources } from './engine/ready-source';
import { savedCopy } from './engine/saved-copy';
import { createPortal } from 'react-dom';
import './hub.css';

type Work = {personal?:boolean;enabled:boolean;savedCopy?:boolean;allowSaved?:boolean};
type Status = AccountDetails & {
  plan?:{parallel:number; songs:number}; connected:boolean; web?:boolean; url?:string; library?:string;
  viewer?:boolean; canSetPassword?:boolean; canClaim?:boolean;
  phones?:number; preload?:boolean; folders?:boolean; work?:Work;
};
type Session = {id:string; kind:'android'|'web'|'guest'; label:string; seen:number};
type Choice = 'server'|'local'|undefined;
const signal = 'jplay-hub-change';
const supported = () => !!(window.AirwaveNative?.docker || window.AirwaveNative?.desktopHub || window.AirwaveNative?.hubAvailable?.());
let info:Status = {connected:false};
let message='', conflicts:string[]=[];
let profileRevision=0;
async function saveProfile(action:Change,value:string|null) {
  const library=info.library;
  const saved=await hubRequest<{name?:string}>(action,{[action]:value});
  if (!info.connected || library!==info.library) return;
  profileRevision++;
  window.dispatchEvent(new Event('jplay-profile-saved'));
  // The server returns the accepted display name. Older hubs require a refresh.
  if (action==='name' && saved?.name?.trim()) info={...info,account:saved.name.trim()};
  else info=await hubRequest<Status>('info');
  notify();
}
async function linkedProfile(action:Change|'read',value?:string|null) {
  if (action==='password') {
    await hubRequest('password',{password:value});
    try { const current=await hubRequest<Status>('info'); if(current.connected) info=current; } catch { /* keep the saved flag */ }
    info={...info,hasPassword:true};
    profileRevision++;
    window.dispatchEvent(new Event('jplay-profile-saved'));
    notify();
    return;
  }
  if (action!=='read' && action!=='name' && action!=='avatar') throw Error('Sign in to manage your account.');
  const {library} = info;
  const result = await hubRequest<PhoneProfile>('profile',action==='read'?{action}:{action,[action]:value});
  if (!result.name || library!==info.library || !info.connected) throw Error('Reconnect to the linked library and try again.');
  if (window.AirwaveNative?.docker) info={...info,account:result.name,avatar:result.avatar};
  else if (library) {
    receiveProfile(library,result);
    info={...info};
  }
  profileRevision++;
  if (action!=='read') window.dispatchEvent(new Event('jplay-profile-saved'));
  notify();
}
let syncNow: ((choice?:Choice,manual?:boolean)=>Promise<void>) | undefined;
let flushLibrary: (()=>Promise<boolean>)|undefined;
export async function saveImportedList() {
  if (!window.AirwaveNative?.docker || !info.connected || !automatic()) return true;
  return flushLibrary ? flushLibrary() : false;
}
const syncKey=(library:string)=>'jplay.auto-sync.'+library;
const syncOverrides=new Map<string,boolean>();
function automatic(library=info.library){
  if(!library)return true;
  try{return syncOverrides.get(library)??(localStorage.getItem(syncKey(library))!=='off')}
  catch{return syncOverrides.get(library)??true}
}
function setAutomatic(enabled:boolean){
  if(!info.library)return;
  syncOverrides.set(info.library,enabled);
  try{localStorage.setItem(syncKey(info.library),enabled?'on':'off')}catch{ /* Remain usable without browser storage. */ }
  if(window.AirwaveNative?.hubAvailable?.()&&!window.AirwaveNative.docker) {
    const config={automatic:enabled,library:info.library,preload:!!info.preload};
    void hubRequest('session-control',config).catch(()=>{});
    void hubRequest('queue-work',config).catch(()=>{});
    if(!enabled)requestSources('');
  } else if(window.AirwaveNative?.docker && window.AirwaveNative.account && info.connected && info.account){
    void hubRequest('queue-work',{library:info.library,automatic:enabled,preload:enabled}).catch(()=>{});
  }
  message=enabled?'Syncing…':'Automatic sync is off.';
  notify();
  if(enabled)void syncNow?.();
}
const notify=()=>{
  savedCopy.linkChanged(info.connected ? info.library : undefined);
  folderSaves.setDestination(info.folders && info.library ? info.library : '');
  window.dispatchEvent(new Event(signal));
};

type Activity = {
  title:string; artist:string; playing:boolean;
  taste?:{algorithm:string; genres:string[]; artists:string[]; adventurous:number; popularity:number; newness:number};
};
const tabId=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
let sequence=0;
function useListeningStatus(activity?:Activity) {
  const library=useSyncExternalStore(subscribeAccount,()=>info.connected && automatic() &&
    (window.AirwaveNative?.account || window.AirwaveNative?.hubAvailable?.()) ? info.library??'' : '');
  const state=!activity?.title?'idle':activity.playing?'playing':'paused';
  const body=library && activity ? JSON.stringify({
    state,title:activity.title.slice(0,200),artist:activity.artist.slice(0,160),taste:activity.taste,
  }) : '';
  useEffect(()=>{
    if(!body)return;
    const send=()=>{
      if(info.library!==library || !automatic())return;
      void hubRequest('presence',{...JSON.parse(body),tab:tabId,seq:++sequence}).catch(()=>undefined);
    };
    const soon=window.setTimeout(send,200);
    const heartbeat=state==='idle'?undefined:window.setInterval(send,15000);
    return ()=>{window.clearTimeout(soon);window.clearInterval(heartbeat)};
  },[library,body,state]);
  const enabled=!!body;
  useEffect(()=>{
    if(!enabled)return;
    const clear=()=>{
      if(info.library===library)void hubRequest('presence',{state:'idle',tab:tabId,seq:++sequence}).catch(()=>undefined);
    };
    window.addEventListener('pagehide',clear);
    return ()=>{window.removeEventListener('pagehide',clear);clear()};
  },[library,enabled]);
}

export function useShareLibrary() {
  return useSyncExternalStore(subscribeAccount,()=>info.connected ? info.library??'' : '');
}

/** Match the current session, including a linked phone whose profile arrives after pairing. */
export function useAccountName() {
  return useSyncExternalStore(subscribeAccount, () => {
    if (!info.connected) return '';
    const linked = window.AirwaveNative?.docker ? undefined : phoneProfile(info.library)?.name;
    // The sign-in name stays fixed when the listener edits their display name.
    for (const value of [linked, info.account, info.signInName]) {
      const name=value?.trim();
      if (name && !name.includes('@')) return name;
    }
    return '';
  });
}

export function useLinkedLibrary() {
  return useSyncExternalStore(subscribeAccount,()=>info.connected && automatic() ? info.library??'' : '');
}

export function useHubSync(refresh:(queueCleared?:boolean)=>Promise<void>, tracks:Track[], busy:()=>boolean, initialSyncDone?:()=>void, activity?:Activity, queueIdentity?:string) {
  useListeningStatus(activity);
  const synced = useLinkedLibrary();
  useEffect(() => {
    if (synced && !window.AirwaveNative?.docker) return relayDiagnostics(synced);
  }, [synced]);
  const queueProbe=useMemo(()=>queueIdentity===undefined ? undefined : queueFingerprint(queueIdentity),[queueIdentity]);
  const latest=useRef({refresh,tracks,initialSyncDone,busy,queueProbe});
  latest.current={refresh,tracks,initialSyncDone,busy,queueProbe};
  const deferred=useRef('');
  // Cache priorities rotate on every Play. They are not edits to the linked
  // queue. The song handoff already requests its own immediate exchange.
  const signature=useMemo(()=>queueIdentity??tracks.map(t=>t.key).join('\n'),[queueIdentity,tracks]);
  const discovering=busy();
  const lastQueue=useRef(signature);
  const wasBusy=useRef(discovering);
  useEffect(()=>{
    const edited=lastQueue.current!==signature;
    const resumed=wasBusy.current&&!discovering;
    lastQueue.current=signature;
    wasBusy.current=discovering;
    if(!supported()||discovering||(!edited&&!resumed))return;
    if(resumed && deferred.current && info.library===deferred.current) {
      deferred.current='';
      void latest.current.refresh().catch(()=>{deferred.current=info.library??'';message='Could not refresh your library. Retrying automatically.';notify()});
    }
    const timer=setTimeout(()=>{if(info.connected&&automatic())void syncNow?.()},resumed?0:350);
    return ()=>clearTimeout(timer);
  },[signature,discovering]);
  useEffect(()=>{
    if(!supported())return;
    let live=true, running=false, previous='', lastWarm=0, pending=false, pendingChoice:Choice, pendingManual=false;
    let revisionSeen=0, recheckView=false;
    let saves:((ok:boolean)=>void)[]=[];
    flushLibrary=()=>new Promise<boolean>(resolve=>{
      saves.push(resolve);
      void sync();
    });
    const retry=new SyncRetry();
    const retrySync=(error?:unknown)=>{
      if(!live||!info.connected||!automatic())return;
      const library=info.library;
      retry.schedule(error,()=>{
        if(live&&info.connected&&info.library===library&&automatic())void sync();
      });
    };
    let workLibrary='', lastWork=0, registeredWork='';
    const refreshView=()=>{
      if(latest.current.busy())deferred.current=info.library??'';
      void latest.current.refresh().catch(()=>{recheckView=true;message='Could not refresh your library. Retrying automatically.';notify()});
    };
    const sync=async (choice?:Choice,manual=false)=>{
      if(!live)return;
      if(running){pending=true;pendingManual ||= manual;pendingChoice=choice??pendingChoice;return}
      retry.cancel();
      running=true;
      // An import during a running sync must wait for the next snapshot.
      const saving=saves.splice(0);
      let saved=false;
      try{
        const revision=profileRevision;
        const link=await hubRequest<Status>('info');
        if(!live||revision!==profileRevision)return;
        if(!link.web && !link.work && link.library && info.library===link.library)link.work=info.work;
        const switched=link.library!==info.library || link.connected!==info.connected;
        const renamed=link.account!==info.account;
        info=link;
        if(switched){retry.reset();deferred.current='';revisionSeen=0;recheckView=false;notify()}
        else if(renamed)notify();
        if(!info.connected){
          if (switched && !window.AirwaveNative?.docker) {
            requestSources('');
            forgetPhoneProfile();
            if (accountScope) window.location.reload();
          }
          message='';conflicts=[];return;
        }
        // Register this browser independently of the potentially large library
        // exchange. An old tab, a conflict or a failed sync can leave the server
        // with no record of an otherwise active viewer's preload preference.
        if(window.AirwaveNative?.docker && link.account && link.library){
          const enabled=automatic(link.library), key=link.library+':'+enabled;
          if(registeredWork!==key){
            registeredWork=key;
            void hubRequest('queue-work',{library:link.library,automatic:enabled,preload:enabled})
              .catch(()=>{if(registeredWork===key)registeredWork=''});
          }
        }
        if(!manual&&!automatic()){message='Automatic sync is off.';return}
        // A server capability check must never hold up the first queue exchange.
        if(!link.web){
          if(workLibrary!==link.library){workLibrary=link.library??'';lastWork=0;previous=''}
          if(!link.work||Date.now()-lastWork>=60000){
            lastWork=Date.now();
            void refreshWork(link.library,()=>live);
          }
        }
        // Discovery batches suppress the per-edit trigger above, never the regular sync.
        // The regular exchange checks for local edits in flight before replacing a queue.
        const probe=latest.current.queueProbe;
        const status=await (probe ? api.hubSync(choice,probe) : api.hubSync(choice));
        if(!live||info.library!==link.library)return;
        if(window.AirwaveNative?.hubAvailable?.())info={...info};
        if(status.changed)window.dispatchEvent(new Event('jplay-history-changed'));
        conflicts=status.conflicts;
        saved=!conflicts.some(k=>k.startsWith('playlist:') || k==='list_tracks');
        // A background owner can consume a server revision before this view
        // has seen it. Compare only against the local committed queue, never
        // use a visual mismatch as permission to overwrite a pending edit.
        const view=latest.current.queueProbe, committed=status.committedQueue;
        const stale=view && committed && !status.queuePending && !conflicts.includes('queue') &&
          (view.count!==committed.count || view.order!==committed.order);
        if(status.changed || status.queueChanged || stale || recheckView || (deferred.current && deferred.current===link.library && !latest.current.busy())){
          recheckView=false;
          deferred.current='';
          if(status.queueCleared){deferred.current='';previous=''}
          else if(latest.current.busy())deferred.current=link.library??'';
          try { await latest.current.refresh(status.queueCleared) }
          catch (error) {
            recheckView=true;
            // The server already acknowledged the change. Retry only the
            // local read, without resending an edit or replaying a clear.
            if(live&&automatic())retry.schedule(error,()=>{
              if(!live||info.library!==link.library||!automatic()||!recheckView)return;
              recheckView=false;
              refreshView();
            });
            if(live && info.library===link.library)message='Sync complete. Retrying the library refresh automatically.';
            return;
          }
        }
        revisionSeen=Math.max(revisionSeen,status.queueRev??status.rev,status.queueResetRev??0);
        if(status.queuePending){
          retrySync();
          message='Queue changes are still waiting to sync.';
          return;
        }
        retry.reset();
        if(!status.changed&&!conflicts.length&&!info.account && info.work?.enabled!==false && (info.preload||info.web) && !window.AirwaveNative?.musicPaused?.()){
          const urls=latest.current.tracks.slice(0,info.plan?.songs??10000).map(t=>queueAudio.sourceHint(t)??sourceUrlFor(ownVideoId(t))).filter(Boolean);
          const key=JSON.stringify(urls);
          if(urls.length && (key!==previous || Date.now()-lastWarm>180000)){
            previous=key;lastWarm=Date.now();
            void hubRequest('preload',{urls}).catch(()=>{previous=''});
          }
        }
        message=conflicts.length?'Changes on both devices need your choice.':'Last synced '+new Date().toLocaleTimeString();
      }catch(error){
        // A lost reply does not tell us whether the shared store was updated.
        recheckView=true;
        retrySync(error);
        message='Sync unavailable. Local changes stay on this device. Retrying automatically.';
      }
      finally{
        running=false;
        for(const resolve of saving)resolve(saved);
        if(live)notify();
        if(live&&pending){const next=pendingChoice,byHand=pendingManual;pending=false;pendingChoice=undefined;pendingManual=false;void sync(next,byHand)}
      }
    };
    syncNow=sync;
    // Let a paired phone restore the server queue before the first automatic
    // discovery. The local queue and manual Play are available throughout.
    let initial=true;
    const release=()=>{
      if(!initial||!live)return;
      initial=false;
      latest.current.initialSyncDone?.();
    };
    const deadline=window.setTimeout(release,2500);
    void sync().finally(()=>{window.clearTimeout(deadline);release()});
    let later: number | undefined;
    const settingsSaved=()=>{
      if(!info.connected||!automatic())return;
      window.clearTimeout(later);
      later=window.setTimeout(()=>{if(automatic())void sync()},400);
    };
    window.addEventListener('jplay-settings-saved',settingsSaved);
    let queueTimer:number|undefined;
    const queueEdited=()=>{
      if(!info.connected||!info.library||!automatic()||queueTimer!==undefined)return;
      const library=info.library;
      // Coalesce a burst of taps without delaying behind a discovery pass.
      queueTimer=window.setTimeout(()=>{
        queueTimer=undefined;
        if(live&&info.connected&&info.library===library&&automatic())void sync();
      },60);
    };
    const remoteEdit=(event:Event)=>{
      const hint=(event as CustomEvent<{library:string;revision:number;orderVersion?:number;resetRevision?:number;refresh?:boolean}>).detail;
      if(!hint?.library||info.library!==hint.library||!automatic())return;
      if(hint.refresh || Math.max(hint.revision??0,hint.resetRevision??0)>revisionSeen ||
        (hint.orderVersion??0)>readOrder(hint.library).version)queueEdited();
    };
    window.addEventListener('jplay-queue-edited',queueEdited);
    window.addEventListener('jplay-queue-revision',remoteEdit);
    const reconnect=()=>{refreshLinkedSources();queueEdited()};
    window.addEventListener('online',reconnect);
    window.addEventListener('jplay-hub-refresh',refreshView);
    // Watches are the fast path. Recover a missed hint promptly on a live
    // page without waking a suspended browser or competing with the car.
    let idleTicks=0;
    const timer=window.setInterval(()=>{
      if (++idleTicks < 4 && (!info.connected || document.hidden || conflicts.length)) return;
      idleTicks=0;
      if (!running && automatic()) void sync();
    },15_000);
    const wake=()=>{
      if(document.hidden||!automatic())return;
      // The car or another tab can commit a replacement while this WebView
      // is suspended. Its durable cursor may already be up to date on wake.
      recheckView=true;
      refreshLinkedSources();
      void sync();
    };
    const storage=(event:StorageEvent)=>{
      if(info.library && automatic() && event.key==='jplay.library-reset.'+info.library && event.newValue){
        const rev=Number(event.newValue);
        if(Number.isSafeInteger(rev)&&rev>revisionSeen){
          revisionSeen=rev;
          deferred.current='';previous='';
          void latest.current.refresh(true).catch(()=>{recheckView=true;message='Could not refresh your library. Retrying automatically.';notify()});
        }
      }
      if(info.library && automatic() && event.key==='jplay.library-revision.'+info.library)refreshView();
      if(!info.library||event.key!==syncKey(info.library))return;
      syncOverrides.delete(info.library);notify();if(automatic())void sync();
    };
    const restored=(e:PageTransitionEvent)=>{if(e.persisted)wake()};
    window.addEventListener('pageshow',restored);
    window.addEventListener('storage',storage);
    document.addEventListener('visibilitychange',wake);
    return ()=>{
      live=false;
      window.clearTimeout(deadline);
      window.clearTimeout(later);
      window.clearTimeout(queueTimer);
      retry.reset();
      window.removeEventListener('jplay-queue-edited',queueEdited);
      window.removeEventListener('jplay-queue-revision',remoteEdit);
      window.removeEventListener('pageshow',restored);
      window.removeEventListener('online',reconnect);
      window.removeEventListener('jplay-hub-refresh',refreshView);
      window.removeEventListener('jplay-settings-saved',settingsSaved);
      window.removeEventListener('storage',storage);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',wake);
      flushLibrary=undefined;
      for(const resolve of saves)resolve(false);
      syncNow=undefined;
    };
  },[]);
  return useLinkedLibrary();
}
function subscribeAccount(listener:()=>void) {
  window.addEventListener(signal,listener);
  return ()=>window.removeEventListener(signal,listener);
}
export function useAndroidLinked(){
  return useSyncExternalStore(subscribeAccount,()=>!!(info.phones || info.viewer ||
    (window.AirwaveNative?.linked && !info.account)));
}
// Keep the Docker scheduler in step with Admin without a second polling loop.
export function useDockerPreload(){
  const current=useSyncExternalStore(subscribeAccount,()=>info.plan?.parallel);
  const count=useSyncExternalStore(subscribeAccount,()=>info.plan?.songs);
  const shell=window.AirwaveNative;
  if(!shell?.docker)return;
  return {parallel:current??shell.preloadPlan?.parallel??10,songs:count??shell.preloadPlan?.songs??10000};
}
export function AccountMenu({openSettings}:{openSettings:()=>void}) {
  const [open, setOpen] = useState(false);
  const current = useSyncExternalStore(subscribeAccount, () => info);
  const shell=window.AirwaveNative;
  if (!shell?.docker) return null;
  const linked = shell.linked;
  const displayName = linked ? current.account || 'Linked library' : 'Guest';
  function settings(devices=false) {
    setOpen(false);
    openSettings();
    requestAnimationFrame(() => {
      const target=(devices&&document.getElementById('acct-sync'))||document.getElementById('music-server');
      target?.focus();
      target?.scrollIntoView?.({block:'start'});
    });
  }
  return <>
    <button type="button" className="account-icon" aria-label={linked ? 'My account' : 'Sign in'} title={displayName} onClick={()=>setOpen(true)}>
      <span className="account-avatar" aria-hidden="true">
        {linked && current.account ? <ProfileIcon avatar={current.avatar} name={displayName} size={32}/> :
        <svg width="32" height="32" viewBox="0 0 32 32" fill="currentColor">
          <circle cx="16" cy="11.5" r="5.6"/>
          <path d="M4 29c.6-6.2 5.4-10 12-10s11.4 3.8 12 10a17 17 0 0 1-24 0Z"/>
        </svg>}
      </span>
      <span className="account-name">{displayName}</span>
    </button>
    {open && createPortal(linked ?
      <ProfileDialog profile={current} settings={()=>settings(!!linked)} close={()=>setOpen(false)}/> :
      <AccountDialog close={() => setOpen(false)}/>,document.body)}
  </>;
}

function OwnerAccess({claim}:{claim:boolean}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function authenticate(password:string,code?:string){
    setBusy(true);setError('');
    try {
      await hubRequest('profile',claim?{action:'claim',password,code}:{action:'signin',password});
      profileRevision++;
      const current=await hubRequest<Status>('info');
      if (!current.connected || current.viewer || !current.account || current.library!==info.library) throw Error();
      info=current;
      notify();
      return true;
    } catch {
      setError(claim?'Check the current Android sync code and try again.':'Check the owner password and try again.');
      return false;
    } finally {setBusy(false)}
  }
  return <div className="acct-block profile-password" aria-busy={busy}>
    {claim ? <PasswordForm viewer initial busy={busy} save={authenticate}/> :
      <details className="acct-password" onToggle={e=>{
        if(!e.currentTarget.open){e.currentTarget.querySelector('form')?.reset();setError('')}
      }}>
        <summary>Sign in as owner</summary>
        <form onSubmit={e=>{
          e.preventDefault();
          const form=e.currentTarget;
          const password=String(new FormData(form).get('password'));
          form.reset();
          void authenticate(password);
        }}>
          <p>Use this library’s password to manage email, security and linked devices.</p>
          <div className="acct-row">
            <label>Owner password<input type="password" name="password" autoComplete="current-password" minLength={10} maxLength={256} required/></label>
            <button className="btn--primary" type="submit" disabled={busy}>Sign in</button>
          </div>
        </form>
      </details>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

function ProfileDialog({profile,settings,close,preloadLabel}:{profile:Status; settings:()=>void; close:()=>void; preloadLabel?:string}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const mobile=!window.AirwaveNative?.docker;
  const phone=mobile && profile.connected ? phoneProfile(profile.library) : undefined;
  const [readError,setReadError]=useState(false);
  const editable=mobile ? !!phone : !!profile.account;
  const limited=mobile || !!profile.viewer;
  const details=phone ? {account:phone.name,avatar:phone.avatar,hasPassword:profile.hasPassword,signInName:profile.signInName,email:profile.email} : profile;
  useEffect(()=>{dialog.current?.showModal()},[]);
  useEffect(()=>{
    if (mobile && profile.connected && !phone && profile.work?.personal!==false) {
      void linkedProfile('read').catch(()=>setReadError(true));
    }
  },[mobile,profile.connected,profile.library,profile.work?.personal,!!phone]);
  function canClose(){
    const root=dialog.current;
    if(!root||root.querySelector('[aria-busy=true]'))return false;
    const changed=root.querySelector('[data-edited=true]')||
      Array.from(root.querySelectorAll<HTMLInputElement>('details[open] input[name]')).some(field=>field.value);
    return !changed||confirm('Discard your unsaved account changes?');
  }
  function dismiss(){if(canClose())dialog.current?.close()}
  return <dialog className="account-dialog profile-dialog" aria-label="Account settings" ref={dialog} onClose={close}
    onCancel={e=>{if(!canClose())e.preventDefault()}}>
    <button type="button" className="account-close" aria-label="Close" onClick={dismiss}>&times;</button>
    <div className="hub-panel acct">
      <header className="acct-block acct-head">
        <ProfileIcon name={details.account??'Guest'} avatar={details.avatar} png={phone?.png} jpeg={phone?.jpeg} size={48}/>
        <div>
          <h3>Profile</h3>
          <p>{details.account || (profile.connected?'Linked library':'Guest')}</p>
          {preloadLabel && <span className="profile-preload" aria-live="polite">{preloadLabel}</span>}
        </div>
      </header>
      {editable ? <AccountEditor profile={details} displayOnly={limited} save={limited?linkedProfile:saveProfile}/> :
        <div className="acct-block"><p>{!profile.connected ? 'Link this phone to your jPlay library to set your name and icon.' :
          readError || profile.work?.personal===false || !mobile ? 'This server has no editable profile. Check your link in My Algorithm.' : 'Loading profile…'}</p></div>}
      <footer className="acct-block profile-footer">
        <button type="button" onClick={()=>{if(canClose())settings()}}>{profile.connected?'Sync and devices':'Link to jPlay'}</button>
        <button type="button" className="btn--primary" onClick={dismiss}>Done</button>
      </footer>
    </div>
  </dialog>;
}

function AccountDialog({close}:{close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal() }, []);
  return <dialog ref={dialog} className="account-dialog" aria-label="jPlay sign in" onClose={close}>
    <button type="button" className="account-close" aria-label="Close" onClick={() => dialog.current?.close()}>×</button>
    {window.isSecureContext ? <AccountForm/> :
      <div className="hub-panel"><h3>jPlay account</h3><p>Open jPlay over HTTPS to create an account or sign in.</p></div>}
  </dialog>;
}

function AccountForm() {
  const [mode, setMode] = useState<'login'|'register'|'code'>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const register = mode === 'register';
  function change(next:typeof mode) {
    setMode(next);
    setError('');
  }
  return <form className="hub-panel acct-login" aria-label="jPlay account" onSubmit={async e => {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const name = String(fields.get('name') ?? '').trim();
    const code = String(fields.get('code') ?? '').trim();
    if (!code && !name) return setError('Enter your ' + (mode === 'code' ? 'sync code.' : register ? 'name.' : 'name or email.'));
    if (register && name.includes('@')) return setError('Choose a name without an @ sign.');
    setBusy(true);
    setError('');
    try {
      const password = fields.get('password');
      await hubRequest('account', code ? {action:'login', code, password} :
        {action:register ? 'register' : 'login', name, email:register ? fields.get('email') : name.includes('@') ? name : undefined, password});
      // Only a new, empty profile imports this browser's guest library.
      if (register) await api.hubSync();
      window.location.reload();
    } catch(e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }}>
    <h3>{register ? 'Create your account' : mode === 'code' ? 'Sign in with a sync code' : 'Sign in to jPlay'}</h3>
    <p>{register ? 'Your guest playlists, listening mood and taste will move with you.' :
      mode === 'code' ? 'Use the persistent code from your phone and the password you set for it.' :
      'Open your saved playlists, queue and listening mood on this device.'}</p>
    {mode === 'code' ?
      <label key="code">Sync code<input name="code" type="password" autoComplete="off" required maxLength={80}/></label> :
      <label>{register ? 'Name' : 'Name or email'}<input name="name" required autoComplete="username" maxLength={register ? 80 : 254}/></label>}
    {register && <label>Email (optional)<input name="email" type="email" autoComplete="email" maxLength={254}/></label>}
    <label>Password<input name="password" type="password" minLength={10} maxLength={256} required autoComplete={register ? 'new-password' : 'current-password'}/></label>
    {register && <p>Use at least 10 characters.</p>}
    {error && <p role="alert">{error}</p>}
    <button type="submit" className="btn--primary" disabled={busy}>{busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}</button>
    {mode === 'login' ? <div className="acct-row">
      <button type="button" disabled={busy} onClick={() => change('register')}>Create account</button>
      <button type="button" disabled={busy} onClick={() => change('code')}>Use sync code</button>
    </div> : <button type="button" disabled={busy} onClick={() => change('login')}>Back to sign in</button>}
  </form>;
}

function SyncCode({code, persistent, hide}:{code:string; persistent:boolean; hide:()=>void}) {
  const field = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setStatus('Code copied.');
    } catch {
      field.current?.focus();
      field.current?.select();
      setStatus('Use Copy on the selected code.');
    }
  }
  return <div className="acct-code">
    <p>{persistent ? 'Anyone with this code can edit your library. Keep it private.' :
      'On Android, open My Algorithm → Sync code. Enter this code within five minutes.'}</p>
    <div className="acct-row">
      <input ref={field} aria-label={persistent ? 'Persistent sync code' : 'One-time Android code'} readOnly value={code} onFocus={e => e.target.select()}/>
      <button type="button" onClick={() => void copy()}>Copy code</button>
      <button type="button" onClick={hide}>Hide code</button>
    </div>
    {status && <p role="status">{status}</p>}
  </div>;
}

let workCheck=0;
async function refreshWork(library:string|undefined,active=()=>true){
  const id=++workCheck;
  const work=await hubRequest<Work>('work').catch(()=>undefined);
  if(active() && id===workCheck && info.connected && info.library===library){
    info={...info,work};
    notify();
  }
}

function CopySavedMusic({library}:{library:string}){
  const state=useSyncExternalStore(savedCopy.subscribe,savedCopy.snapshot);
  const copy=state?.library===library ? state : null;
  function start(){
    void savedCopy.start(library,{
      tracks:async()=> (await api.saved()).items.map(item=>item.track),
      matches:()=>hubRequest('saved-matches',{library}),
      source:t=>[queueAudio.readyUrl(t),hubSource(t.key),readySources.get(t.key),queueAudio.sourceHint(t),
        sourceUrlFor(ownVideoId(t)),t.url].find(shareable),
      send:pairs=>hubRequest('copy-saved',{library,pairs}),
    });
  }
  return <>
    <p>jPlay reuses songs it already has. Uploading the rest can use mobile data.</p>
    <button type="button" disabled={!!copy?.running} onClick={start}>
      {copy?.running?'Copying…':copy?.error||copy?.missing?'Retry copy':'Copy saved music to jPlay'}
    </button>
    {copy && <p role={copy.error?'alert':'status'}>
      {copy.total>0 ? `${copy.saved} of ${copy.total} saved on jPlay. ` : copy.running?'Checking saved songs… ':''}
      {copy.missing>0 && `${copy.missing} unavailable on both devices. `}
      {copy.error}
    </p>}
  </>;
}

function ProfileGroup({title,id,compact,show,children}:{
  title:string; id:string; compact:boolean; show?:boolean; children:ReactNode;
}) {
  if (compact) return <details className="acct-block profile-group" open={show || undefined}>
    <summary id={id}>{title}</summary>
    <div className="profile-group__body">{children}</div>
  </details>;
  return <section className="acct-block" aria-labelledby={id}>
    <h4 id={id}>{title}</h4>
    {children}
  </section>;
}

function AudioSyncNotice({personal}:{personal?:boolean}) {
  return <p className="profile-transfer">
    With automatic sync and preloading on, jPlay prepares your queue on the server. Android streams ready songs and takes over if the server stalls.{' '}
    {personal !== false && <>Private libraries also upload songs jPlay lacks. </>}
    Only ready, supported cache files sync. Imports and saved files are excluded. This can use mobile data.
  </p>;
}

function ProfileOptionsMenu({expand}:{expand:()=>void}) {
  const [items,setItems]=useState<HTMLElement[]>([]);
  const select=useRef<HTMLSelectElement>(null);
  useEffect(()=>{
    const panel=select.current?.closest('#music-server');
    const options=panel?.querySelector('#profile-options');
    if(!options)return;
    const scan=()=>setItems([...options.querySelectorAll<HTMLElement>('h4, summary, label, button')].filter(el=>
      !el.matches('[hidden], [aria-hidden=true]') && !el.closest('#profile-options [hidden],#profile-options [aria-hidden=true]') &&
      !el.querySelector('input[type=hidden]') && !!el.textContent?.trim()));
    scan();
    const observer=new MutationObserver(scan);
    observer.observe(options,{childList:true,subtree:true});
    return ()=>observer.disconnect();
  },[]);
  return <select ref={select} className="field setting-directory" aria-label="Profile and device settings" value=""
    onChange={e=>{
      if(!e.target.value)return;
      if(e.target.value==='profile'){
        select.current?.closest('#music-server')?.querySelector<HTMLButtonElement>('[data-profile-open]')?.click();
        return;
      }
      const item=items[Number(e.target.value)];
      if(!item)return;
      expand();
      requestAnimationFrame(()=>{
        if(!item.isConnected)return;
        for(let d=item.closest('details');d;d=d.parentElement?.closest('details')??null) d.open=true;
        item.scrollIntoView?.({block:'center'});
        (item.querySelector<HTMLElement>('input,select')??item).focus({preventScroll:true});
      });
    }}>
    <option value="">Profile and device settings…</option>
    {select.current?.closest('#music-server')?.querySelector('[data-profile-open]')&&<option value="profile">Account and sign-in</option>}
    {items.map((item,i)=><option key={i} value={i} label={item.getAttribute('aria-label')||item.textContent?.trim().slice(0,90)} />)}
  </select>;
}

export function HubSettings({preloadLabel,overview=false,musicSettings}:{preloadLabel?:string;overview?:boolean;musicSettings?:()=>void}) {
  const [expanded,setExpanded]=useState(false);
  const [, draw] = useState(0);
  const [url, setUrl] = useState('https://jplay.jymedia.cc');
  const [code, setCode] = useState('');
  const [key, setKey] = useState('');
  const [replacement, setReplacement] = useState('');
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [notice, setNotice] = useState<{action:string; text:string; error?:boolean}>();
  const [working, setWorking] = useState(false);
  const [signIn, setSignIn] = useState(false);
  const [editProfile, setEditProfile] = useState(false);
  useEffect(()=>{if(key)setExpanded(true)},[key]);
  const [total, setTotal] = useState(0);
  const desktop = !!window.AirwaveNative?.desktopHub;
  const docker = !!window.AirwaveNative?.docker;
  const web = docker || desktop;
  const compact = overview || !web || mobileWeb();
  const owner = docker && !!info.account && !info.viewer;
  const needsSignIn = owner && (info.hasPassword === false || (info.signInName === null && !info.email));
  const progress = folderSaves.state('list','All saved',total);

  useEffect(() => folderSaves.subscribe(() => draw(v => v + 1)), []);
  useEffect(() => subscribeAccount(() => draw(v => v + 1)), []);
  const phoneLibrary=!web && info.connected ? info.library : undefined;
  useEffect(()=>{
    if(phoneLibrary)void refreshWork(phoneLibrary);
  },[phoneLibrary]);
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => setKey(''), web ? 300000 : 60000);
    return () => clearTimeout(timer);
  }, [key, web]);
  useEffect(() => { if (owner) setKey('') }, [owner, info.phones]);
  useEffect(() => {
    if (!replacement) return;
    const timer = setTimeout(() => setReplacement(''), 60000);
    return () => clearTimeout(timer);
  }, [replacement]);
  useEffect(() => { setReplacement('') }, [info.library, info.account]);
  useEffect(() => {
    // Guest pairing first imports the browser library, then issues a code in its new account.
    if (!owner || !sessionStorage.getItem('jplay.issue-ticket')) return;
    sessionStorage.removeItem('jplay.issue-ticket');
    void run('ticket');
  }, [owner]);
  if (!supported()) return null;

  async function run(action:string, payload:Record<string,unknown> = {}):Promise<boolean> {
    setWorking(true);
    setNotice(undefined);
    try {
      if (action === 'sync') {
        await syncNow?.(payload.choice as Choice,true);
        return true;
      }
      if (action === 'export' || (action === 'ticket' && owner)) {
        const result = await api.hubSync();
        if (result.changed) window.dispatchEvent(new Event('jplay-hub-refresh'));
        conflicts = result.conflicts;
        notify();
        if (conflicts.length) throw Error(action === 'export' ? 'Resolve sync conflicts before exporting.' : 'Choose a library copy above before linking Android.');
      }
      if (action === 'export') {
        const data = await hubRequest('export');
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
        link.download = 'jplay-account.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        return true;
      }
      if ((action === 'unlink' || action === 'signout-all') && info.account) {
        if (action === 'unlink' && needsSignIn && !confirm('Signing out could leave you without access to this library. Add an email and password first, or keep a linked phone. Sign out anyway?')) return false;
        try {
          const result = await api.hubSync();
          if (result.conflicts.length) throw Error('Conflicts');
        } catch {
          if (!confirm('The latest changes could not be saved. Sign out anyway?')) return false;
        }
      }
      if (action === 'pair' && !window.isSecureContext) throw Error('Open this server over HTTPS before entering a sync code.');
      const out = await hubRequest<{sessions?:Session[]; code?:string; upgraded?:boolean; ok?:boolean; needsSignIn?:boolean}>(action, payload);
      if (action === 'signout-all') {
        if (out.needsSignIn) throw Error('Add a sign-in name or email and a password first so you can get back in.');
        if (!out.ok) throw Error('Could not sign out. Check the server version and try again.');
        if (!web) { forgetPhoneProfile(); requestSources('') }
        window.location.reload();
        return true;
      }
      if (action === 'refresh-code') {
        if (!out.ok || !out.code) throw Error('Could not replace your code. Check the server version and try again.');
        setSessions(null);
        setKey(web ? '' : out.code);
        if (web) setReplacement(out.code);
        setNotice({action,text:'Old codes revoked. Other devices signed out.'});
        return true;
      }
      if (action === 'ticket' && out.upgraded) {
        const result = await api.hubSync();
        if (result.conflicts.length) throw Error('Resolve the library changes before linking Android.');
        sessionStorage.setItem('jplay.issue-ticket','1');
        window.location.reload();
        return true;
      }
      if (action==='native-login' || ((action==='unlink' || action==='forget') && accountScope) ||
          (docker && (action === 'pair' || action === 'unlink'))) {
        window.location.reload();
        return true;
      }
      if (out.code) { setReplacement(''); setKey(out.code) }
      if (out.sessions) setSessions(out.sessions);
      if (action === 'revoke') setSessions((await hubRequest<{sessions:Session[]}>('sessions')).sessions);
      if (action === 'disconnect') setKey('');
      if (action === 'disconnect') {
        setNotice({action, text:'Android links disconnected.'});
        info = await hubRequest('info');
        notify();
      }
      if (action === 'unlink' || action === 'forget') {
        if(!web){forgetPhoneProfile();requestSources('')}
        setKey('');
        setSessions(null);
        info = {connected:false};
        message = '';
        conflicts = [];
        notify();
      }
      setCode('');
      if (['connect','config','pair'].includes(action)) {
        info = await hubRequest('info');
        if(!web && action==='config' && payload.preload===false){
          requestSources('');
          void hubRequest('queue-work',{automatic:automatic(),preload:false,library:info.library}).catch(()=>{});
        }
        if(!web && action==='config')void refreshWork(info.library);
        notify();
        await syncNow?.(undefined,action!=='config');
      }
      return true;
    } catch (e) {
      const text = action === 'native-login' ? 'Check the server address, name or email, and password. The server must support app sign-in.' : action === 'pair' ? 'Check the sync code and try again.' : (e as Error).message;
      setNotice({action, text, error:true});
      return false;
    } finally {
      setWorking(false);
    }
  }

  function feedback(...actions:string[]) {
    if (notice && actions.includes(notice.action)) return <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>;
    return null;
  }
  const account = docker && !!info.account;
  const phone=!docker && info.connected ? phoneProfile(info.library) : undefined;
  const secure = !web || window.isSecureContext;
  const displayName = phone?.name || info.account || (info.connected ? 'Linked library' : 'Guest');
  if (musicSettings) return <>
    <button type="button" className="music-profile" aria-label={info.connected ? 'Open profile for '+displayName : 'Sign in or link'}
      onClick={() => {
        if (!info.connected && docker) setSignIn(true);
        else if (!info.connected || (desktop && !accountScope)) musicSettings();
        else setEditProfile(true);
      }}>
      <ProfileIcon name={displayName} avatar={phone?.avatar ?? info.avatar} png={phone?.png} jpeg={phone?.jpeg} size={34}/>
      <span>{displayName}</span>
    </button>
    {signIn && <AccountDialog close={() => setSignIn(false)}/>}
    {editProfile && createPortal(<ProfileDialog profile={info} close={()=>setEditProfile(false)} settings={musicSettings}/>,document.body)}
  </>;
  const secondary = owner && info.email ? info.email : info.connected ? 'Linked library' : docker ? 'This browser' : 'This phone';
  const identity = <>
    <ProfileIcon name={displayName} avatar={phone?.avatar ?? info.avatar} png={phone?.png} jpeg={phone?.jpeg} size={48}/>
    <span className="profile-person">
      {!compact && (owner ? 'Signed in as ' : info.connected ? 'Linked as ' : '')}<strong>{displayName}</strong>
      {preloadLabel && <span className="profile-preload" aria-live="polite">{preloadLabel}</span>}
      {compact && !preloadLabel && secondary !== displayName && <small>{secondary}</small>}
    </span>
    {compact && !(desktop && (!info.connected || !accountScope)) && <span className="profile-action" aria-hidden="true">
      {!info.connected ? docker ? 'Sign in' : 'Link' : info.work?.personal === false ? 'View' : 'Edit'}
    </span>}
  </>;
  const issueTicket = <ProfileGroup id="acct-link-h" compact={compact}
    title={owner ? 'Link to Android' : 'Link this browser’s library to Android'} show={!!key || notice?.action==='ticket'}>
    <div className="acct-row">
      <div>
        <p>{owner && !!info.phones && info.phones + ' connected. '}Share your queue, playlists and listening mood with your phone.</p>
      </div>
      {!key && <button type="button" className="btn--primary" disabled={working || !secure} onClick={() => void run('ticket')}>Generate Android code</button>}
    </div>
    {key && <SyncCode code={key} persistent={false} hide={() => setKey('')}/>}
    {!!info.phones && <button className="acct-danger" disabled={working} onClick={() => {
      if (confirm('Disconnect all Android links for this account?')) void run('disconnect');
    }}>Disconnect Android links</button>}
    {feedback('ticket','disconnect')}
  </ProfileGroup>;

  const accountActions = <div className={web ? "acct-block profile-actions" : "profile-actions"}>
    {(owner || (desktop && !!accountScope) || (!web && info.work?.personal !== false)) && <>
      <h4>Sync code and devices</h4>
      <p>Replacing your code signs out every other device linked to this library. Your music stays saved.</p>
      <div className="acct-row">
        <button type="button" disabled={working || !secure} onClick={() => {
          if (confirm('Replace the sync code and sign out all other apps and browsers connected to this server?')) void run('refresh-code');
        }}>Refresh sync code</button>
        <button type="button" className="acct-danger" disabled={working || !secure} onClick={() => {
          if (confirm('Sign out on every device, including this one? All sync codes for this library will stop working.')) void run('signout-all');
        }}>Sign out everywhere</button>
      </div>
      {replacement && <SyncCode code={replacement} persistent hide={() => setReplacement('')}/>}
      {feedback('refresh-code','signout-all')}
    </>}
    {owner && !compact && <p>Export your profile, playlists, queue and listening history as a JSON file.</p>}
    <div className="acct-row">
      {owner && <button disabled={working} onClick={() => void run('export')}>Export account data</button>}
      <button className="acct-danger" disabled={working} onClick={() => {
        if (web || confirm('Disconnect this phone and all linked browsers? Server files stay saved.')) void run('unlink');
      }}>{account ? 'Sign out' : docker ? 'Return to guest mode' : 'Disconnect server'}</button>
      {!web && notice?.error && <button disabled={working} onClick={() => {
        if (confirm('Forget the server on this phone? Linked browsers will retain access.')) void run('forget');
      }}>Forget offline server</button>}
    </div>
    {feedback('unlink','forget','export')}
  </div>;

  const syncDetails = <>
    {!web && info.url && <p>Server · {info.url}</p>}
    <p>{automatic()?'Keeps your queue, playlists, taste and shared listening settings up to date while the app is open.':
      docker?'Use Sync now before closing this tab. Reopening jPlay loads the last saved library.':'Use Sync now to send and receive changes on this device.'}</p>
    <p>Server admins can see account data use, last IP and approximate location. Automatic sync also shares current playback and taste.</p>
    <p>Admins can view and export diagnostic events for 24 hours. {docker ? 'This includes browser events even with automatic sync off.' : 'This device sends events with automatic sync.'} Event logs exclude song titles, searches and account details.</p>
  </>;

  return <>
    <section id="music-server" className="hub-panel acct" data-overview={overview || undefined} data-compact={compact || undefined} tabIndex={-1} aria-labelledby="acct-title" aria-busy={working}>
      <header className="acct-block acct-head">
        <div>
          <h3 id="acct-title" className={compact && !overview ? 'sr' : undefined}>Profile</h3>
          {desktop && (!info.connected || !accountScope) ? <div className="profile-identity">{identity}</div> :
            <button type="button" className="profile-open" data-profile-open="" aria-haspopup={web || info.connected ? 'dialog' : undefined}
              aria-label={compact && !info.connected ? docker ? 'Sign in or create account' : 'Link this phone' : 'Open profile for '+displayName}
              onClick={()=>{
                if (!web && !info.connected) {
                  const focus = () => document.querySelector<HTMLInputElement>('#acct-link-form input')?.focus();
                  if (overview && !expanded) {
                    setExpanded(true);
                    requestAnimationFrame(focus);
                  } else focus();
                }
                else if (docker && !info.connected) setSignIn(true);
                else setEditProfile(true);
              }}>
              {identity}
            </button>}
          {desktop && info.connected && <p>{accountScope ? 'Synced with jPlay' : 'Synced with Android'}</p>}
          {compact && info.connected ? needsSignIn && <p>Add a password in your profile to sign in without your phone.</p> : account ? <>
            {info.viewer && <p>Open your profile to edit the shared name and icon. Only the owner can manage account details.</p>}
            {owner && info.email && <p>Email · {info.email}</p>}
          </> : info.connected ? <p>{info.url || 'Your library syncs with this device.'}</p> :
            <p>{desktop ? 'Enter the code from Android to sync this PC with jplay.jymedia.cc. Disconnecting keeps a local copy.' :
              docker ? 'You’re listening as a guest. Your music stays in this browser until you sign in or link a device.' :
              'On your jPlay server, open My Algorithm → Sync code → Generate Android code. Enter it below to sync your queue and play preloaded songs.'}</p>}
        </div>
        {!compact && docker && !info.connected && secure && <button onClick={() => setSignIn(true)}>Sign in or create account</button>}
        {signIn && <AccountDialog close={() => setSignIn(false)}/>}
      </header>
      {editProfile && createPortal(<ProfileDialog profile={info} preloadLabel={preloadLabel} close={()=>setEditProfile(false)} settings={()=>{
        setEditProfile(false);
        setExpanded(true);
        const focus=()=>{
          const target=document.getElementById('acct-sync') || document.getElementById('acct-link-form');
          target?.focus();
          target?.scrollIntoView?.({block:'start'});
        };
        if (overview) requestAnimationFrame(focus); else focus();
      }}/>,document.body)}
      {overview && (!info.connected || owner || !web) && (
        <button type="button" className="profile-code-shortcut" aria-controls="profile-options"
          onClick={() => {
            setExpanded(true);
            requestAnimationFrame(() => {
              const target = document.getElementById(!info.connected ? 'acct-link-form' : owner ? 'acct-link-h' : 'acct-devices-h');
              const group = target?.closest('details');
              if (group) group.open = true;
              (target?.querySelector<HTMLInputElement>('input[type=password]') ?? target)?.focus({ preventScroll: true });
              target?.scrollIntoView?.({block:'center'});
            });
          }}>Sync code</button>
      )}
      {overview&&<ProfileOptionsMenu expand={()=>setExpanded(true)}/>}
      {overview && <button className="profile-expand" type="button"
        aria-expanded={expanded} aria-controls="profile-options" onClick={()=>setExpanded(open=>!open)}>
        {info.connected ? 'Sync and devices' : desktop ? 'Sign in or link' : 'Link a device'}
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>}
      <div id="profile-options" hidden={overview && !expanded}>
      {owner && !compact && <AccountEditor profile={info} save={saveProfile}/>}
      {account && info.viewer && <OwnerAccess claim={!!(info.canClaim ?? info.canSetPassword)}/>}
      {!info.connected ? <>
        {!desktop && <div className="acct-block profile-pairing">
          <AudioSyncNotice/>
          {docker && <p>Server admins can view and export the last 24 hours of guest diagnostics. Events exclude searches, song titles and account details.</p>}
        </div>}
        {docker && issueTicket}
        {!docker && <form className="acct-block" aria-label="Sign in to jPlay" onSubmit={e=>{
          e.preventDefault();
          const fields=new FormData(e.currentTarget);
          void run('native-login',{url:url.trim(),name:String(fields.get('name')).trim(),password:fields.get('password')});
        }}>
          <h4>Sign in to jPlay</h4>
          <p>Your account opens separately from this device’s local library. Volume stays on this device.</p>
          <div className="acct-row">
            <label>Server address<input type="url" required value={url} autoCapitalize="none" spellCheck={false} onChange={e=>setUrl(e.target.value)}/></label>
            <label>Name or email<input required name="name" maxLength={254} autoComplete="username" autoCapitalize="none"/></label>
            <label>Password<input required name="password" type="password" minLength={10} maxLength={256} autoComplete="current-password"/></label>
            <button className="btn--primary" disabled={working}>Sign in</button>
          </div>
          {feedback('native-login')}
        </form>}
        <form className="acct-block" id="acct-link-form" tabIndex={-1} onSubmit={e => {
          e.preventDefault();
          void run(web ? 'pair' : 'connect', {url:url.trim(), code:code.trim()});
        }}>
          {docker && <h4>Already have an Android library?</h4>}
          {!web && <h4>Accept sync code</h4>}
          {!secure && <p>Open jPlay over HTTPS to link an Android library.</p>}
          <div className="acct-row profile-code-row">
            <label>{web ? 'Android sync code' : 'Sync code'}<input required disabled={!secure} autoComplete="off" type="password" maxLength={80} value={code}
              placeholder={web ? 'Code from your phone' : 'Code from your server'} onChange={e => setCode(e.target.value)}/></label>
            {!web && <p>Using the server address above.</p>}
            <button className={docker ? '' : 'btn--primary'} disabled={working || !code.trim() || !secure}
              aria-label={web ? 'Link to Android' : 'Accept sync code'}>{compact ? 'Link' : 'Link to Android'}</button>
          </div>
          {feedback('pair','connect')}
        </form>
        {!web && <div className="acct-block">
          <h4>Start a private library</h4>
          <p>Create a library and get a code for jPlay on the web or Windows.</p>
          <button disabled={working || !url.trim()} onClick={async () => {
            if (await run('connect', {url:url.trim(), code:'new-private-library'}) && info.connected) await run('show');
          }}>Generate sync code</button>
        </div>}
      </> : <>
        <div className="acct-block" id="acct-sync" tabIndex={-1}>
          <div className="acct-row profile-sync-row">
            <div>
              <h4><RefreshGlyph size={16}/>Library sync</h4>
              <p aria-live="polite">{message || (compact ? 'Syncing…' : 'Syncing your queue, playlists and listening mood…')}</p>
            </div>
            <button disabled={working} onClick={() => void run('sync')}>Sync now</button>
          </div>
          <div className="auto-library">
            {!!info.library && <label><input type="checkbox" checked={automatic()} onChange={e=>setAutomatic(e.target.checked)}/>Automatically sync this library</label>}
            {!web && <label><input type="checkbox" checked={!!info.preload} disabled={working}
              onChange={e => void run('config',{preload:e.target.checked})}/>Preload upcoming music and find new songs on jPlay</label>}
            {!desktop && <AudioSyncNotice personal={info.work?.personal}/>}
            {!!info.library && (compact ? <details className="profile-sync-details">
              <summary>Sync details and privacy</summary>
              {syncDetails}
              {!web && <p>jPlay uses your queue and listening history to find music. Your phone takes over if the server is unavailable.</p>}
            </details> : syncDetails)}
            {feedback('config')}
          </div>
          {conflicts.length > 0 && <div className="acct-conflict" role="alert">
            <p>Changes on both devices affect {Array.from(new Set(conflicts.map(k => k.split(':')[0]))).join(', ')}. Which copy should jPlay keep?</p>
            <div className="acct-row">
              <button disabled={working} onClick={() => void run('sync', {choice:'server'})}>Keep server copy</button>
              <button disabled={working} onClick={() => void run('sync', {choice:'local'})}>Keep this device’s copy</button>
            </div>
          </div>}
          {feedback('sync')}
        </div>
        {owner && issueTicket}
        {!web && <>
          <ProfileGroup compact={compact} title="Saved music and folders" id="acct-audio-h">
            {info.work?.savedCopy && info.work.allowSaved && info.work.personal && info.library &&
              <CopySavedMusic library={info.library}/>}
            {(!info.work || info.work.allowSaved===false || (info.work.personal && !info.work.savedCopy)) && <>
              <p>{!info.work ? 'jPlay hasn’t confirmed saving permission yet. Check your connection and try again.' :
                info.work.allowSaved===false ? 'Saving is off for this library. Ask the admin to enable it under Users → Details.' :
                'Update your jPlay server to copy saved music to this library.'}</p>
              <button type="button" disabled={working} onClick={()=>void refreshWork(info.library)}>Check saving permission</button>
            </>}
            {info.work && ((!info.work.personal && info.work.allowSaved!==false) ||
              (info.work.personal && info.work.savedCopy && info.work.allowSaved) || info.folders) && <>
              <label><input type="checkbox" checked={!!info.folders} disabled={working} onChange={e => void run('config',{folders:e.target.checked})}/> Save playlist and album folders on jPlay</label>
              {info.folders && !info.work.personal && info.work.allowSaved!==false && <>
                <p>Use Save folder on a playlist or copy your saved songs now. Uploading to jPlay can use mobile data.</p>
                <button disabled={working || progress.phase === 'running'} onClick={async () => {
                  try {
                    const saved = await api.saved();
                    if (!saved.items.length) throw Error('There are no saved songs to copy.');
                    folderSaves.start('list','All saved',saved.items.map(s => s.track));
                    setTotal(saved.items.length);
                    setNotice(undefined);
                  } catch(e) { setNotice({action:'copy', error:true, text:(e as Error).message}) }
                }}>Copy saved music to jPlay</button>
                {total > 0 && <p role="status">{progress.error || (progress.held + ' of ' + total + ' saved on jPlay' + (progress.phase === 'running' ? ' · Copying…' : ''))}</p>}
              </>}
            </>}
            {feedback('copy')}
          </ProfileGroup>
          <ProfileGroup compact={compact} title="Manage linked devices" id="acct-devices-h" show={!!key}>
            <p>Use your code to open this library in jPlay on the web or Windows.</p>
            <div className="acct-row">
              {!key && <button disabled={working} onClick={() => void run('show')}>Show sync code</button>}
              <button disabled={working} onClick={() => sessions ? setSessions(null) : void run('sessions')}>{sessions ? 'Hide sessions' : 'View sessions'}</button>
            </div>
            {key && <SyncCode code={key} persistent hide={() => setKey('')}/>}
            {sessions?.length === 0 && <p>No other devices are linked.</p>}
            {sessions?.map(s => <div className="hub-session" key={s.id}>
              <div><strong>{s.kind === 'android' ? 'Android' : s.kind === 'guest' ? 'Guest' : 'Synced browser'}</strong><small>{s.label} · {new Date(s.seen).toLocaleString()}</small></div>
              {s.kind !== 'android' && s.kind !== 'guest' && <button disabled={working} onClick={() => void run('revoke',{id:s.id})}>Disconnect</button>}
            </div>)}
            {feedback('sessions','revoke','show')}
            {accountActions}
          </ProfileGroup>
        </>}
        {web && accountActions}
      </>}
      </div>
      {!overview && <BrowserPlaybackSetting/>}
    </section>
  </>;
}

export function BrowserPlaybackSetting(){
  return mobileWeb() ? <div className="acct-block profile-playback">
        <h4>Screen-off playback</h4>
        <label><input type="checkbox" checked={directAudio()} onChange={e => {
          if (!confirm('Reload jPlay to change the audio output? Playback will stop.')) return;
          localStorage.setItem('jplay.web-audio',e.target.checked ? 'direct' : 'effects');
          window.location.reload();
        }}/> Use browser audio</label>
        <p>Direct playback supports the lock screen. Turn it off for the equalizer, boost and crossfade.</p>
      </div> : null;
}
