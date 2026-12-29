import { NextPage } from './NextPage';
import { SpotifyAdmin } from './MusicSync';
import { usePageBack } from './navigation';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { hubRequest } from './engine/downloads';
import { guestOffer, type GuestSelection } from './engine/guest-start';
import { queueAudio } from './engine/queue-audio';
import { copyLogText } from './engine/copy-log-text';
import { fmtBytes } from './util';
import { DockerYouTubeAdmin } from './DockerYouTube';
import { AdminLogs, type UserLogPage } from './AdminLogs';
import { AdminSources } from './AdminSources';
import { ProfileIcon } from './ProfileIcon';
import './docker-admin.css';

import { DockerStorage } from './DockerStorage';
type Access = {admin:boolean;configured:boolean};
/**
 * Admin-only users snapshot. Times are epoch milliseconds. Usage combines jPlay HTTP request
 * and response body bytes in one-minute buckets. Missing metrics are unknown, not zero.
 * "recent" is the last reported song, never proof of current playback. Taste is read-only,
 * with slider positions already scaled to 0–100 by the server. Keep the snapshot in memory.
 */
type User = {
  id:string; name:string; displayName?:string|null; email?:string|null; avatar?:string|null;
  disabled:number; sessions:number; hasPassword?:boolean; passwordChangedAt?:number|null; queueGb?:number|null; queueUsedBytes?:number; queueLimitBytes?:number|null; allowSaved?:boolean; blockSaved?:boolean;
  usage?:{totalBytes:number;dayBytes:number;tenMinuteBytes:number;since:number|null;lastSeen:number|null;ip:string|null;location:string|null};
  nowPlaying?:{title:string;artist:string;state:'playing'|'paused'|'recent';at:number}|null;
  taste?:{algorithm:string;adventurous:number|null;popularity:number|null;newness:number|null;genres:string[];artists:string[]};
};
type Work = {compression?:string;enabled:boolean;linked:boolean;adaptive:boolean;allowSaved:boolean;waiting:boolean;monitored:boolean;speed:number;downloading:number;searching:boolean;limitGb:number;savedGb:number;savedBytes:number;parallel:number;songs:number};
type Snapshot = {users:User[];work:Work & {autoAllocate?:boolean;queueBytes?:number;queueShares?:number;sharedDiscovery:boolean;guestGb:number;personalGb:number|null;
  canPublishGuestStart?:boolean;guestStart?:boolean;guestCount?:number}};
const queueLimits=[0.25,0.5,1,2,4,6,8,10,12,16,20,25,30,40,50,60,75,80,100,125,150,175,200,225,250,275,300];
type PreloadEvent = {id:number;at:number;action:string;scope:string;track?:string;reason?:string;bytes?:number};
type PreloadCache = {scope:string;bytes:number;limit:number;count:number;active:boolean};
type Activity = {admin:true; events:PreloadEvent[]; caches:PreloadCache[]};
const request=<T,>(action:string,data:Record<string,unknown>={})=>hubRequest<T>('admin',{action,...data});
const listeners=new Set<()=>void>();
const subscribe=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}};
let access:Access={admin:false,configured:false};
let generation=0;
function publish(value:Access){
  generation++;
  access=value;
  listeners.forEach(fn=>fn());
}
async function check(){
  if(!window.AirwaveNative?.docker||!window.isSecureContext)return;
  const before=generation;
  try{
    const result=await request<Access>('status');
    if(generation===before&&(result.admin!==access.admin||access.configured!==result.configured))publish(result);
  }catch{if(generation===before&&access.admin)publish({...access,admin:false})}
}
export function useAdmin(){
  const status=useSyncExternalStore(subscribe,()=>access);
  useEffect(()=>{
    if(!window.AirwaveNative?.docker)return;
    void check();
    const poll=()=>{if(!document.hidden)void check()};
    const timer=setInterval(poll,status.admin?3000:30000);
    document.addEventListener('visibilitychange',poll);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',poll)};
  },[status.admin]);
  return status.admin;
}

export function AdminUnlock(){
  const status=useSyncExternalStore(subscribe,()=>access);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  if(!window.AirwaveNative?.docker)return null;
  return <section className="hub-panel">
    <h3>Admin mode</h3>
    {!window.isSecureContext?<p>Open the HTTPS site to unlock Admin.</p>:status.admin?
      <button type="button" onClick={()=>void request<Access>('lock').then(publish,()=>setError('Could not lock this session.'))}>Lock admin mode</button>
      :!status.configured?<p>Configure an administrator password on the server to enable Admin.</p>:
      <form onSubmit={async event=>{
        event.preventDefault();
        const form=event.currentTarget;
        const password=new FormData(form).get('password');
        form.reset();setError('');setBusy(true);
        try{publish(await request<Access>('unlock',{password}))}
        catch(e){setError((e as Error).message)}finally{setBusy(false)}
      }}>
        <label>Admin password<input type="password" name="password" autoComplete="current-password" required maxLength={256}/></label>
        <button type="submit" className="btn btn--primary" disabled={busy}>Unlock Admin</button>
      </form>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}

const clock = new Intl.DateTimeFormat(undefined, { hour:'2-digit', minute:'2-digit', second:'2-digit' });
const subscribeVisibility = (fn:()=>void) => {
  document.addEventListener('visibilitychange',fn);
  return () => document.removeEventListener('visibilitychange',fn);
};

// The server owns anonymization. Only the displayed fields are included in the text export.
function eventDetails(e:PreloadEvent) {
  return [e.scope, e.track && '#' + e.track, e.reason, e.bytes != null && fmtBytes(e.bytes) + (e.action === 'compressed' ? ' saved' : '')].filter(Boolean).join(' · ');
}
// Use the same units as the queue cache selector, which sets limits in powers of 1024.
function cacheSize(bytes:number) {
  return bytes < 1024 ** 2 ? fmtBytes(bytes) : bytes < 1024 ** 3 / 4 ?
    Math.round(bytes / 1024 ** 2) + ' MB' : Number((bytes / 1024 ** 3).toFixed(2)) + ' GB';
}
function activityText(events:PreloadEvent[]) {
  return events.map(e => [new Date(e.at).toISOString(), e.action, eventDetails(e)].join('  ')).join('\n');
}
function exportActivity(events:PreloadEvent[]) {
  const text = activityText(events);
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
  link.download = 'jplay-preload-log.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),30000);
}

function PreloadActivity() {
  const visible = useSyncExternalStore(subscribeVisibility, () => !document.hidden);
  const [paused,setPaused] = useState(false);
  const [copied,setCopied] = useState<boolean>();
  const [activity,setActivity] = useState<Activity>();
  const [history,setHistory] = useState<PreloadEvent[]>();
  const [reading,setReading] = useState(false);
  const [more,setMore] = useState(false);
  async function older() {
    if (reading) return;
    const id=generation;
    setReading(true);
    try {
      const result=await request<Activity | {admin:false}>('preload-log',{history:true,before:history?.at(-1)?.id});
      if (id!==generation) return;
      if (!result.admin) { publish({...access,admin:false}); return }
      setHistory([...(history??[]), ...result.events]);
      setMore(result.events.length===500);
      setUnavailable(false);
    } catch { setUnavailable(true); }
    finally { setReading(false); }
  }
  const [unavailable,setUnavailable] = useState(false);
  useEffect(() => {
    if (!visible || paused) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      if (!live || document.hidden || !access.admin) return;
      const id = generation;
      try {
        const result = await request<Activity | {admin:false}>('preload-log');
        if (!live || document.hidden || id !== generation) return;
        if (!result.admin) { publish({...access,admin:false}); return }
        // Events are append-only. Keep the existing list while the server is idle.
        setActivity(previous => previous && previous.events[0]?.id === result.events[0]?.id &&
          JSON.stringify(previous.caches) === JSON.stringify(result.caches) ? previous :
          {...result,events:result.events.slice(0,60)});
        setUnavailable(false);
      } catch {
        if (live && !document.hidden && id === generation) setUnavailable(true);
      } finally {
        // Wait for each request to finish. A slow server must never accumulate polls.
        if (live && !document.hidden && access.admin) timer = setTimeout(update,4000);
      }
    }
    void update();
    return () => { live = false; clearTimeout(timer) };
  },[visible,paused]);
  if (!visible) return null;
  const caches = activity?.caches ?? [];
  const events = history ?? activity?.events ?? [];
  const total = caches.reduce((n,c) => n + c.count,0);
  const bytes = caches.reduce((n,c) => n + c.bytes,0);
  const state = history ? 'Last 24 hours' : paused ? 'Paused' : unavailable ? 'Retrying' : activity ? 'Live' : 'Loading';
  return <section className="hub-panel preload-activity" aria-labelledby="preload-title">
    <header>
      <h3 id="preload-title">Preload activity <span role="status" className={state === 'Live' ? 'is-live' : ''}>{state}</span></h3>
      <div>
        {history ? <button type="button" disabled={reading} onClick={()=>{setHistory(undefined);setPaused(false)}}>Back to live</button> :
          <button type="button" onClick={() => setPaused(p => !p)}>{paused ? 'Resume log' : 'Pause log'}</button>}
        {(!history || more) && <button type="button" disabled={reading} onClick={()=>void older()}>{history?'Show older events':'Last 24 hours'}</button>}
        <button type="button" disabled={!events.length} title="Copy preload log" aria-label="Copy preload log"
          onClick={async () => { setCopied(undefined); setCopied(await copyLogText(activityText(events))) }}>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="8" y="8" width="13" height="13" rx="3"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/>
          </svg>
        </button>
        <button type="button" disabled={!events.length} onClick={() => exportActivity(events)}>Export log</button>
      </div>
    </header>
    {copied !== undefined && <span role="status">{copied ? 'Preload log copied' : 'Clipboard unavailable. Select the text below to copy.'}</span>}
    {copied === false && <textarea aria-label="Preload log text" readOnly value={activityText(events)} onFocus={e => e.target.select()}/>}
    {history && !unavailable ? <p>Showing the last 24 hours. Export includes the events currently shown.</p> : paused ? <p>Only this view is paused. Downloads continue.</p> :
      unavailable && <p>Couldn’t refresh activity. jPlay will retry automatically.</p>}
    {caches.length > 0 && <details>
      <summary>{total} {total === 1 ? 'song' : 'songs'} cached · {cacheSize(bytes)} used · {caches.filter(c => c.active).length} of {caches.length} {caches.length === 1 ? 'cache' : 'caches'} active</summary>
      <ul>{caches.map(c => <li key={c.scope}>
        <span>{c.scope} · {c.active ? 'Active' : 'Idle'}</span>
        <span>{c.count} {c.count === 1 ? 'song' : 'songs'} · {cacheSize(c.bytes)}{c.limit > 0 && ' of ' + cacheSize(c.limit)}</span>
      </li>)}</ul>
    </details>}
    {events.length > 0 ? <>
      <p>Latest {events.length} {events.length === 1 ? 'event' : 'events'}, newest first. The log and export use short IDs in place of names.</p>
      <ol tabIndex={0} aria-label="Preload events">
        {events.map(e => <li key={e.id}>
          <time dateTime={new Date(e.at).toISOString()} title={new Date(e.at).toLocaleString()}>{clock.format(e.at)}</time>
          <strong data-action={e.action}>{e.action === 'android-range' ? 'Android range served' : e.action === 'android-file' ? 'Android file served' : e.action}</strong>
          <span>{eventDetails(e)}</span>
        </li>)}
      </ol>
    </> : activity && <p>No recent preload activity.</p>}
  </section>;
}

export function DockerAdmin({queue=[],quick=[],artists=[]}:Partial<GuestSelection>){
  const admin = useSyncExternalStore(subscribe,() => access.admin);
  if (!window.AirwaveNative?.docker || !window.isSecureContext || !admin) return null;
  return <AdminPanel queue={queue} quick={quick} artists={artists}/>;
}

async function readUserLog(query: Record<string,unknown>) {
  const id = generation;
  if (!access.admin || document.hidden) throw Error('Admin unavailable');
  const result = await request<UserLogPage | {admin:false}>('user-log',query);
  if (id!==generation || document.hidden) throw Error('Admin changed');
  if (!result.admin) {
    publish({...access,admin:false});
    throw Error('Admin expired');
  }
  return result;
}

type UserControls = {busy:boolean;run:(action:string,payload:Record<string,unknown>)=>Promise<void>};
const userIcons = {
  people:'M15 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 21a8 7 0 0 1 16 0M18 5a4 4 0 0 1 0 7m1 3q3 2 3 6',
  guest:'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21a8 7 0 0 1 16 0',
  lock:'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3',
  storage:'M3 15l3-11h12l3 11v5H3zM3 14h18m-4 3h1',
  video:'M3 5h18v14H3zM10 9l5 3-5 3z',
  log:'M5 3h14v18H5zM9 8h6m-6 4h6m-6 4h3',
  sources:'M9 15l6-6m-4-2 2-2a4 4 0 1 1 6 6l-2 2M7 11l-2 2a4 4 0 1 0 6 6l2-2',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  details:'M6 9l6 6 6-6',
  data:'M6 20V10m6 10V4m6 16v-7',
  taste:'M3 7h6m4 0h8M3 17h11m4 0h3M9 4v6m7 4v6',
  location:'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0zm-5 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
};
function UserIcon({kind}:{kind:keyof typeof userIcons}) {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={userIcons[kind]}/>
  </svg>;
}

const dateTime = new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
function userTime(ms?:number|null) {
  if (!ms || !Number.isFinite(new Date(ms).getTime())) return 'Unknown';
  return <time dateTime={new Date(ms).toISOString()}>{dateTime.format(ms)}</time>;
}
function TasteMeter({low,high,position}:{low:string;high:string;position:number|null}) {
  const value = position != null && Number.isFinite(position) ? Math.max(0,Math.min(100,Math.round(position))) : null;
  return <div className="admin-taste-meter">
    <div><span>{low}</span><b>{value === null ? 'Not set' : value + '%'}</b><span>{high}</span></div>
    {value !== null && <meter min={0} max={100} value={value} aria-label={low+' to '+high.toLowerCase()}/>}
  </div>;
}

function UserDetails({user,busy,run,label}:{user:User;label:string} & UserControls) {
  const {usage,taste} = user;
  return <>
    <div className="admin-user-stats">
      <div>
        <h4><UserIcon kind="data"/>Data usage</h4>
        <dl>
          <dt>Last 10 minutes</dt><dd>{fmtBytes(usage?.tenMinuteBytes)}</dd>
          <dt>Last 24 hours</dt><dd>{fmtBytes(usage?.dayBytes)}</dd>
          <dt>Total</dt><dd>{fmtBytes(usage?.totalBytes)}</dd>
          <dt>Tracking since</dt><dd>{usage?.since === null ? 'Not started' : userTime(usage?.since)}</dd>
        </dl>
        <small>Includes jPlay uploads and downloads, counted by the minute.</small>
      </div>
      <div>
        <h4><UserIcon kind="location"/>Last connection</h4>
        <dl>
          <dt>Last seen</dt><dd>{userTime(usage?.lastSeen)}</dd>
          <dt>IP address</dt><dd>{usage?.ip || 'Unknown'}</dd>
          <dt>Approx. location</dt><dd>{usage?.location || 'Unknown'}</dd>
          {user.nowPlaying && <><dt>Song reported</dt><dd>{userTime(user.nowPlaying.at)}</dd></>}
        </dl>
        <small>IP geolocation by <a href="https://db-ip.com/" target="_blank" rel="noopener noreferrer">DB-IP</a>. VPNs can change the region shown.</small>
      </div>
      <div>
        <h4><UserIcon kind="taste"/>Listening taste</h4>
        {taste ? <>
          <small>Algorithm · <b>{taste.algorithm || 'Unknown'}</b></small>
          <TasteMeter low="Familiar" high="Adventurous" position={taste.adventurous}/>
          <TasteMeter low="Underground" high="Mainstream" position={taste.popularity}/>
          <TasteMeter low="Older" high="Newer" position={taste.newness}/>
          <small><b>Top genres</b> · {taste.genres.join(', ') || 'None yet'}</small>
          <small><b>Top artists</b> · {taste.artists.join(', ') || 'None yet'}</small>
        </> : <small>No listening profile yet.</small>}
      </div>
    </div>
    {user.queueUsedBytes!==undefined && <p className="admin-queue-share">
      Queue · {cacheSize(user.queueUsedBytes)} used{user.queueLimitBytes!=null
        ? ' · '+cacheSize(user.queueLimitBytes)+' current allowance' : ' · Inactive'}
    </p>}
    <div className="admin-user-actions">
      <label className="admin-user-quota">Private queue limit
        <select className="field" disabled={busy} value={user.queueGb??''}
          onChange={e=>void run('quota',{id:user.id,limitGb:e.target.value?Number(e.target.value):null})}>
          <option value="">Account default</option>
          {queueLimits.map(n=><option key={n} value={n}>{n} GB</option>)}
        </select>
      </label>
      <label className="admin-user-quota">Save playlist music on jPlay
        <select className="field" value={user.blockSaved?'block':user.allowSaved?'allow':'default'} disabled={busy}
          onChange={e=>void run('saved-access',{id:user.id,enabled:e.target.value==='default'?null:e.target.value==='allow'})}>
          <option value="default">Server default</option>
          <option value="allow">Allow and keep My Music on Docker</option>
          <option value="block">Block new saves</option>
        </select>
      </label>
      <small>Allow keeps available songs from All saved and playlists on Docker for this user's synced devices.
        Automatic downloads require server background work. Blocking keeps existing files.</small>
      {!user.disabled && <button type="button" disabled={busy} onClick={()=>{
        if (confirm('Sign out all sessions for '+label+'?')) void run('disconnect',{id:user.id});
      }}>Sign out all</button>}
      <button type="button" disabled={busy} onClick={()=>{
        if (user.disabled || confirm('Suspend '+label+' and sign out all sessions?')) void run(user.disabled?'enable':'suspend',{id:user.id});
      }}>{user.disabled?'Enable':'Suspend'}</button>
    </div>
  </>;
}

function AdminUser({user,...controls}:{user:User} & UserControls) {
  const details = useId();
  const [open,setOpen] = useState(false);
  const name = user.displayName || user.name;
  const original = user.name && name !== user.name ? user.name : '';
  const label = original ? name + ' (' + original + ')' : name;
  const song = user.nowPlaying;
  return <article className="admin-row" aria-label={label}>
    <div className="admin-user-overview">
      <div className="admin-user">
        <ProfileIcon avatar={user.avatar} name={name}/>
        <div>
          <strong>{name}</strong>
          {original && <small>Original name · {original}</small>}
          <small>{user.email || 'No email'}</small>
        </div>
      </div>
      <div className="admin-song">
        {song ? <>
          <span data-playback={song.state}>{{playing:'Playing',paused:'Paused',recent:'Last played'}[song.state]}</span>
          <strong>{song.title || 'Unknown song'}</strong>
          <small>{song.artist || 'Unknown artist'}</small>
        </> : <small>No recent playback</small>}
      </div>
      <div className="admin-day-usage">
        <strong>{fmtBytes(user.usage?.dayBytes)}</strong><small>Last 24 hours</small>
      </div>
      <div className="admin-access">
        <span className={user.disabled ? 'is-suspended' : ''}>{user.disabled ? 'Suspended' : user.sessions + ' connected'}</span>
        <small>{user.hasPassword == null ? 'Password status unknown' : user.hasPassword ? 'Password set' : 'No password'}</small>
        {user.hasPassword && !!user.passwordChangedAt && <small>Updated {userTime(user.passwordChangedAt)}</small>}
      </div>
      <button type="button" className="admin-user-toggle" aria-controls={details} aria-expanded={open}
        aria-label={(open ? 'Hide details for ' : 'Show details for ')+label} onClick={() => setOpen(v => !v)}>
        Details <UserIcon kind="details"/>
      </button>
    </div>
    <div className="admin-user-details" id={details} hidden={!open}>
      {open && <UserDetails user={user} label={label} {...controls}/>}
    </div>
  </article>;
}

const userSorts = {
  name:'Name', lastSeen:'Last seen', tenMinuteBytes:'Data · 10 min', dayBytes:'Data · 24 hours', totalBytes:'Data · total',
};
function AdminUsers({users,query,setQuery,...controls}:{users?:User[];query:string;setQuery:(value:string)=>void} & UserControls) {
  const [filter,setFilter] = useState('all');
  const [sort,setSort] = useState<keyof typeof userSorts>('name');
  const term = query.trim().toLocaleLowerCase();
  const matches = (users ?? []).filter(u => {
    if (filter === 'suspended' && !u.disabled) return false;
    if (filter === 'connected' && (u.disabled || !u.sessions)) return false;
    if ((filter === 'playing' || filter === 'paused') && u.nowPlaying?.state !== filter) return false;
    return !term || [u.name,u.displayName,u.email,u.nowPlaying?.title,u.nowPlaying?.artist,u.usage?.ip,
      u.usage?.location,u.taste?.algorithm,...(u.taste?.artists ?? []),...(u.taste?.genres ?? [])]
      .some(field => field?.toLocaleLowerCase().includes(term));
  }).sort((a,b) => {
    const difference = sort === 'name' ? 0 : (b.usage?.[sort] ?? -1) - (a.usage?.[sort] ?? -1);
    return difference || (a.displayName || a.name).localeCompare(b.displayName || b.name);
  });
  return <section className="hub-panel admin-users" aria-labelledby="admin-users-title">
    <header>
      <h3 id="admin-users-title">Users</h3>
      {users && <span>{term || filter !== 'all' ? matches.length + ' of ' + users.length + ' shown' :
        users.length + (users.length === 1 ? ' account' : ' accounts')} · {matches.filter(u=>u.nowPlaying?.state==='playing').length} playing</span>}
    </header>
    {!users ? <p>Loading users…</p> : !users.length ? <p>No accounts yet.</p> : <>
      <div className="admin-user-tools">
        <select className="field" aria-label="Filter users" value={filter} onChange={e=>setFilter(e.target.value)}>
          <option value="all">All users</option><option value="connected">Connected</option>
          <option value="playing">Playing</option><option value="paused">Paused</option><option value="suspended">Suspended</option>
        </select>
        <select className="field" aria-label="Sort users" value={sort} onChange={e=>setSort(e.target.value as keyof typeof userSorts)}>
          {Object.entries(userSorts).map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {matches.map(user => <AdminUser key={user.id} user={user} {...controls}/>)}
      {!matches.length && <p>No matching users. <button type="button" onClick={()=>{setQuery('');setFilter('all')}}>Clear filters</button></p>}
    </>}
  </section>;
}

const pages = [
  ['Access', 'Users', 'people'], ['Access', 'Guest listening', 'guest'], ['Access', 'Security', 'lock'],
  ['Server', 'Network & limits', 'taste'], ['Server', 'Storage', 'storage'], ['Server', 'Sources', 'sources'],
  ['Server', 'YouTube', 'video'], ['Server','Spotify','video'], ['Activity', 'User logs', 'log'], ['Activity', 'Preloads', 'data'],
] as const;
type Page = typeof pages[number][1];

// Index labels locally so searching never mounts hidden panels, polls their
// endpoints or reads any credential fields.
type Setting = readonly [Page,string,string];
const settings:Setting[] = [
  ['Users','Account details','email display name last seen devices sessions disconnect'],
  ['Users','Save playlist music on jPlay','my music allow block synced devices download docker per user'],
  ['Users','Private queue limit','account quota storage'],
  ['Users','User access','sign out disconnect suspend enable sessions'],
  ['Users','Listening details','data usage location artists profiles taste'],
  ['Guest listening','Start new guests with my preloaded music','share starter quick picks'],
  ['Security','Change admin password','lock security'],
  ['Network & limits','Find and preload the shared queue automatically','background work discovery'],
  ['Network & limits','Allow guests and non-admins to save playlist music on jPlay','global server default'],
  ['Network & limits','Adaptive network speeds','pause traffic bandwidth'],
  ['Network & limits','Automatically allocate queue storage','budget cache'],
  ['Network & limits','Share discovery storage','shared cache'],
  ['Network & limits','Queue audio','compression lossless compact aac original'],
  ['Network & limits','jPlay queue cache','storage gb'],
  ['Network & limits','Guest queue limit','storage gb'],
  ['Network & limits','Default account queue limit','storage gb'],
  ['Network & limits','Saved playlist music limit','storage gb quota'],
  ['Network & limits','jPlay download slots','parallel concurrent downloads speed'],
  ['Network & limits','Upcoming songs to prepare','preload depth'],
  ['Storage','Queue storage','disk clear files cache'],
  ['Sources','Source status','catalog refresh provider availability'],
  ['Spotify','Spotify sign-in','client id playlists library oauth redirect uri'],
  ['YouTube','Google accounts','catalog account switch rate limits retry credentials'],
  ['YouTube','Public YouTube search','api key search public results'],
  ['YouTube','YouTube sign-in','google client api key credentials backup catalog'],
  ['User logs','User logs','errors history export apple checks'],
  ['Preloads','Preload activity','downloads errors history export'],
];
function AdminPanel(selection:GuestSelection){
  const [query,setQuery]=useState('');
  const [target,setTarget]=useState<Setting>();
  const content=useRef<HTMLDivElement>(null);
  const words=query.trim().toLowerCase().split(/\s+/);
  const score=(row:Setting)=>words.reduce((n,word)=>n+Number(row[1].toLowerCase().includes(word)),0);
  const results=query.trim()?settings.filter(row=>words.every(word=>row.join(' ').toLowerCase().includes(word)))
    .sort((a,b)=>score(b)-score(a)):[];
  const [page,setPage]=useState<Page>('Users');
  const [extra,setExtra]=useState(0);
  const start=pages.findIndex(([,label])=>label===page);
  const visible=pages.slice(start,start+extra+1).map(([,label])=>label);
  const next=pages[start+extra+1]?.[1];
  const snapshot = visible.some(label=>label==='Users'||label==='Guest listening'||label==='Network & limits');
  const show=(next:Page,setting?:Setting)=>{
    setQuery('');setTarget(setting);setError('');setPage(next);setExtra(0);
    if(content.current)content.current.scrollTop=0;
  };
  const search=(value:string)=>{setTarget(undefined);setQuery(value);if(content.current)content.current.scrollTop=0};
  usePageBack(()=>{if(page==='Users')return false;show('Users');return true});
  const [data,setData]=useState<Snapshot>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const latest = useRef(0);
  const fetching = useRef(false);
  const refresh = useCallback(async (force=false) => {
    if (document.hidden || !access.admin || (fetching.current && !force)) return;
    const id = generation;
    const ticket = ++latest.current;
    const current = () => ticket === latest.current && id === generation && !document.hidden;
    fetching.current = true;
    try {
      const result = await request<Snapshot>('users');
      if (current()) {
        setData(result);
        setError(previous => previous === 'Could not refresh Admin.' ? '' : previous);
      }
    } catch {
      if (current()) { setError('Could not refresh Admin.'); void check() }
    } finally {
      if (ticket === latest.current) fetching.current = false;
    }
  },[]);
  useEffect(()=>{
    if (!snapshot) return;
    // Profile changes and a resumed tab supersede any older snapshot still in flight.
    const update = () => void refresh(true);
    update();
    const timer = setInterval(() => void refresh(),5000);
    window.addEventListener('jplay-profile-saved',update);
    document.addEventListener('visibilitychange',update);
    return ()=>{
      latest.current++;
      clearInterval(timer);
      window.removeEventListener('jplay-profile-saved',update);
      document.removeEventListener('visibilitychange',update);
    };
  },[refresh,snapshot]);
  async function run(action:string,payload:Record<string,unknown>={}){
    setBusy(true);setError('');generation++;
    try{
      await request(action,payload);
      if('allowSaved' in payload || action==='saved-access')window.dispatchEvent(new Event('jplay-saved-policy'));
      if(action==='change'||action==='lock'){publish({...access,admin:false});return}
      await refresh(true);
    }catch(e){setError((e as Error).message);void check()}
    finally{setBusy(false)}
  }
  const w=data?.work;
  useEffect(()=>{
    if(!target||!content.current)return;
    const label=Array.from(content.current.querySelectorAll('label')).find(el=>el.textContent?.trim().startsWith(target[1]));
    const field=label?.querySelector<HTMLElement>('select,input')??
      content.current.querySelector<HTMLElement>(page==='Users'?'.admin-user-toggle':'h3');
    if(field){
      if(field.tagName==='H3')field.tabIndex=-1;
      field.focus({preventScroll:true});
      field.scrollIntoView?.({block:'nearest'});
    }
  },[target,page,!!w]);
  const canShare=w?.canPublishGuestStart && (selection.queue.length+selection.quick.length+selection.artists.length)>0;
  const shareStarter=(enabled:boolean)=>void run('guest-start',
    enabled ? guestOffer(selection,t=>queueAudio.sourceHint(t)) : {enabled:false});
  function select(label:string,key:'limitGb'|'savedGb'|'parallel'|'songs'|'guestGb',values:number[],unit=''){
    return <label>{label}<select className="field" disabled={busy} value={w?.[key]} onChange={e=>void run('work',{[key]:Number(e.target.value)})}>
      {values.map(n=><option key={n} value={n}>{key==='songs'&&n===10000?'All songs':n?n+unit:'Unlimited'}</option>)}
    </select></label>;
  }
  return <div className="docker-admin">
    <header className="admin-toolbar">
      <h2>Admin</h2>
      <div className="admin-search"><UserIcon kind="search"/>
        <input type="search" className="field" autoComplete="off" maxLength={80}
          aria-label={page==='Users'?'Search settings and users':page==='User logs'?'Search settings and log events':'Search admin settings'}
          placeholder={page==='Users'?'Search settings or users':page==='User logs'?'Search settings or events':'Search settings'}
          value={query} onChange={e=>search(e.target.value)} onKeyDown={e=>{
            if(e.key==='Escape'){e.preventDefault();search('')}
            if(e.key==='Enter'&&results[0]&&!e.nativeEvent.isComposing){e.preventDefault();show(results[0][0],results[0])}
          }}/>
      </div>
      <button className="push" type="button" aria-label="Lock admin mode" disabled={busy} onClick={()=>void run('lock')}>
        <UserIcon kind="lock"/>Lock
      </button>
    </header>
    <nav className="admin-index" aria-label="Admin sections">
      {['Access','Server','Activity'].map(group=><div key={group}>
        <strong>{group}</strong>
        {pages.filter(([g])=>g===group).map(([,label,icon])=>
          <button type="button" key={label} aria-current={page===label?'page':undefined} onClick={()=>show(label)}>
            <UserIcon kind={icon}/>{label}
          </button>)}
      </div>)}
    </nav>
    <select className="admin-picker field" aria-label="Admin section" value={page} onChange={e=>show(e.target.value as Page)}>
      {pages.map(([,label])=><option key={label}>{label}</option>)}
    </select>
    <div className="admin-content" ref={content} key={page}>
    <select className="field setting-directory" aria-label="All admin settings" value="" onChange={e=>{
      const setting=settings[Number(e.target.value)];
      if(e.target.value&&setting) show(setting[0],setting);
    }}>
      <option value="">All admin settings…</option>
      {settings.map(([section,name],i)=><option key={name} value={i}>{section} › {name}</option>)}
    </select>
    {query.trim()&&<div className="admin-results" aria-label="Matching settings">
      <small role="status">{results.length ? results.length+' matching setting'+(results.length===1?'':'s') : 'No matching settings'}</small>
      {results.map(row=><button key={row[1]} type="button" onClick={()=>show(row[0],row)}>
        <span>{row[1]}</span><small>{row[0]}{row[0]==='Users'?' › Details':''}</small>
      </button>)}
    </div>}
    {target&&page==='Users'&&<p className="admin-hint">Open Details for the user to find <strong>{target[1]}</strong>.</p>}
    {error&&<p role="alert">{error}</p>}
    {snapshot&&!data&&!error&&<p role="status">Loading settings…</p>}
    {visible.map(section=><div className="admin-page" key={section}>
      {section==='Users'&&<AdminUsers query={query} setQuery={search} users={data?.users} busy={busy} run={run}/>}
      {section==='User logs'&&<AdminLogs read={readUserLog} search={query} setSearch={search}/>}
      {section==='Guest listening'&&w&&<section className="hub-panel" aria-labelledby="guest-start-title">
      <h3 id="guest-start-title">Guest listening</h3>
      <label><input type="checkbox" checked={!!w.guestStart} disabled={busy || (!w.guestStart && !canShare)}
        aria-describedby="guest-start-help" onChange={e=>shareStarter(e.target.checked)}/> Start new guests with my preloaded music</label>
      <p id="guest-start-help">Share a snapshot of your queue, Quick picks and New from favorite artists.
        Anyone visiting as a guest can see the song details and play available tracks.
        Existing queues stay untouched. Your playlists, history and account details stay private.</p>
      {!w.canPublishGuestStart ? <p>Sign in to your own library to publish music for guests.</p> :
        !canShare && <p>Load music in Discover before sharing it with guests.</p>}
      {w.guestStart && <>
        <p role="status">{w.guestCount??0} songs shared. Update the snapshot to share your latest selection.</p>
        <button type="button" className="btn" disabled={busy||!canShare} onClick={()=>shareStarter(true)}>Update guest music</button>
      </>}
    </section>}
      {section==='Network & limits'&&w&&<section className="hub-panel admin-network">
      <h3>Network and storage</h3>
      <label><input type="checkbox" checked={w.enabled} disabled={busy} onChange={e=>void run('work',{enabled:e.target.checked})}/> Find and preload the shared queue automatically</label>
      {w.enabled&&!w.linked&&<p>Linked phones with automatic sync and preloading enabled can prepare their queue even when the browser is closed.</p>}
      <label><input type="checkbox" checked={!!w.allowSaved} disabled={busy} aria-describedby="saved-access-help"
        onChange={e=>void run('work',{allowSaved:e.target.checked})}/> Allow guests and non-admins to save playlist music on jPlay</label>
      <p id="saved-access-help">{w.allowSaved?'Guests and accounts using the server default can save music. Explicit blocks still apply.':'Allow individual accounts under Users → Details → Save playlist music on jPlay.'}
        {' '}Existing files stay available. Private libraries can store up to 50 GB each. Guest storage lasts for the session and is limited to 1 GB.</p>
      <label><input type="checkbox" checked={w.adaptive} disabled={busy} aria-describedby="adaptive-network-help"
        onChange={e=>void run('work',{adaptive:e.target.checked})}/> Adaptive network speeds</label>
      <p id="adaptive-network-help">{!w.adaptive?'Full speed. jPlay uses all configured download slots even when other apps are using the network.':
        !w.monitored?'No host traffic monitor is connected. jPlay runs at full speed.':
        'Pause background discovery and downloads for other traffic. Resume after five quiet seconds.'}</p>
      <p role="status">{w.waiting?'Waiting for a quiet network':w.searching?'Finding music':w.downloading?w.downloading+' downloads':'Ready'}{w.speed>0?' · '+w.speed+' Mbps link':''}</p>
      {w.autoAllocate!==undefined && <div className="admin-budget">
        <div className="admin-budget__title"><strong>Queue storage</strong>
          <span>{cacheSize(w.queueBytes??0)} of {w.limitGb} GB used</span></div>
        <progress aria-label="Queue storage used" max={w.limitGb*1024**3} value={w.queueBytes??0}/>
        <label><input type="checkbox" checked={w.autoAllocate} disabled={busy} aria-describedby="queue-budget-help"
          onChange={e=>void run('work',{autoAllocate:e.target.checked})}/> Automatically allocate queue storage</label>
        <p id="queue-budget-help">{w.autoAllocate ?
          'Split space fairly across active libraries. Paired devices count once. Smaller limits leave room for other listeners.' :
          'Libraries can use available space up to their individual limits. The server total still applies.'}
          {' '}Idle files count toward the total. See Users → Details for each account’s usage and limit.</p>
        {(w.queueBytes??0)>=w.limitGb*1024**3 && <p role="status">The queue budget is full. Existing music stays available until space opens up.</p>}
      </div>}
      <label><input type="checkbox" checked={!!w.sharedDiscovery} disabled={busy} aria-describedby="discovery-storage-help"
        onChange={e=>void run('work',{sharedDiscovery:e.target.checked})}/> Share discovery storage between guests and non-admins</label>
      <p id="discovery-storage-help">{w.sharedDiscovery?
        'The shared cache counts as one library. Listeners can reuse public songs they request. Saved music, queue order and profiles stay private.':
        'Each library has its own private cache within the server budget.'}</p>
      <div className="admin-limits">
        <label>Queue audio
          <select value={w.compression??'balanced'} disabled={busy} onChange={e=>void run('work',{compression:e.target.value})}>
            <option value="original">Keep original</option>
            <option value="lossless">Lossless · ALAC for PCM</option>
            <option value="balanced">Balanced · AAC 160 kbps</option>
            <option value="compact">Compact · AAC 128 kbps</option>
          </select>
        </label>
        {select('jPlay queue cache','limitGb',queueLimits,' GB')}
        {!w.sharedDiscovery&&<>
          {select('Guest queue limit','guestGb',queueLimits,' GB')}
          <label>Default account queue limit<select className="field" disabled={busy} value={w.personalGb??''}
            onChange={e=>void run('work',{personalGb:e.target.value?Number(e.target.value):null})}>
            <option value="">{w.autoAllocate?'Automatic share':'Use jPlay queue limit'}</option>
            {queueLimits.map(n=><option key={n} value={n}>{n} GB</option>)}
          </select></label>
        </>}
        {select('Saved playlist music limit','savedGb',[0,0.25,0.5,1,2,4,5,8,10,20,25,50,100,250,500,1000,2000,5000,10000],' GB')}
        {select('jPlay download slots','parallel',[1,2,3,4,5,6,7,8,9,10])}
        {select('Upcoming songs to prepare','songs',[1,5,10,25,50,100,150,200,300,500,1000,10000])}
      </div>
      <p>All songs prepares up to 10,000 queue tracks, starting with the next songs to play. Each library stays within its storage limit.</p>
      <p>Audio changes apply to new background downloads. AAC is lossy. Lossless preserves the audio samples. jPlay keeps the source format if the conversion saves less than 20%.</p>
      <p>{(w.savedBytes/1024**3).toFixed(2)} GB saved. Lowering a limit keeps existing files. A full queue pauses new downloads until a song is removed or a played or skipped song can make room.</p>
    </section>}
      {section==='Storage'&&<DockerStorage/>}
      {section==='Sources'&&<AdminSources/>}
      {section==='Preloads'&&<PreloadActivity/>}
      {section==='Spotify'&&<SpotifyAdmin/>}
      {section==='YouTube'&&(window.isSecureContext ? <DockerYouTubeAdmin panel/> :
      <section className="hub-panel"><h3>YouTube sign-in</h3><p>Open jPlay over HTTPS to manage sign-in.</p></section>)}
      {section==='Security'&&<form className="hub-panel admin-security" onSubmit={e=>{
      e.preventDefault();const form=e.currentTarget,fields=new FormData(form);
      if(fields.get('password')!==fields.get('confirmation')){setError('Passwords must match.');return}
      form.reset();void run('change',{current:fields.get('current'),password:fields.get('password')});
    }}>
      <h3>Change admin password</h3>
      <p>Use at least 12 characters. Saving locks Admin on all sessions, including this one.</p>
      <label>Current admin password<input type="password" autoComplete="current-password" name="current" required/></label>
      <label>New admin password<input type="password" autoComplete="new-password" name="password" minLength={12} maxLength={256} required/></label>
      <label>Confirm new password<input type="password" autoComplete="new-password" name="confirmation" required/></label>
      <button type="submit" disabled={busy}>Change password</button>
    </form>}
    </div>)}
    {!query&&next&&<NextPage cursor={next} scrollOnly disabled={busy} load={()=>setExtra(n=>n+1)}>Continue to {next}</NextPage>}
    </div>
  </div>;
}
