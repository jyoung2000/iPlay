import { useEffect, useState, useSyncExternalStore } from 'react';
import { hubRequest } from './engine/downloads';
import './docker-admin.css';

type Access = {admin:boolean;configured:boolean};
type User = {id:string;name:string;email?:string;disabled:number;sessions:number};
type Work = {enabled:boolean;linked:boolean;adaptive:boolean;waiting:boolean;monitored:boolean;speed:number;downloading:number;searching:boolean;limitGb:number;savedGb:number;savedBytes:number;parallel:number;songs:number};
type Snapshot = {users:User[];work:Work};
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

export function DockerAdmin(){
  const [data,setData]=useState<Snapshot>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    let live=true;
    const update=async()=>{
      if(document.hidden)return;
      const id=generation;
      try{const result=await request<Snapshot>('users');if(live&&id===generation)setData(result)}
      catch{if(live){setError('Could not refresh Admin.');void check()}}
    };
    void update();
    const timer=setInterval(()=>void update(),10000);
    return ()=>{live=false;clearInterval(timer)};
  },[]);
  async function run(action:string,payload:Record<string,unknown>={}){
    setBusy(true);setError('');generation++;
    try{
      await request(action,payload);
      if(action==='change'||action==='lock'){publish({...access,admin:false});return}
      setData(await request<Snapshot>('users'));
    }catch(e){setError((e as Error).message);void check()}
    finally{setBusy(false)}
  }
  const w=data?.work;
  function select(label:string,key:'limitGb'|'savedGb'|'parallel'|'songs',values:number[],unit=''){
    return <label>{label}<select className="field" disabled={busy} value={w?.[key]} onChange={e=>void run('work',{[key]:Number(e.target.value)})}>
      {values.map(n=><option key={n} value={n}>{n?n+unit:'Unlimited'}</option>)}
    </select></label>;
  }
  return <div className="docker-admin">
    <header><h2>Admin</h2><button className="push" onClick={()=>void run('lock')}>Lock admin mode</button></header>
    {error&&<p role="alert">{error}</p>}
    {w&&<section className="hub-panel">
      <h3>Network and storage</h3>
      <label><input type="checkbox" checked={w.enabled} disabled={busy} onChange={e=>void run('work',{enabled:e.target.checked})}/> Find and preload the shared queue automatically</label>
      {w.enabled&&!w.linked&&<p>Waiting for a shared Android queue. Guests and accounts preload their own music while jPlay is open.</p>}
      <label><input type="checkbox" checked={w.adaptive} disabled={busy} aria-describedby="adaptive-network-help"
        onChange={e=>void run('work',{adaptive:e.target.checked})}/> Adaptive network speeds</label>
      <p id="adaptive-network-help">{!w.adaptive?'Full speed. Docker uses all configured download slots even when other apps are using the network.':
        !w.monitored?'No host traffic monitor is connected. Docker runs at full speed.':
        'Pause background discovery and downloads for other traffic. Resume after five quiet seconds.'}</p>
      <p role="status">{w.waiting?'Waiting for a quiet network':w.searching?'Finding music':w.downloading?w.downloading+' downloads':'Ready'}{w.speed>0?' · '+w.speed+' Mbps link':''}</p>
      <div className="admin-limits">
        {select('Docker queue cache','limitGb',[0.25,0.5,1,2,4,6,8,10,12,16,20],' GB')}
        {select('Saved playlist music limit','savedGb',[0,0.25,0.5,1,2,4,5,8,10,20,25,50,100,250,500,1000,2000,5000,10000],' GB')}
        {select('Docker download slots','parallel',[1,2,3,4,5,6,7,8,9,10])}
        {select('Upcoming songs to prepare','songs',[1,5,10,25,50,100,150,200,300,500])}
      </div>
      <p>{(w.savedBytes/1024**3).toFixed(2)} GB saved. Lowering a limit keeps existing playlist files. The queue cache is for the shared library. Each private session has a separate 1 GB cache.</p>
    </section>}
    <section className="hub-panel"><h3>Users</h3>
      {data?.users.length===0&&<p>No accounts yet.</p>}
      {data?.users.map(u=><div className="admin-row" key={u.id}>
        <div><strong>{u.name}</strong><small>{u.email||'No email'} · {u.disabled?'Suspended':u.sessions+' connected'}</small></div>
        <div>{!u.disabled&&<button disabled={busy} onClick={()=>{if(confirm('Sign out all sessions for '+u.name+'?'))void run('disconnect',{id:u.id})}}>Sign out all</button>}
        <button disabled={busy} onClick={()=>{if(u.disabled||confirm('Suspend '+u.name+' and sign out all sessions?'))void run(u.disabled?'enable':'suspend',{id:u.id})}}>{u.disabled?'Enable':'Suspend'}</button></div>
      </div>)}
    </section>
    <form className="hub-panel" onSubmit={e=>{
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
    </form>
  </div>;
}
