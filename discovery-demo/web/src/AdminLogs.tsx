import { NextPage } from './NextPage';
import { useEffect, useRef, useState } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import { copyLogText } from './engine/copy-log-text';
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

// Display names stay in the admin view. Build both exports from the
// fixed event fields only, even if the server adds private fields in future.
async function collectLogs(read:ReadLogs, filters:Record<string,unknown>, current:()=>boolean) {
  const rows = [];
  let before: number | undefined;
  do {
    const page = await read({...filters, history:true, before});
    if (!current()) throw Error('Admin unavailable');
    for (const {at,scope,source,event} of page.events) {
      rows.push({at:new Date(at).toISOString(),scope,source,event});
    }
    if (!page.more) break;
    const next = page.events.at(-1)?.id;
    if (!next || next >= (before ?? Infinity) || rows.length >= 100000) throw Error('Incomplete export');
    before = next;
  } while (true);
  return rows;
}

// WebKit needs the clipboard request to start during the tap, before any
// server round trips. Resolve the text only when all pages have arrived.
async function startCopy(text:Promise<string>) {
  try {
    if (!window.isSecureContext || !navigator.clipboard?.write || typeof ClipboardItem==='undefined') return false;
    const contents = text.then(value=>new Blob([value],{type:'text/plain'}));
    // Some browsers reject the item before consuming its promise.
    void contents.catch(()=>{});
    await navigator.clipboard.write([new ClipboardItem({'text/plain':contents})]);
    return true;
  } catch { return false; }
}

export function AdminLogs({read,search,setSearch}:{read:ReadLogs; search:string; setSearch:(s:string)=>void}) {
  const [scope,setScope] = useState('');
  const previousSearch=useRef(search);
  const [minutes,setMinutes] = useState(1440);
  const [scopes,setScopes] = useState<LogScope[]>([]);
  const [page,setPage] = useState<UserLogPage>();
  const [paused,setPaused] = useState(false);
  const [revision,setRevision] = useState(0);
  const [history,setHistory] = useState<number[]>([]);
  const [error,setError] = useState(false);
  const [action,setAction] = useState<'copy'|'export'>();
  const busy = !!action;
  const [manual,setManual] = useState('');
  const [message,setMessage] = useState('');
  const [visible,setVisible] = useState(!document.hidden);
  const active = useRef(false);
  const before = history.at(-1);
  const live = !before && !paused && !busy;
  const appleChecks = search.trim().toLowerCase() === 'apple-check';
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
    if (!visible || busy || (!live && page)) return;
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
  },[read,scope,minutes,search,before,revision,visible,live,busy]);

  function changePage(next:number[]) {
    setPage(undefined);
    setHistory(next);
    setError(false);
    setMessage('');
    setManual('');
  }
  useEffect(()=>{
    if(previousSearch.current!==search){previousSearch.current=search;changePage([])}
  },[search]);
  async function share(kind:'copy'|'export') {
    if (busy) return;
    setAction(kind);
    setMessage('');
    setManual('');
    const current = () => active.current && !document.hidden;
    try {
      const loading = collectLogs(read,{scope,minutes,search:search.trim()},current);
      if (kind==='copy') {
        const pending = loading.then(rows=>{
          if (!rows.length || !current()) throw Error('No events');
          return rows.map(row=>[row.at,row.scope,row.source,row.event].join('  ')).join('\n');
        });
        const writing = startCopy(pending);
        const text = await pending;
        if (!await writing && current() && !await copyLogText(text)) {
          if (current()) {
            setManual(text);
            setMessage('Clipboard unavailable. Select and copy the filtered logs below.');
          }
          return;
        }
      } else {
        const events = await loading;
        if (!current()) return;
        await saveJsonFile('jPlay-user-logs.json',JSON.stringify({events},null,2));
      }
      const count = (await loading).length;
      if (current()) setMessage((kind==='copy'?'Copied ':'Exported ') + count + (count===1?' event.':' events.'));
    } catch {
      if (active.current) setMessage('Could not '+kind+' the full log. Try again.');
    } finally {
      if (active.current) setAction(undefined);
    }
  }

  if (!visible) return null;
  const names = new Map(scopes.map(s => [s.scope,s.name]));
  const entries = page?.events ?? [];
  const state = error ? 'Unavailable' : action==='copy' ? 'Copying' : busy ? 'Exporting' : before ? 'History' : paused ? 'Paused' : page ? 'Live' : 'Loading';
  return <section className="hub-panel admin-logs" aria-labelledby="user-log-title">
    <header>
      <h3 id="user-log-title">User logs <span className={state==='Live'?'is-live':''}>{state}</span></h3>
      <div>
        <button type="button" disabled={busy} onClick={()=>{
          if (before) { changePage([]); setPaused(false); }
          else setPaused(!paused);
        }}>{before?'Back to latest':paused?'Resume live':'Pause live'}</button>
        <button type="button" disabled={busy} onClick={()=>{changePage(history);setRevision(n=>n+1);}}>Refresh logs</button>
        <button type="button" disabled={busy} title={appleChecks?'Clear the Apple check filter':'Show Apple checks for all users and guests'}
          onClick={()=>{
            if (!appleChecks) { setScope(''); setMinutes(1440); setPaused(false); }
            setSearch(appleChecks?'':'apple-check');
            changePage([]);
          }}>{appleChecks?'Clear Apple checks filter':'Apple checks'}</button>
        <button type="button" className="admin-logs__copy" title="Copy all matching log events" disabled={busy || !entries.length || error}
          onClick={()=>void share('copy')}><Glyph name="copy" size={16}/> {action==='copy'?'Copying…':'Copy to clipboard'}</button>
        <button type="button" className="btn--primary" disabled={busy || !entries.length || error}
          onClick={()=>void share('export')}>{action==='export'?'Exporting…':'Export JSON'}</button>
      </div>
    </header>
    <p>Browser, linked device and server events from the last 24 hours. Copy and export include every matching page and use short IDs in place of names.</p>
    <div className="admin-logs__filters">
      <select className="field" aria-label="User log account" disabled={busy} value={scope}
        onChange={e=>{setScope(e.target.value); changePage([]);}}>
        <option value="">All users and guests</option>
        {scope && !names.has(scope) && <option value={scope}>{scope}</option>}
        {scopes.map(s=><option key={s.scope} value={s.scope}>{label(s)}</option>)}
      </select>
      <select className="field" aria-label="User log period" disabled={busy} value={minutes}
        onChange={e=>{setMinutes(Number(e.target.value)); changePage([]);}}>
        <option value={10}>Last 10 minutes</option>
        <option value={60}>Last hour</option>
        <option value={1440}>Last 24 hours</option>
      </select>
    </div>
    {appleChecks && <p role="status">Apple checks show time hidden (ms), playback advance (ms), transitions out of 2 and media error code (0 means none). Search for the test code to follow one run. A playlist request alone does not confirm playback.</p>}
    {message && <p role="status">{message}</p>}
    {manual && <textarea readOnly aria-label="Filtered logs to copy" rows={5} value={manual} onFocus={e=>e.currentTarget.select()}/>}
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
              <td data-issue={/\b(failed|error|blocked|timeout|rejection|stalled|interrupted)\b/.test(entry.event)}>{entry.event}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <footer>
        <span>Page {history.length+1} · {entries.length} {entries.length===1?'event':'events'}</span>
        <div>
          {before && <button type="button" disabled={busy} onClick={()=>changePage(history.slice(0,-1))}>Newer events</button>}
          {page?.more && <NextPage scrollOnly cursor={before??0} disabled={busy||!entries.length} load={()=>changePage([...history,entries.at(-1)!.id])}>Older events</NextPage>}
        </div>
      </footer>
    </> : !error && <p>{page ? 'No events match these filters.' : 'Loading user logs…'}</p>}
  </section>;
}
