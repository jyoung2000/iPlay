import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, type Track } from './api';
import { hubRequest } from './engine/downloads';
import { queueAudio } from './engine/queue-audio';
import { ownVideoId } from './engine/explicit-pref';
import { sourceUrlFor } from './engine/local-audio';
import { folderSaves } from './engine/folder-saves';
import { mobileWeb, directAudio } from './engine/mobile-browser';
import { AdminUnlock } from './DockerAdmin';
import { DockerYouTubeAccount } from './DockerYouTube';
import { LockGlyph, PencilGlyph, RefreshGlyph } from './icons';
import './hub.css';

type Work = {personal?:boolean;enabled:boolean};
type Status = {
  plan?:{parallel:number; songs:number}; connected:boolean; web?:boolean; url?:string; library?:string;
  account?:string; email?:string; viewer?:boolean; signInName?:string|null; hasPassword?:boolean; canSetPassword?:boolean;
  phones?:number; preload?:boolean; folders?:boolean; work?:Work;
};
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

export function useHubSync(refresh:()=>Promise<void>, tracks:Track[], busy:()=>boolean, initialSyncDone?:()=>void) {
  const latest=useRef({refresh,tracks,busy,initialSyncDone});
  latest.current={refresh,tracks,busy,initialSyncDone};
  const signature=tracks.map(t=>t.key).join('\n');
  const discovering=busy();
  const lastQueue=useRef(signature);
  const wasBusy=useRef(discovering);
  useEffect(()=>{
    const edited=lastQueue.current!==signature;
    const resumed=wasBusy.current&&!discovering;
    lastQueue.current=signature;
    wasBusy.current=discovering;
    if(!supported()||discovering||(!edited&&!resumed))return;
    const timer=setTimeout(()=>{if(info.connected)void syncNow?.()},resumed?0:350);
    return ()=>clearTimeout(timer);
  },[signature,discovering]);
  useEffect(()=>{
    if(!supported())return;
    let live=true, running=false, previous='', lastWarm=0, pending=false, pendingChoice:Choice;
    let workLibrary='', lastWork=0;
    let work:Work|undefined;
    const refreshView=()=>{void latest.current.refresh().catch(()=>{message='Could not refresh your library.';notify()})};
    const sync=async (choice?:Choice)=>{
      if(!live)return;
      if(running){pending=true;pendingChoice=choice??pendingChoice;return}
      running=true;
      try{
        const link=await hubRequest<Status>('info');
        if(!live)return;
        info=link;
        if(!info.connected){message='';conflicts=[];return}
        // A server capability check must never hold up the first queue exchange.
        if(!link.web&&!link.work){
          if(workLibrary!==link.library){workLibrary=link.library??'';work=undefined;previous=''}
          link.work=work;
          if(!work||Date.now()-lastWork>60000){
            lastWork=Date.now();
            void hubRequest<Work>('work').then(value=>{
              if(live&&info.library===link.library){info.work=work=value;notify()}
            }).catch(()=>undefined);
          }
        }
        const current=latest.current;
        if(!choice&&current.busy()){message='Sync will resume after discovery finishes.';return}
        const status=await api.hubSync(choice);
        if(!live||info.library!==link.library)return;
        conflicts=status.conflicts;
        if(status.changed)await latest.current.refresh();
        if(!status.changed&&!conflicts.length&&!info.account && info.work?.enabled!==false && (info.preload||info.web) && !window.AirwaveNative?.musicPaused?.()){
          const urls=latest.current.tracks.slice(0,info.plan?.songs??100).map(t=>queueAudio.sourceHint(t)??sourceUrlFor(ownVideoId(t))).filter(Boolean);
          const key=JSON.stringify(urls);
          if(urls.length && (key!==previous || Date.now()-lastWarm>180000)){
            previous=key;lastWarm=Date.now();
            void hubRequest('preload',{urls}).catch(()=>{previous=''});
          }
        }
        message=conflicts.length?'Changes on both devices need your choice.':'Last synced '+new Date().toLocaleTimeString();
      }catch{message='Sync unavailable. Local changes stay on this device. Retrying automatically.'}
      finally{
        running=false;
        if(live)notify();
        if(live&&pending){const next=pendingChoice;pending=false;pendingChoice=undefined;void sync(next)}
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
      if(!info.connected)return;
      window.clearTimeout(later);
      later=window.setTimeout(()=>void sync(),400);
    };
    window.addEventListener('jplay-settings-saved',settingsSaved);
    window.addEventListener('jplay-hub-refresh',refreshView);
    const timer=window.setInterval(()=>void sync(),12000);
    const wake=()=>{if(!document.hidden)void sync()};
    document.addEventListener('visibilitychange',wake);
    return ()=>{
      live=false;
      window.clearTimeout(deadline);
      window.clearTimeout(later);
      window.removeEventListener('jplay-hub-refresh',refreshView);
      window.removeEventListener('jplay-settings-saved',settingsSaved);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',wake);
      syncNow=undefined;
    };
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
export function AccountMenu({openSettings}:{openSettings:()=>void}) {
  const [open, setOpen] = useState(false);
  const name = useSyncExternalStore(subscribeAccount, () => info.account);
  if (!window.AirwaveNative?.docker) return null;
  const linked = window.AirwaveNative.linked;
  const displayName = linked ? name || 'Linked library' : 'Guest';
  function showAccount() {
    if (!linked) return setOpen(true);
    openSettings();
    requestAnimationFrame(() => document.getElementById('music-server')?.focus());
  }
  return <>
    <button type="button" className="account-icon" aria-label={linked ? 'My account' : 'Sign in'} title={displayName} onClick={showAccount}>
      <span className="account-avatar" aria-hidden="true">
        <svg width="32" height="32" viewBox="0 0 32 32" fill="currentColor">
          <circle cx="16" cy="11.5" r="5.6"/>
          <path d="M4 29c.6-6.2 5.4-10 12-10s11.4 3.8 12 10a17 17 0 0 1-24 0Z"/>
        </svg>
      </span>
      <span className="account-name">{displayName}</span>
    </button>
    {open && <AccountDialog close={() => setOpen(false)}/>}
  </>;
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
    <p>{persistent ? 'Anyone with this code can edit your library. It stays valid until you rotate it.' :
      'On Android, open Settings → Accept sync code. Enter this code within five minutes.'}</p>
    <div className="acct-row">
      <input ref={field} aria-label={persistent ? 'Persistent sync code' : 'One-time Android code'} readOnly value={code} onFocus={e => e.target.select()}/>
      <button type="button" onClick={() => void copy()}>Copy code</button>
      <button type="button" onClick={hide}>Hide code</button>
    </div>
    {status && <p role="status">{status}</p>}
  </div>;
}

function PasswordForm({viewer, initial, busy, save}:{viewer:boolean; initial:boolean; busy:boolean; save:(password:string)=>Promise<boolean>}) {
  const [mismatch, setMismatch] = useState(false);
  return <details className="acct-password" onToggle={e => {
    if (!e.currentTarget.open) {
      e.currentTarget.querySelector('form')?.reset();
      setMismatch(false);
    }
  }}>
    <summary><LockGlyph/>{viewer ? 'Set a password for your sync code' : initial ? 'Set password' : 'Change password'}</summary>
    <form onSubmit={async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = new FormData(form);
      const password = String(fields.get('password'));
      if (password !== fields.get('confirm')) return setMismatch(true);
      if (await save(password)) {
        form.reset();
        form.closest('details')?.removeAttribute('open');
      }
    }} onChange={() => setMismatch(false)}>
      <p>Use at least 10 characters. {viewer && 'Sign in on another browser with this password and your sync code.'}</p>
      <div className="acct-row">
        <label>{viewer ? 'Password for sync code' : 'New password'}<input type="password" name="password" minLength={10} maxLength={256} required autoComplete="new-password"/></label>
        <label>Confirm password<input type="password" name="confirm" required autoComplete="new-password" aria-invalid={mismatch}/></label>
        <button className="btn--primary" disabled={busy}>{viewer ? 'Set password' : 'Save password'}</button>
      </div>
      {mismatch && <p role="alert">Passwords don’t match. Check both fields and try again.</p>}
    </form>
  </details>;
}

export function HubSettings() {
  const [, draw] = useState(0);
  const [email, setEmail] = useState(info.email ?? '');
  const [displayName, setDisplayName] = useState(info.account ?? '');
  const [url, setUrl] = useState('https://jplay.jymedia.cc');
  const [code, setCode] = useState('');
  const [key, setKey] = useState('');
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [notice, setNotice] = useState<{action:string; text:string; error?:boolean}>();
  const [working, setWorking] = useState(false);
  const [signIn, setSignIn] = useState(false);
  const [total, setTotal] = useState(0);
  const desktop = !!window.AirwaveNative?.desktopHub;
  const docker = !!window.AirwaveNative?.docker;
  const web = docker || desktop;
  const owner = docker && !!info.account && !info.viewer;
  const needsSignIn = owner && (info.hasPassword === false || (info.signInName === null && !info.email));
  const progress = folderSaves.state('list','All saved',total);

  useEffect(() => folderSaves.subscribe(() => draw(v => v + 1)), []);
  useEffect(() => subscribeAccount(() => draw(v => v + 1)), []);
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => setKey(''), web ? 300000 : 60000);
    return () => clearTimeout(timer);
  }, [key, web]);
  useEffect(() => { setDisplayName(info.account ?? '') }, [info.account]);
  useEffect(() => { setEmail(info.email ?? '') }, [info.email]);
  useEffect(() => { if (owner) setKey('') }, [owner, info.phones]);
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
        await syncNow?.(payload.choice as Choice);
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
      if (action === 'unlink' && info.account) {
        if (needsSignIn && !confirm('Signing out could leave you without access to this library. Add an email and password first, or keep a linked phone. Sign out anyway?')) return false;
        try {
          const result = await api.hubSync();
          if (result.conflicts.length) throw Error('Conflicts');
        } catch {
          if (!confirm('The latest changes could not be saved. Sign out anyway?')) return false;
        }
      }
      if (action === 'pair' && !window.isSecureContext) throw Error('Open this server over HTTPS before entering a sync code.');
      const out = await hubRequest<{sessions?:Session[]; code?:string; upgraded?:boolean}>(action, payload);
      if (action === 'ticket' && out.upgraded) {
        const result = await api.hubSync();
        if (result.conflicts.length) throw Error('Resolve the library changes before linking Android.');
        sessionStorage.setItem('jplay.issue-ticket','1');
        window.location.reload();
        return true;
      }
      if (docker && (action === 'pair' || action === 'unlink')) {
        window.location.reload();
        return true;
      }
      if (out.code) setKey(out.code);
      if (out.sessions) setSessions(out.sessions);
      if (action === 'revoke' || action === 'rotate') setSessions((await hubRequest<{sessions:Session[]}>('sessions')).sessions);
      if (action === 'rotate' || action === 'disconnect') setKey('');
      if (['email','name','disconnect','password'].includes(action)) {
        const text = action === 'email' ? 'Email saved.' : action === 'name' ? 'Display name saved.' :
          action === 'password' ? 'Password saved.' : 'Android links disconnected.';
        setNotice({action, text});
        info = await hubRequest('info');
        notify();
      }
      if (action === 'unlink' || action === 'forget') {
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
        notify();
        await syncNow?.();
      }
      return true;
    } catch (e) {
      const text = action === 'pair' ? 'Check the sync code and try again.' : (e as Error).message;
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
  const initials = info.account?.split(/\s+/).filter(Boolean).slice(0,2).map(w => Array.from(w)[0]?.toUpperCase()).join('');
  const secure = !web || window.isSecureContext;
  const title = account ? 'jPlay account' : web ? info.connected ? 'Synced with Android' : 'Link to Android' :
    info.connected ? 'Synced with Docker' : 'Accept sync code';
  const issueTicket = <section className="acct-block" aria-labelledby="acct-link-h">
    <div className="acct-row">
      <div>
        <h4 id="acct-link-h"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/></svg>
          {owner ? 'Link to Android' : 'Link this browser’s library to Android'}</h4>
        <p>{owner && !!info.phones && info.phones + ' connected. '}Share your queue, playlists and listening mood with your phone.</p>
      </div>
      {!key && <button type="button" className="btn--primary" disabled={working || !secure} onClick={() => void run('ticket')}>Generate Android code</button>}
    </div>
    {key && <SyncCode code={key} persistent={false} hide={() => setKey('')}/>}
    {!!info.phones && <button className="acct-danger" disabled={working} onClick={() => {
      if (confirm('Disconnect all Android links for this account?')) void run('disconnect');
    }}>Disconnect Android links</button>}
    {feedback('ticket','disconnect')}
  </section>;

  return <>
    <section id="music-server" className="hub-panel acct" tabIndex={-1} aria-labelledby="acct-title" aria-busy={working}>
      <header className="acct-block acct-head">
        {initials && <span className="acct-avatar" aria-hidden="true">{initials}</span>}
        <div>
          <h3 id="acct-title">{title}</h3>
          {account ? <>
            <p>Signed in as <strong>{info.account}</strong></p>
            {info.signInName && info.signInName !== info.account && <p>Sign-in name · {info.signInName}</p>}
            {info.email && <p>Email · {info.email}</p>}
          </> : info.connected ? <p>{info.url || 'Your library syncs with this device.'}</p> :
            <p>{desktop ? 'Enter the code from Android to sync this PC with jplay.jymedia.cc. Disconnecting keeps a local copy.' :
              docker ? 'You’re listening as a guest. Your music stays in this browser until you sign in or link a device.' :
              'On your jPlay server, open Settings → Generate Android code. Enter it below to sync your queue and play preloaded songs.'}</p>}
        </div>
        {docker && !info.connected && secure && <button onClick={() => setSignIn(true)}>Sign in or create account</button>}
        {signIn && <AccountDialog close={() => setSignIn(false)}/>}
      </header>
      {!info.connected ? <>
        {docker && issueTicket}
        <form className="acct-block" onSubmit={e => {
          e.preventDefault();
          void run(web ? 'pair' : 'connect', {url:url.trim(), code:code.trim()});
        }}>
          {docker && <h4>Already have an Android library?</h4>}
          {!secure && <p>Open jPlay over HTTPS to link an Android library.</p>}
          <div className="acct-row">
            <label>{web ? 'Android sync code' : 'Sync code'}<input required disabled={!secure} autoComplete="off" type="password" maxLength={80} value={code}
              placeholder={web ? 'Code from your phone' : 'Code from your server'} onChange={e => setCode(e.target.value)}/></label>
            {!web && <label>Server address<input required type="url" value={url} autoCapitalize="none" spellCheck={false} onChange={e => setUrl(e.target.value)}/></label>}
            <button className={docker ? '' : 'btn--primary'} disabled={working || !code.trim() || !secure}>{web ? 'Link to Android' : 'Accept sync code'}</button>
          </div>
          {feedback('pair','connect')}
        </form>
        {!web && <div className="acct-block">
          <h4>Start a private library</h4>
          <p>Create a library on the server above and get a code to enter in jPlay on Docker or Windows.</p>
          <button disabled={working || !url.trim()} onClick={async () => {
            if (await run('connect', {url:url.trim(), code:'new-private-library'}) && info.connected) await run('show');
          }}>Generate sync code</button>
        </div>}
      </> : <>
        <div className="acct-block">
          <div className="acct-row">
            <div>
              <h4><RefreshGlyph size={16}/>Library sync</h4>
              <p>{message || 'Syncing your queue, playlists and listening mood…'}</p>
            </div>
            <button disabled={working} onClick={() => void run('sync')}>Sync now</button>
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
        {owner && <DockerYouTubeAccount/>}
        {owner && <section className="acct-block" aria-labelledby="acct-profile-h">
          <h4 id="acct-profile-h"><PencilGlyph/>Profile</h4>
          <p>{info.signInName === null ? needsSignIn ? 'Add an email and set a password to sign in without your phone.' :
            'Use your email and password to sign in without your phone.' : 'Changing your display name keeps your original sign-in name.'}</p>
          <div className="acct-fields">
            <form onSubmit={e => { e.preventDefault(); void run('name', {name:displayName.trim()}) }}>
              <label>Display name<input value={displayName} maxLength={80} required autoComplete="nickname" onChange={e => setDisplayName(e.target.value)}/></label>
              <button disabled={working || !displayName.trim() || displayName.trim() === info.account}>Save display name</button>
              {feedback('name')}
            </form>
            <form onSubmit={e => { e.preventDefault(); void run('email', {email:email.trim()}) }}>
              <label>{info.email ? 'Email' : 'Add email (optional)'}<input type="email" autoComplete="email" value={email} maxLength={254} required onChange={e => setEmail(e.target.value)}/></label>
              <button disabled={working || !email.trim() || email.trim() === info.email}>{info.email ? 'Update email' : 'Save email'}</button>
              {feedback('email')}
            </form>
          </div>
        </section>}
        {account && (owner || info.canSetPassword || notice?.action === 'password') && <div className="acct-block">
          {(owner || info.canSetPassword) && <PasswordForm viewer={!!info.viewer} initial={info.hasPassword === false} busy={working} save={password => run('password', {password})}/>}
          {feedback('password')}
        </div>}
        {!web && <>
          <section className="acct-block" aria-labelledby="acct-audio-h">
            <h4 id="acct-audio-h">Music on Docker</h4>
            <label><input type="checkbox" checked={!!info.preload} disabled={working} onChange={e => void run('config',{preload:e.target.checked})}/> Preload upcoming music on Docker and use its cache first</label>
            {!info.work?.personal && <>
              <label><input type="checkbox" checked={!!info.folders} disabled={working} onChange={e => void run('config',{folders:e.target.checked})}/> Save playlist and album folders on Docker</label>
              {info.folders && <>
                <p>Use Save folder on a playlist or copy your saved songs now. Sending audio to Docker can use mobile data.</p>
                <button disabled={working || progress.phase === 'running'} onClick={async () => {
                  try {
                    const saved = await api.saved();
                    if (!saved.items.length) throw Error('There are no saved songs to copy.');
                    folderSaves.start('list','All saved',saved.items.map(s => s.track));
                    setTotal(saved.items.length);
                    setNotice(undefined);
                  } catch(e) { setNotice({action:'copy', error:true, text:(e as Error).message}) }
                }}>Copy saved music to Docker</button>
                {total > 0 && <p role="status">{progress.error || (progress.held + ' of ' + total + ' saved on Docker' + (progress.phase === 'running' ? ' · Copying…' : ''))}</p>}
              </>}
            </>}
            {feedback('config','copy')}
          </section>
          <section className="acct-block" aria-labelledby="acct-devices-h">
            <h4 id="acct-devices-h">Manage linked devices</h4>
            <p>Use your persistent code to open this library on Docker or Windows.</p>
            <div className="acct-row">
              {!key && <button disabled={working} onClick={() => void run('show')}>Show sync code</button>}
              <button disabled={working} onClick={() => sessions ? setSessions(null) : void run('sessions')}>{sessions ? 'Hide sessions' : 'View sessions'}</button>
              <button disabled={working} onClick={() => { if (confirm('Replace the sync code and disconnect all synced browsers?')) void run('rotate') }}>Rotate code</button>
            </div>
            {key && <SyncCode code={key} persistent hide={() => setKey('')}/>}
            {sessions?.length === 0 && <p>No other devices are linked.</p>}
            {sessions?.map(s => <div className="hub-session" key={s.id}>
              <div><strong>{s.kind === 'android' ? 'Android' : s.kind === 'guest' ? 'Guest' : 'Synced browser'}</strong><small>{s.label} · {new Date(s.seen).toLocaleString()}</small></div>
              {s.kind !== 'android' && s.kind !== 'guest' && <button disabled={working} onClick={() => void run('revoke',{id:s.id})}>Disconnect</button>}
            </div>)}
            {feedback('sessions','rotate','revoke','show')}
          </section>
        </>}
        <div className="acct-block">
          {owner && <p>Export your profile, playlists, queue and listening history as a JSON file.</p>}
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
        </div>
      </>}
      {mobileWeb() && <div className="acct-block">
        <h4>Screen-off playback</h4>
        <label><input type="checkbox" checked={directAudio()} onChange={e => {
          if (!confirm('Reload jPlay to change the audio output? Playback will stop.')) return;
          localStorage.setItem('jplay.web-audio',e.target.checked ? 'direct' : 'effects');
          window.location.reload();
        }}/> Use browser audio</label>
        <p>Direct playback supports the lock screen. Turn it off for the equalizer, boost and crossfade.</p>
      </div>}
    </section>
    <AdminUnlock/>
  </>;
}
