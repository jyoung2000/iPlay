import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { hubRequest } from './engine/downloads';
import { RefreshGlyph } from './icons';
import './docker-storage.css';

type Location = {
  ok:true; active:string; path:string; parent:string|null; pending?:string|null; hostPath:string;
  incomplete?:number; pendingUnavailable?:boolean;
  folders:{name:string;path:string}[]; total:number; free:number; used:number; queueBytes:number;
};
type Request = {op:'list';path?:string} | {op:'mkdir';path:string;name:string} | {op:'select';path:string};
const size = (bytes:number) => {
  if (!Number.isFinite(bytes) || bytes<0) return 'Unknown';
  const power = Math.min(4,Math.max(0,Math.floor(Math.log2(bytes || 1)/10)));
  return Number((bytes/1024**power).toFixed(2))+' '+['B','KB','MB','GB','TB'][power];
};
function Folder({add=false}:{add?:boolean}) {
  return <svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round">
    <path d="M2 7V5a1.5 1.5 0 0 1 1.5-1.5H9l2.5 3h9A1.5 1.5 0 0 1 22 8v10.5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7Z" fill="currentColor" fillOpacity=".13"/>
    {add && <path d="M9 13.5h6m-3-3v6"/>}
  </svg>;
}
function validFolder(name:string) {
  return !!name && !name.startsWith('.') && !name.endsWith('.') && !/[\\/\x00-\x1f\x7f]/.test(name) && Array.from(name).length<=96;
}

/** Admin gate is owned by DockerAdmin. All paths and available mounts come
 * from the authenticated server, never the browser's local file picker. */
export function DockerStorage() {
  const id=useId();
  const [data,setData]=useState<Location>();
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [filter,setFilter]=useState('');
  const [name,setName]=useState('');
  const [mode,setMode]=useState<'browse'|'create'|'confirm'>('browse');
  const run=useRef(0);
  const list=useRef<HTMLDivElement>(null);
  const request=useCallback(async (payload:Request)=>{
    const turn=++run.current;
    setBusy(true);setError('');setNotice('');
    try {
      const response=await hubRequest<Location>('storage',payload);
      if (turn!==run.current) return;
      if (!response?.ok || !Array.isArray(response.folders) || !response.path || !response.active) {
        throw Error('Could not read the storage location. Refresh to try again.');
      }
      setData(response);
      setMode('browse');setName('');setFilter('');
      if(list.current)list.current.scrollTop=0;
      if(payload.op==='mkdir')setNotice('Created '+payload.name+'.');
      if(payload.op==='select'){
        setOpen(false);
        setNotice(response.pending ? 'Location saved.' : 'The active location is unchanged.');
      }
    } catch(e){
      if(turn===run.current)setError(e instanceof Error && e.message ? e.message : 'Storage is unavailable. Refresh to try again.');
    } finally { if(turn===run.current)setBusy(false); }
  },[]);
  useEffect(()=>{void request({op:'list'});return ()=>{run.current++}},[request]);
  const browse=(path:string)=>void request({op:'list',path});
  const reset=()=>{setMode('browse');setFilter('');setName('');setError('');setNotice('')};
  const path=data?.path??'/';
  const crumbs=path.split('/').filter(Boolean);
  const folders=data?.folders.filter(f=>f.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()))??[];
  const pending=data?.pending && data.pending!==data.active ? data.pending : null;
  const destination=pending??data?.active;
  const root=path==='/';
  const trimmed=name.trim();
  const invalid=!!name && !validFolder(trimmed);
  const canCreate=validFolder(trimmed) && !data?.folders.some(f=>f.name===trimmed);
  const close=()=>{reset();setOpen(false)};
  return <section className="hub-panel docker-storage" aria-labelledby={id} aria-busy={busy}>
    <div className="ds-heading">
      <h3 id={id}>Queue storage</h3>
      <button type="button" className="ds-refresh" aria-label="Refresh storage" title="Refresh storage" disabled={busy}
        onClick={()=>void request(open && data?{op:'list',path}:{op:'list'})}><RefreshGlyph size={17}/></button>
    </div>
    {data && <>
      <div className="ds-summary">
        <Folder/>
        <div><strong>{data.hostPath || data.active}</strong><small>Active folder · {size(data.queueBytes)} in the queue</small></div>
        <button type="button" disabled={busy} aria-expanded={open} aria-controls={id+'-browser'}
          onClick={()=>{if(open){close();return}reset();setOpen(true);if(path!==data.active)browse(data.active)}}>
          {open?'Close picker':'Choose folder'}
        </button>
      </div>
      {pending && <div className="ds-pending">
        <div><strong>{data.pendingUnavailable?'Folder unavailable':'After restart'}</strong> <span>{pending}</span>
          <small>{data.pendingUnavailable?'The active folder is still in use. Restore write access or choose another location.':
            'Restart the jPlay container to use this folder.'}</small></div>
        <button type="button" disabled={busy} onClick={()=>void request({op:'select',path:data.active})}>Undo change</button>
      </div>}
      {!!data.incomplete && data.incomplete>0 && <p role="alert">{data.incomplete===1?'One cache is':data.incomplete+' caches are'} still in the previous location. Check that both folders are mounted and writable before restarting.</p>}
      <div id={id+'-browser'} hidden={!open}>
        {open && <div className="ds-browser" onKeyDown={e=>{
          if (e.key==='Escape' && !busy) {e.preventDefault();if(mode!=='browse'||filter)reset();else close()}
        }}>
          <nav aria-label="Folder path" className="ds-crumbs">
            <button type="button" disabled={busy||root} onClick={()=>browse('/')}>Locations</button>
            {crumbs.map((part,i)=><span key={i}><span aria-hidden="true">/</span>
              <button type="button" disabled={busy||i===crumbs.length-1} aria-current={i===crumbs.length-1?'location':undefined}
                onClick={()=>browse('/'+crumbs.slice(0,i+1).join('/'))}>{part}</button></span>)}
          </nav>
          <div className="ds-tools">
            {data.parent && <button type="button" disabled={busy} onClick={()=>browse(data.parent!)} aria-label="Up one folder" title="Up one folder">
              <svg width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21V4M4 12l8-8 8 8"/></svg>
            </button>}
            <input type="search" value={filter} disabled={busy} aria-label="Filter folders" placeholder="Filter folders" onChange={e=>setFilter(e.target.value)}/>
            {!root && <button type="button" disabled={busy} onClick={()=>{reset();setMode('create')}}><Folder add/> New folder</button>}
          </div>
          {mode==='create' && <form className="ds-form" onSubmit={e=>{
            e.preventDefault();if(canCreate&&!busy)void request({op:'mkdir',path,name:trimmed});
          }}>
            <input type="text" aria-label="Folder name" aria-invalid={invalid} placeholder="Folder name" maxLength={96} autoFocus
              value={name} disabled={busy} onChange={e=>setName(e.target.value)}/>
            <button type="button" onClick={reset} disabled={busy}>Cancel</button>
            <button type="submit" className="btn btn--primary" disabled={busy||!canCreate}>Create</button>
            {invalid && <small>Use a folder name without slashes or a leading or trailing dot.</small>}
            {!invalid && trimmed && !canCreate && <small>This folder already exists.</small>}
          </form>}
          <div className="ds-list" ref={list} role="group" aria-label="Server folders">
            {folders.map(folder=><button type="button" key={folder.path} disabled={busy}
              onClick={()=>browse(folder.path)} aria-label={'Open '+folder.name}>
              <Folder/><span>{folder.name}</span>
              {folder.path===data.active?<small>Active</small>:folder.path===pending?<small>After restart</small>:null}
              <span aria-hidden="true">›</span>
            </button>)}
            {!folders.length && <p>{filter?'No matching folders.':root?'No storage locations are mounted.':'No subfolders.'}</p>}
          </div>
          {!root && <div className="ds-destination">
            <div><small>{mode==='confirm'?'Use after restart':'Selected folder'}</small><strong>{path}</strong></div>
            {mode==='confirm'?<>
              <button type="button" disabled={busy} onClick={reset}>Cancel</button>
              <button type="button" className="btn btn--primary" disabled={busy} onClick={()=>void request({op:'select',path})}>Save location</button>
            </>:<button type="button" className="btn btn--primary" disabled={busy||mode==='create'||path===destination}
              onClick={()=>{setError('');setNotice('');setMode('confirm')}}>{path===destination?(pending?'Saved':'Active folder'):'Use this folder'}</button>}
          </div>}
        </div>}
      </div>
      {data.total>0 && <div className="ds-capacity">
        <div><span>Active drive</span><strong>{size(data.free)} free of {size(data.total)}</strong></div>
        <meter aria-label="Disk space used" min={0} max={data.total} value={data.used} aria-valuetext={size(data.used)+' used'}/>
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    <div role="status" className="ds-status">{busy?'Updating storage…':notice}</div>
  </section>;
}
