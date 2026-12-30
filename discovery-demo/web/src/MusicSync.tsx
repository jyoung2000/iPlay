import { useEffect, useRef, useState } from 'react';
import { api, type Settings } from './api';
import { allAlgorithms } from './engine/algorithms';
import { useAlgorithmLabel } from './useAlgorithms';
import { importPauses, listeningTargets, type ListeningSource } from './engine/listening-targets';
import { dl, hubRequest } from './engine/downloads';
import { phoneHistory, watchChange } from './engine/youtube-watch';
import { providerLabel } from './engine/source-labels';
import { NextPage } from './NextPage';
import './music-sync.css';

export function ListeningChoices({settings,save,onChanged,activeOnly=false}:{settings:Settings|null;save:(patch:Partial<Settings>)=>void;onChanged?:()=>void;activeOnly?:boolean}){
  const choices=allAlgorithms(settings?.algorithms??[]);
  const label=useAlgorithmLabel();
  const active=choices.find(a=>a.id===settings?.active_algorithm)??choices[0]!;
  const targets=listeningTargets(settings?.listening_targets);
  const pauses=importPauses(settings?.import_pauses);
  const [confirm,setConfirm]=useState<ListeningSource>();
  const [includeLists,setIncludeLists]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const remove=async(source:ListeningSource)=>{
    setBusy(true);
    setMessage('');
    let removed=false;
    try{
      const shell=window.AirwaveNative;
      const link=(shell?.docker||shell?.desktopHub||shell?.hubAvailable?.()) ?
        await hubRequest<{connected:boolean;library:string}>('info') : undefined;
      const sync=async()=>{
        const status=await api.hubSync();
        if(status.queuePending||status.conflicts.length)throw Error('Sync pending');
      };
      if(link?.connected){
        await sync();
        const current=await hubRequest<{connected:boolean;library:string}>('info');
        if(!current.connected||current.library!==link.library)throw Error('Library changed');
      }
      const result=await api.removeImports(source,includeLists);
      removed=true;
      setConfirm(undefined);
      save({listening_targets:result.listening_targets,import_pauses:result.import_pauses});
      onChanged?.();
      if(link?.connected)await sync();
      setMessage(`Removed ${result.signals} listening records and ${result.playlists} playlists. Imports are paused for the removed data.`);
    }catch{
      setMessage(removed?'Removed on this device. Check Library sync to finish updating other devices.':
        'Could not remove data. Check your connection and resolve any library sync conflicts first.');
    }finally{setBusy(false)}
  };
  return <section className="music-sync">
    <h3>{activeOnly?'Listening sources for '+label(active):'Listening sources by algorithm'}</h3>
    <p>{activeOnly?'Uncheck a service to stop using it for this preset. Removing its data affects every preset.':'Turn off a source to keep its data without using it for recommendations. Changes apply to all linked accounts on that platform in this jPlay library.'}</p>
    {(['spotify','youtube'] as const).map(source=>{
      const selected=targets[source];
      const name=source==='spotify'?'Spotify':'YouTube & YouTube Music';
      const applied=choices.filter(a=>!selected||selected.includes(a.id));
      const update=(ids?:string[])=>{
        void Promise.resolve(save({listening_targets:{...targets,[source]:ids}})).then(()=>onChanged?.(),()=>setMessage('Could not save listening sources.'));
      };
      const toggle=(id:string,enabled:boolean)=>update(enabled?[...(selected??[]),id]:
        (selected??choices.map(a=>a.id)).filter(key=>key!==id));
      return <fieldset key={source} disabled={!settings||busy}>
        <legend>{name}</legend>
        {activeOnly?<label><input type="checkbox" checked={applied.includes(active)}
          onChange={e=>toggle(active.id,e.target.checked)}/>Use {name} for {label(active)}</label>:<>
        <label><input type="checkbox" checked={selected?.length!==0}
          onChange={e=>update(e.target.checked?undefined:[])}/>Use {name} for recommendations</label>
        <label><input type="checkbox" checked={!selected}
          onChange={e=>update(e.target.checked?undefined:[settings?.active_algorithm??choices[0]!.id])}/>All algorithms</label>
        {(selected||choices.length>1)&&choices.map(a=><label key={a.id}><input type="checkbox" checked={applied.includes(a)}
          onChange={e=>toggle(a.id,e.target.checked)}/>{label(a)}</label>)}
        </>}
        <p className="note">{applied.length?'Used by '+applied.map(a=>a.name).join(', '):'No presets use this source.'}</p>
        {pauses[source]&&<div className="source-removal">
          <p>{pauses[source]==='all'?'All imports paused.':'History and like imports paused. Playlist sync stays on.'}</p>
          <button type="button" className="push" onClick={()=>{
            const next={...pauses};
            delete next[source];
            save({import_pauses:next});
            setMessage('');
          }}>Resume {name} imports</button>
        </div>}
        {confirm===source?<div className="source-removal" role="group" aria-label={'Remove '+name+' data'}>
          <p>Remove {name} history and likes from this jPlay library on all synced devices? This also turns off recommendations from this source and pauses new imports of the removed data.</p>
          <label><input type="checkbox" checked={includeLists} onChange={e=>setIncludeLists(e.target.checked)}/>Also remove imported playlists</label>
          <p>{includeLists?'Imported playlists and your edits to them will be removed.':'All playlist copies stay, including liked songs saved as a playlist.'} Your jPlay activity, personal playlists, downloads and original {name} account stay intact.</p>
          <div className="source-actions">
            <button type="button" className="push" onClick={()=>setConfirm(undefined)}>Cancel</button>
            <button type="button" className="push" onClick={()=>void remove(source)}>{busy?'Removing…':'Confirm removal'}</button>
          </div>
        </div>:<button type="button" className="push" onClick={()=>{
          setMessage('');setIncludeLists(false);setConfirm(source);
        }}>Remove {name} data…</button>}
      </fieldset>;
    })}
    {message&&<p role="status">{message}</p>}
  </section>;
}

export function PhoneListening(){
  const [library,setLibrary]=useState('');
  const [status,setStatus]=useState<{sources?:string[];granted:boolean}>();
  const [issue,setIssue]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    if(!phoneHistory())return;
    let live=true;
    const refresh=async()=>{
      try{
        const info=await hubRequest<{connected:boolean;library:string}>('info');
        if(!info.connected||!info.library)throw Error();
        const next=await dl.musicListens(info.library,'status');
        if(live){setStatus(next);setLibrary(info.library);setIssue('')}
      }catch{if(live){setStatus(undefined);setLibrary('');setIssue('Connect your library and enable automatic sync in Profile.')}}
    };
    void refresh();
    window.addEventListener('focus',refresh);
    return ()=>{live=false;window.removeEventListener('focus',refresh)};
  },[]);
  if(!phoneHistory())return null;
  const toggle=async(source:string,on:boolean)=>{
    setBusy(true);
    try{
      const state=await dl.musicListens(library,on?'enable':'disable',undefined,source);
      if(state.sources?.length)localStorage.setItem('jplay.ytm.phone',library);
      else localStorage.removeItem('jplay.ytm.phone');
      window.dispatchEvent(new Event(watchChange));
      setStatus(state);setIssue('');
    }catch{setIssue('Check your connection and Android notification access.')}
    finally{setBusy(false)}
  };
  return <section className="music-sync">
    <h3>Live listening on this phone</h3>
    <p>With Android notification access, jPlay reads media sessions from the apps you choose. After 30 seconds it syncs the title, artist and play time to this library, even in the background. This includes every account on this phone. YouTube can include videos. Turning an app off drops its pending plays.</p>
    {['spotify','ytmusic','youtube'].map(key=>
      <label key={key}><input type="checkbox" disabled={busy||!library} checked={!!status?.sources?.includes(key)}
        onChange={event=>void toggle(key,event.target.checked)}/>{providerLabel(key)}</label>)}
    {!!status?.sources?.length&&!status.granted&&<button className="push" type="button"
      onClick={()=>void toggle(status.sources![0]!,true)}>Allow Android notification access</button>}
    {issue&&<p role="status">{issue}</p>}
  </section>;
}

export function SpotifyAdmin(){
  const [client,setClient]=useState('');
  const [original,setOriginal]=useState<string>();
  const [note,setNote]=useState('');
  const update=async(clientId?:string)=>{
    try{
      const result=await hubRequest<{clientId:string}>('admin',{action:'spotify',clientId});
      setOriginal(result.clientId);setClient(result.clientId);setNote(clientId===undefined?'':'Saved.');
    }catch{setNote('Could not read or save the Spotify client ID.')}
  };
  useEffect(()=>{void update()},[]);
  return <section className="hub-panel music-sync"><h3>Spotify sign-in</h3>
    <p>Register a Web API app with Spotify and add this exact redirect URI.</p>
    <code>{location.origin}/hub/spotify/return</code>
    <label>Spotify client ID<input className="field" autoComplete="off" value={client} maxLength={32}
      onChange={e=>setClient(e.target.value.trim())}/></label>
    <p>Use the public client ID only. Replacing or clearing it disconnects every Spotify library.</p>
    <button type="button" className="push" disabled={original===undefined||client===original||!!client&&!/^[a-zA-Z0-9]{32}$/.test(client)}
      onClick={()=>{if(!original||confirm('Disconnect all Spotify libraries?'))void update(client)}}>Save Spotify settings</button>
    <p role="status">{note}</p>
  </section>;
}

type Link={profiles?:string[];enabled:boolean;connected?:boolean;managed?:boolean;connectionId?:string;ids?:string[];mirror?:boolean;checked?:number;retrying?:boolean};
type List={id:string;name:string;count:number};
type Page={playlists:List[];next:number|null};
export function SpotifyImport({onImported}:{onImported?:()=>void}){
  const [open,setOpen]=useState(false);
  const [profile,select]=useState('');
  const shell=window.AirwaveNative;
  if(!shell?.docker&&!shell?.desktopHub&&!shell?.hubAvailable?.())return null;
  return <section className="music-sync">
    <h3>Spotify</h3>
    <p>Import Liked Songs and your playlists, or keep linked copies up to date through Docker. For live listening, enable Spotify on your linked Android phone.</p>
    <button type="button" className="push" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'Close Spotify':'Import from Spotify'}</button>
    {open&&<SpotifyPanel key={profile} profile={profile} select={select} onImported={onImported}/>}
  </section>;
}

function SpotifyPanel({onImported,profile,select}:{onImported?:()=>void;profile:string;select:(value:string)=>void}){
  const [label,setLabel]=useState('');
  const scope=profile?{profile}:{};
  const [library,setLibrary]=useState('');
  const [link,setLink]=useState<Link>();
  const [issue,setIssue]=useState('');
  const [busy,setBusy]=useState(false);
  const [selected,setSelected]=useState<string[]>([]);
  const [page,setPage]=useState<Page>();
  const [waiting,setWaiting]=useState(false);
  const grant=useRef<string|undefined>(undefined);
  const checked=useRef<number|undefined>(undefined);
  const notify=useRef(onImported);
  notify.current=onImported;
  const pending=useRef(false);
  const popup=useRef<Window|null>(null);
  useEffect(()=>{
    let live=true;
    const refresh=async()=>{
      if(document.hidden||pending.current)return;
      try{
        const info=await hubRequest<{connected:boolean;library:string;viewer?:boolean}>('info');
        if(!info.connected||!info.library||info.viewer)throw Error();
        const next=await hubRequest<Link>('spotify',{action:'status',library:info.library,...scope});
        if(!live||pending.current)return;
        if(next.connectionId!==grant.current){
          grant.current=next.connectionId;setSelected(next.ids??[]);setPage(undefined);
          setWaiting(false);popup.current?.close();setIssue('');
        }
        if(next.checked&&checked.current!==undefined&&next.checked!==checked.current)notify.current?.();
        checked.current=next.checked??0;
        setLink(next);setLibrary(info.library);
      }catch{if(live){setIssue('Sign in to your personal jPlay account on an updated HTTPS server.');setLink(undefined)}}
    };
    void refresh();
    const timer=setInterval(refresh,waiting?2500:15000);
    window.addEventListener('focus',refresh);
    return ()=>{live=false;clearInterval(timer);window.removeEventListener('focus',refresh)};
  },[waiting]);
  async function run(action:string,params:Record<string,unknown>={},selectAll=false){
    if(pending.current)return;
    pending.current=true;setBusy(true);setIssue('');
    const docker=window.AirwaveNative?.docker;
    if(action==='connect'&&docker){
      popup.current=window.open('about:blank','_blank');
      if(popup.current)popup.current.opener=null;
    }
    try{
      const request={action,library,...scope,connectionId:grant.current,...params};
      const result=await hubRequest<Link&Page&{url?:string}>('spotify',request);
      if(action==='connect'){
        if(docker){
          const url=new URL(result.url??'');
          if(!popup.current||url.origin!==location.origin||url.pathname!=='/hub/spotify/launch'||url.username||url.password||
            !/^\?ticket=[\w-]{43}$/.test(url.search))throw Error();
          popup.current.location.replace(url.href);
        }
        setWaiting(true);
      }else if(action==='library'){
        const lists=new Map([...(page?.playlists??[]),...result.playlists].map(p=>[p.id,p]));
        const eligible=()=>[...lists.values()].filter(p=>p.count<=500);
        let next=result.next;
        const seen=new Set<number>();
        while(selectAll && next!=null && eligible().length<49){
          if(seen.has(next)||seen.size>=30)throw Error('Invalid playlist page');
          seen.add(next);
          const more=await hubRequest<Page>('spotify',{...request,offset:next});
          for(const list of more.playlists)lists.set(list.id,list);
          next=more.next;
        }
        setPage({next,playlists:[...lists.values()]});
        if(selectAll)setSelected(['saved',...eligible().slice(0,49).map(p=>p.id)]);
      }else{
        setLink(result);
        if(action==='disconnect'){grant.current=undefined;setPage(undefined);setSelected([]);setWaiting(false)}
      }
    }catch{popup.current?.close();setIssue('Spotify request failed. Check your connection, popup permissions and access, then retry.')}
    finally{pending.current=false;setBusy(false)}
  }
  return <div>
    {issue&&<p role="alert">{issue}</p>}
    {!link&&!issue&&<p role="status">Checking Spotify…</p>}
    {link?.enabled&&link.profiles&&<fieldset disabled={busy||waiting}>
      <legend>Spotify accounts</legend>
      <p>Choose an account to manage its playlists. Other accounts keep syncing.</p>
      <div className="ytm-row">
        {[...new Set(['',...link.profiles,profile])].map(name=><button key={name} type="button"
          className="push" aria-pressed={name===profile} disabled={name===profile}
          onClick={()=>select(name)}>{name||'Main Spotify'}</button>)}
      </div>
      <label>New Spotify account label<input className="field" value={label} maxLength={40}
        placeholder="e.g. Work" onChange={e=>setLabel(e.target.value)}/></label>
      <button className="push" type="button"
        disabled={!label.trim()||[...link.profiles,profile,'Main Spotify'].some(n=>n.toLowerCase()===label.trim().toLowerCase())}
        onClick={()=>select(label.trim())}>Add Spotify account</button>
    </fieldset>}
    {waiting&&<button type="button" className="ytm-text" onClick={()=>{popup.current?.close();setWaiting(false)}}>Cancel Spotify sign-in</button>}
    {link?.managed?<p>Manage Spotify on the connecting device or sign in as the library owner.</p>:
      link&&!link.enabled?<p>Set up Spotify sign-in under Admin → Spotify.</p>:
      link&&!link.connected?<button className="push" type="button" disabled={busy} onClick={()=>void run('connect')}>{waiting?'Retry Spotify sign-in':'Connect Spotify'}</button>:null}
    {link?.connected&&<fieldset disabled={busy}>
      <legend>Choose your music</legend>
      <div className="ytm-row">
        <button type="button" className="push" onClick={()=>{
          if(page && page.next==null)setSelected(['saved',...page.playlists.filter(p=>p.count<=500).slice(0,49).map(p=>p.id)]);
          else void run('library',page?{offset:page.next}:{},true);
        }}>Select all available</button>
        <span role="status">{selected.length} selected</span>
      </div>
      <p>Select all includes Liked Songs and up to 49 playlists with 500 tracks or fewer.</p>
      <p>Up to 50 lists, 500 tracks per list and the latest 500 likes. A one-time import keeps local edits. Sync replaces linked copies, including local edits. Docker checks each selection about every five minutes. Larger selections take longer.</p>
      <div className="music-lists">
        {[{id:'saved',name:'Liked Songs',count:0},...(page?.playlists??[])].map(list=>
          <label key={list.id}><input type="checkbox" disabled={list.count>500||(!selected.includes(list.id)&&selected.length>=50)}
            checked={selected.includes(list.id)} onChange={e=>setSelected(e.target.checked?[...selected,list.id]:selected.filter(id=>id!==list.id))}/>
            {list.name}{list.id!=='saved'&&' ('+list.count+')'}</label>)}
        {!page?<button className="push" type="button" onClick={()=>void run('library')}>Choose playlists</button>:
          page.next!=null&&<NextPage cursor={page.next} disabled={busy} load={()=>void run('library',{offset:page.next})}>More playlists</NextPage>}
      </div>
      <div className="ytm-row">
        <button type="button" className="push" disabled={!selected.length||!!link.ids?.length} onClick={()=>void run('save',{ids:selected})}>Import once</button>
        <button type="button" className="push" disabled={!selected.length} onClick={()=>void run('save',{ids:selected,mirror:true})}>{link.ids?.length?'Replace sync selection':'Sync selection'}</button>
        <button type="button" className="ytm-text" onClick={()=>setSelected([])}>Clear selection</button>
      </div>
      <p role="status">{link.retrying?'Sync paused. Check playlist access and size. Docker will retry automatically.':
        link.ids?.length?(link.mirror?'Syncing ':'Importing ')+link.ids.length+' lists.':'No active sync.'}
        {link.checked?' Last checked '+new Date(link.checked).toLocaleString():''}</p>
      <div className="ytm-row">
        {!!link.ids?.length&&<>
          <button className="push" type="button" disabled={link.retrying} onClick={()=>void run('now')}>Sync now</button>
          <button className="ytm-text" type="button" onClick={()=>void run('stop')}>Stop sync</button>
        </>}
        <button type="button" className="ytm-text" onClick={()=>void run('disconnect')}>Disconnect Spotify</button>
      </div>
    </fieldset>}
  </div>;
}
