import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api, type CapabilityState, type Health } from './api';
import { RefreshGlyph } from './icons';
import { CatalogStatus } from './CatalogStatus';

const PROVIDERS: [string, string][] = [
  ['deezer', 'Deezer'], ['ytmusic', 'YouTube Music'], ['youtube', 'YouTube'],
  ['soundcloud', 'SoundCloud'], ['spotify', 'Spotify'], ['bandcamp', 'Bandcamp'],
  ['audius', 'Audius'], ['hearthis', 'HearThis.at'], ['archive', 'Internet Archive'],
  ['spicetify', 'Spicetify'],
];
const CAPABILITY: Record<string, string> = {
  search: 'Search', resolve_link: 'Link', playback_link: 'Playback', related_candidates: 'Related',
  artist_candidates: 'Artists', recent_candidates: 'Recent', companion: 'Companion',
};
const stateWord: Record<string, string> = {
  working: 'Working', degraded: 'Degraded', unavailable: 'Unavailable',
  unsupported: 'Unsupported', not_tested: 'Not tested',
};
function Summary({ caps }: { caps: Record<string, CapabilityState> }) {
  const rows = Object.entries(caps).filter(([name, state]) => name !== 'catalog' && state && state.state !== 'unsupported');
  if (!rows.length) return <p className="admin-sources__detail">No keyless capability reported.</p>;
  return <ul className="admin-sources__caps">
    {rows.map(([key, state]) => <li key={key} data-state={state.state}>
      <span>{CAPABILITY[key] ?? key.replaceAll('_', ' ')}</span>
      <strong>{stateWord[state.state] ?? state.state}</strong>
      {state.detail && <small>{state.detail}</small>}
    </li>)}
  </ul>;
}
function providerState(caps: Record<string, CapabilityState>): string {
  const states = Object.values(caps).map(c => c?.state).filter(s => s && s !== 'unsupported');
  if (states.includes('unavailable') && states.includes('working')) return 'degraded';
  if (states.includes('unavailable')) return 'unavailable';
  if (states.includes('degraded')) return 'degraded';
  if (states.includes('working')) return 'working';
  if (states.includes('not_tested')) return 'not_tested';
  return 'unsupported';
}

/** Admin-only source health and forced re-check of every discovery provider. */
export function AdminSources() {
  const id = useId();
  const [health, setHealth] = useState<Health>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const turn = useRef(0);

  const load = useCallback(async (force = false) => {
    const current = ++turn.current;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = force ? await api.health(true) : await api.health();
      if (current !== turn.current) return;
      setHealth(result);
      if (force) setNotice('All sources were checked again.');
    } catch (e) {
      if (current === turn.current) setError(e instanceof Error && e.message ? e.message : 'Could not check sources.');
    } finally {
      if (current === turn.current) setBusy(false);
    }
  }, []);
  useEffect(() => { void load(); return () => { turn.current++; }; }, [load]);
  const denied = ['ytmusic','youtube'].some(k => health?.providers[k]?.search?.state==='unavailable');
  useEffect(()=>{
    if(!denied)return;
    const timer=window.setTimeout(()=>{
      if(document.hidden||navigator.onLine===false)return;
      const current=turn.current;
      void api.repairSources().then(h=>{if(current===turn.current)setHealth(h)}).catch(()=>{});
    },61000);
    return ()=>window.clearTimeout(timer);
  },[denied]);
  const checked = health?.checked_at ? new Date(health.checked_at * 1000).toLocaleTimeString() : '';
  return <section className="hub-panel admin-sources" aria-labelledby={id} aria-busy={busy}>
    <div className="admin-sources__head">
      <div>
        <h3 id={id}>Source status</h3>
        <p>{checked ? `Checked ${checked}.` : 'Checking every source.'} Force refresh re-checks all sources now.</p>
      </div>
      <button type="button" className="admin-sources__refresh" disabled={busy} onClick={() => void load(true)}>
        <RefreshGlyph size={16}/> {busy ? 'Checking…' : 'Force refresh all sources'}
      </button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error} <button type="button" onClick={() => void load()}>Retry</button></p>}
    {health && <CatalogStatus observed={health.providers.youtube?.catalog} directFailed={health.providers.ytmusic?.search?.state==='unavailable'}/>}
    {health && <div className="admin-sources__grid">
      {PROVIDERS.map(([key, label]) => {
        const caps = health.providers[key] ?? {};
        const state = providerState(Object.fromEntries(Object.entries(caps).filter(([name])=>name!=='catalog')));
        return <article key={key} className="admin-sources__card" data-state={state}>
          <header><h4>{label}</h4><span>{stateWord[state] ?? state}</span></header>
          <Summary caps={caps}/>
        </article>;
      })}
    </div>}
  </section>;
}
