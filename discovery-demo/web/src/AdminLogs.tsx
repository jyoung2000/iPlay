import { useEffect, useRef, useState } from 'react';
import { saveJsonFile } from './engine/save-json';

type LogEntry = {
  id: number;
  at: number;
  scope: string;
  source: 'web' | 'android' | 'windows' | 'server';
  event: string;
};
type LogScope = {scope:string; name:string};
export type UserLogPage = {admin:true; events:LogEntry[]; more:boolean; scopes?:LogScope[]};
type ReadLogs = (query:Record<string,unknown>) => Promise<UserLogPage>;
const sourceNames = {web:'Web', android:'Android', windows:'Windows', server:'Server'};
const label = ({scope,name}:LogScope) => scope === name ? scope : name + ' · ' + scope;

// Display names stay in the admin view. Build the downloaded file from the
// fixed event fields only, even if the server adds private fields in future.
async function exportLogs(read:ReadLogs, filters:Record<string,unknown>, current:()=>boolean) {
  const rows = [];
  let before: number | undefined;
  do {
    const page = await read({...filters, history:true, before});
    if (!current()) return;
    for (const {at,scope,source,event} of page.events) {
      rows.push({at:new Date(at).toISOString(),scope,source,event});
    }
    if (!page.more) break;
    const next = page.events.at(-1)?.id;
    if (!next || next >= (before ?? Infinity) || rows.length >= 100000) throw Error('Incomplete export');
    before = next;
  } while (true);
  await saveJsonFile('jPlay-user-logs.json',JSON.stringify({events:rows},null,2));
  return rows.length;
}

export function AdminLogs({read}:{read:ReadLogs}) {
  const [scope,setScope] = useState('');
  const [search,setSearch] = useState('');
  const [minutes,setMinutes] = useState(1440);
  const [scopes,setScopes] = useState<LogScope[]>([]);
  const [page,setPage] = useState<UserLogPage>();
  const [paused,setPaused] = useState(false);
  const [revision,setRevision] = useState(0);
  const [history,setHistory] = useState<number[]>([]);
  const [error,setError] = useState(false);
  const [exporting,setExporting] = useState(false);
  const [message,setMessage] = useState('');
  const [visible,setVisible] = useState(!document.hidden);
  const active = useRef(false);
  const before = history.at(-1);
  const live = !before && !paused && !exporting;
  useEffect(() => {
    active.current = true;
    const update = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange',update);
    return () => {
      active.current = false;
      document.removeEventListener('visibilitychange',update);
    };
  },[]);

  useEffect(() => {
    // Pause holds the exact snapshot on screen. Navigation and a manual
    // refresh clear it before requesting a single replacement page.
    if (!visible || exporting || (!live && page)) return;
    let listening = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (!listening || document.hidden) return;
      try {
        const result = await read({scope,minutes,search:search.trim(),before});
        if (!listening || document.hidden) return;
        if (!Array.isArray(result.events)) throw Error('Invalid user log');
        if (result.scopes) setScopes(result.scopes);
        setPage(result);
        setError(false);
      } catch {
        if (listening) setError(true);
      } finally {
        if (listening && live && !document.hidden) timer = setTimeout(load,5000);
      }
    }
    if (search) timer = setTimeout(load,300);
    else void load();
    return () => { listening = false; clearTimeout(timer); };
  },[read,scope,minutes,search,before,revision,visible,live,exporting]);

  function changePage(next:number[]) {
    setPage(undefined);
    setHistory(next);
    setError(false);
    setMessage('');
  }
  async function download() {
    if (exporting) return;
    setExporting(true);
    setMessage('');
    try {
      const count = await exportLogs(read,{scope,minutes,search:search.trim()},()=>active.current && !document.hidden);
      if (active.current && count !== undefined) setMessage('Exported ' + count + (count===1?' event.':' events.'));
    } catch {
      if (active.current) setMessage('Could not export the full log. Try again.');
    } finally {
      if (active.current) setExporting(false);
    }
  }

  if (!visible) return null;
  const names = new Map(scopes.map(s => [s.scope,s.name]));
  const entries = page?.events ?? [];
  const state = error ? 'Unavailable' : exporting ? 'Exporting' : before ? 'History' : paused ? 'Paused' : page ? 'Live' : 'Loading';
  return <section className="hub-panel admin-logs" aria-labelledby="user-log-title">
    <header>
      <h3 id="user-log-title">User logs <span className={state==='Live'?'is-live':''}>{state}</span></h3>
      <div>
        <button type="button" disabled={exporting} onClick={()=>{
          if (before) { changePage([]); setPaused(false); }
          else setPaused(!paused);
        }}>{before?'Back to latest':paused?'Resume live':'Pause live'}</button>
        <button type="button" disabled={exporting} onClick={()=>{setPage(undefined);setRevision(n=>n+1);}}>Refresh logs</button>
        <button type="button" className="btn--primary" disabled={exporting || !entries.length || error}
          onClick={()=>void download()}>{exporting?'Exporting…':'Export JSON'}</button>
      </div>
    </header>
    <p>Browser, linked device and server events from the last 24 hours. Export includes every matching page and uses short IDs in place of names.</p>
    <div className="admin-logs__filters">
      <select className="field" aria-label="User log account" disabled={exporting} value={scope}
        onChange={e=>{setScope(e.target.value); changePage([]);}}>
        <option value="">All users and guests</option>
        {scope && !names.has(scope) && <option value={scope}>{scope}</option>}
        {scopes.map(s=><option key={s.scope} value={s.scope}>{label(s)}</option>)}
      </select>
      <select className="field" aria-label="User log period" disabled={exporting} value={minutes}
        onChange={e=>{setMinutes(Number(e.target.value)); changePage([]);}}>
        <option value={10}>Last 10 minutes</option>
        <option value={60}>Last hour</option>
        <option value={1440}>Last 24 hours</option>
      </select>
      <input type="search" aria-label="Search log events" placeholder="Search events or error codes" maxLength={80}
        autoComplete="off" disabled={exporting} value={search} onChange={e=>{setSearch(e.target.value); changePage([]);}}/>
    </div>
    {message && <p role="status">{message}</p>}
    {error && <p role="status">{live ? 'Could not refresh user logs. Retrying automatically.' : 'Could not load user logs. Try Refresh logs.'}</p>}
    {entries.length ? <>
      <div className="admin-logs__table" tabIndex={0} key={before??0}>
        <table aria-label="User log events">
          <thead><tr><th>Time (UTC)</th><th>User</th><th>Source</th><th>Event</th></tr></thead>
          <tbody>{entries.map(entry=>{
            const iso = new Date(entry.at).toISOString();
            const name = names.get(entry.scope);
            return <tr key={entry.id}>
              <td><time dateTime={iso} title={iso}>{iso.slice(11,23)}</time></td>
              <td>{name || entry.scope}{name && name!==entry.scope && <small>{entry.scope}</small>}</td>
              <td>{sourceNames[entry.source]}</td>
              <td data-issue={/\b(failed|error|blocked|timeout|rejection)\b/.test(entry.event)}>{entry.event}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <footer>
        <span>Page {history.length+1} · {entries.length} {entries.length===1?'event':'events'}</span>
        <div>
          {before && <button type="button" disabled={exporting} onClick={()=>changePage(history.slice(0,-1))}>Newer events</button>}
          {page?.more && <button type="button" disabled={exporting} onClick={()=>changePage([...history,entries.at(-1)!.id])}>Older events</button>}
        </div>
      </footer>
    </> : !error && <p>{page ? 'No events match these filters.' : 'Loading user logs…'}</p>}
  </section>;
}
