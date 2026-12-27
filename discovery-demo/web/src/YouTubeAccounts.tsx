import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { dl, hubRequest, type YtAccounts } from './engine/downloads';
import { ytSignInChanged } from './engine/yt-sign-in';
import { setYtSignedIn } from './engine/yt-signed-in';
import { profileDiagnostics, testProfileAccount, type Diagnostics } from './engine/profile-diagnostics';
import { Cooldown, YouTubeDiagnostics } from './YouTubeDiagnostics';
import './youtube-accounts.css';

type Observation = { state?: string; scope?: string; cooldownUntil?: number; checkedAt?: number; seenAt?: number };
type Account = {
  id: string; label: string; email?: string; createdAt?: number; connected?: boolean; oauthEnabled?: boolean;
  /** Only the server's Docker-side OAuth grant; never a credential. */
  health?: Record<string, Observation>;
};
type Snapshot = { rev: number; accounts: Account[]; activeId?: string | null; autoSwitch?: boolean; lastAutoSwitch?: { from?: string; to?: string; at?: number } | null };
type HealthReport = { state: string; scope: 'account' | 'project' | 'network' | 'unknown'; cooldownUntil?: number; lastCheckedAt?: number };

const platform = /Android/i.test(navigator.userAgent) ? 'android' : 'windows';
const stateLabel: Record<string, string> = {
  available: 'Available', connected: 'Signed in', needs_sign_in: 'Sign in again', expired: 'Expired',
  checking: 'Checking', temporarily_unavailable: 'Temporarily unavailable', unknown: 'Unknown',
};

function nextEligible(snap: Snapshot, from: string, local: YtAccounts | null, docker: boolean): Account | null {
  const start = snap.accounts.findIndex(a => a.id === from);
  if (start < 0) return null;
  for (let step = 1; step <= snap.accounts.length; step++) {
    const account = snap.accounts[(start + step) % snap.accounts.length];
    if (!account || account.id === from) continue;
    const health = account.health?.[docker ? 'docker' : platform];
    if (health && (health.state === 'temporarily_unavailable' || health.state === 'needs_sign_in' || health.state === 'expired' || (health.cooldownUntil && health.cooldownUntil > Date.now()))) continue;
    if (docker ? account.connected !== true : local?.accounts?.[account.id]?.saved !== true) continue;
    return account;
  }
  return null;
}

function ProfileChecks({ account, native, connected, busy, check }: {
  account: Account; native: boolean; connected: boolean; busy: boolean;
  check: (retry: boolean) => Promise<Diagnostics>;
}) {
  const [data, setData] = useState<Diagnostics>();
  const reading = useRef(0);
  useEffect(() => {
    if (!connected) return;
    // Status only: never call the sign-in test from a render, timer or focus event.
    const refresh = async () => {
      if (document.hidden) return;
      const request = ++reading.current;
      const result = await profileDiagnostics(account.id).catch(() => undefined);
      if (reading.current === request) setData(result);
    };
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => { reading.current++; document.removeEventListener('visibilitychange', refresh); };
  }, [account.id, connected]);

  return <YouTubeDiagnostics scope={native ? 'native' : 'profile'} label={account.label}
    data={data} disabled={busy || !connected} cooldownUntil={account.health?.[native ? platform : 'docker']?.cooldownUntil}
    onCheck={async retry => {
      reading.current++;
      const next = await check(retry);
      reading.current++;
      setData(next);
      return next;
    }}/>;
}

/**
 * YT-ACCOUNTS-001: shared account list, per-account local sign-in status, manual selection,
 * bounded auto-switch on account-scoped failure and an explicit delete action. The shared
 * profile API stores labels, selection and health only; cookies and tokens stay in the native
 * shell or on the Docker server.
 */
type SearchSettings={hasKey:boolean;useAccount:boolean;editable:boolean};

function SearchBackup(){
  const id=useId();
  const [settings,setSettings]=useState<SearchSettings>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const request=(fields:Record<string,unknown>)=>hubRequest<SearchSettings>('youtube-accounts',{action:'search-settings',...fields});
  useEffect(()=>{
    let live=true;
    void request({}).then(result=>{
      if(live && typeof result?.hasKey==='boolean')setSettings(result);
    }).catch(()=>{ /* Older servers still support ordinary searches. */ });
    return ()=>{live=false};
  },[]);
  if(!settings)return null;
  const change=async(fields:Record<string,unknown>)=>{
    setBusy(true);setMessage('');
    try {
      const next=await request(fields);
      setSettings(next);
      setMessage('Search backup updated.');
    } catch {setMessage('Could not update the search backup. Check your key and server connection.')}
    finally {setBusy(false)}
  };
  return <div className="yta__add">
    <h3>YouTube search backup</h3>
    <p>jPlay works without a key. If direct search fails, your server can look up public music metadata for your jPlay account. A key takes priority over a connected Google account.</p>
    <p>{settings.hasKey?'Personal API key saved on your server.':'No personal API key saved.'}</p>
    {settings.editable?<form onSubmit={e=>{
      e.preventDefault();
      const input=e.currentTarget.elements.namedItem('apiKey') as HTMLInputElement;
      const apiKey=input.value.trim();
      input.value='';
      if(apiKey)void change({apiKey});
    }}>
      <label htmlFor={id}>YouTube Data API key</label>
      <div className="yta__actions">
        <input id={id} name="apiKey" type="password" autoComplete="off" required minLength={16} maxLength={200}
          spellCheck={false} disabled={busy} placeholder={settings.hasKey?'Enter a replacement key':'Optional key'}/>
        <button type="submit" className="push" disabled={busy}>{settings.hasKey?'Replace key':'Save key'}</button>
        {settings.hasKey&&<button className="push" type="button" disabled={busy} onClick={()=>void change({apiKey:''})}>Remove key</button>}
      </div>
      <label className="chk">
        <input type="checkbox" checked={settings.useAccount} disabled={busy} onChange={e=>void change({useAccount:e.target.checked})}/>
        <span className="box" aria-hidden="true"/>
        <span>Use my connected Google account on Docker for search backup</span>
      </label>
      <p>Connect Google on your server first. Device sign-in cookies stay on this device.</p>
    </form>:<p>Sign in with your jPlay password over HTTPS to change the backup.</p>}
    {message&&<p role="status">{message}</p>}
  </div>;
}

export function YouTubeAccounts() {
  const heading = useId();
  const native = typeof (window.AirwaveNative as { downloads?: unknown } | undefined)?.downloads === 'function' && !window.AirwaveNative?.docker;
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [local, setLocal] = useState<YtAccounts | null>(null);
  const [linkError, setLinkError] = useState(false);
  const [label, setLabel] = useState('');
  const [email, setEmail] = useState('');
  const [editing, setEditing] = useState('');
  const [editLabel, setEditLabel] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const switching = useRef(false);
  const snapRef = useRef<Snapshot | null>(null);
  snapRef.current = snap;

  const loadLocal = useCallback(async () => {
    if (!native) return;
    try { setLocal(await dl.ytAccounts()); } catch { /* bridge unavailable */ }
  }, [native]);

  const adopt = useCallback(async (next: Snapshot) => {
    setSnap(next);
    if (native) {
      await dl.ytAccountsActive(next.activeId ?? null).catch(() => undefined);
      const current = await dl.ytAccounts().catch(() => null);
      if (current) setLocal(current);
      setYtSignedIn(next.activeId ? current?.accounts?.[next.activeId]?.saved === true : true);
      ytSignInChanged();
    }
  }, [native]);

  const load = useCallback(async () => {
    try {
      const result = await hubRequest<Snapshot>('youtube-accounts', { action: 'list' });
      if (!result || typeof result.rev !== 'number' || !Array.isArray(result.accounts)) { setLinkError(true); return; }
      setLinkError(false);
      await adopt(result);
    } catch {
      setLinkError(true);
      return;
    }
    await loadLocal();
  }, [adopt, loadLocal]);

  useEffect(() => { void load(); }, [load]);

  const mutate = useCallback(async (action: string, data: Record<string, unknown> = {}) => {
    const current = snapRef.current;
    if (!current) return;
    setBusy(action); setError(''); setMessage('');
    try {
      const result = await hubRequest<Snapshot>('youtube-accounts', { action, rev: current.rev, ...data });
      snapRef.current = result;
      setSnap(result);
      if (action === 'select' || action === 'add' || action === 'remove' || action === 'switch') await adopt(result);
      if (action === 'switch') {
        const from = result.lastAutoSwitch?.from ? result.accounts.find(a => a.id === result.lastAutoSwitch?.from)?.label : '';
        const to = result.lastAutoSwitch?.to ? result.accounts.find(a => a.id === result.lastAutoSwitch?.to)?.label : '';
        if (from && to) setMessage(`Switched from ${from} to ${to} because ${from} was temporarily unavailable.`);
      }
      return result;
    } catch (e) {
      const text = e instanceof Error && e.message ? e.message : 'Could not update YouTube accounts.';
      setError(text);
      await load();
    } finally {
      setBusy('');
    }
  }, [adopt, load]);

  const add = async () => {
    const name = label.trim();
    if (!name) { setError('Enter a label for the account.'); return; }
    const address = email.trim();
    const out = await mutate('add', { label: name, ...(address ? { email: address } : {}) });
    if (out) { setLabel(''); setEmail(''); }
  };

  const startEdit = (account: Account) => {
    setEditing(account.id);
    setEditLabel(account.label);
    setEditEmail(account.email ?? '');
    setError(''); setMessage('');
  };

  const saveEdit = async (account: Account) => {
    const name = editLabel.trim();
    if (!name) { setError('Enter a label for the account.'); return; }
    const out = await mutate('rename', { accountId: account.id, label: name, email: editEmail.trim() });
    if (out) setEditing('');
  };

  const remove = async (account: Account) => {
    if (!window.confirm(`Delete ${account.label}? Its shared account entry and local sign-in on every linked platform will be removed.`)) return;
    const result = await mutate('remove', { accountId: account.id });
    if (!result) return;
    if (native) {
      await dl.ytCookiesClear(account.id).catch(() => undefined);
      await loadLocal();
      ytSignInChanged();
    }
  };

  const report = async (accountId: string, health: HealthReport) => {
    const current = snapRef.current;
    if (!current) return;
    try {
      const result = await hubRequest<Snapshot>('youtube-accounts', { action: 'health', rev: current.rev, accountId, platform, ...health });
      snapRef.current = result;
      setSnap(result);
      if (native) await loadLocal();
    } catch { /* health is a best-effort observation */ }
  };

  useEffect(() => {
    if (!snap || snap.autoSwitch === false || switching.current || busy) return;
    const active = snap.accounts.find(a => a.id === snap.activeId);
    const health = active?.health?.[native ? platform : 'docker'];
    if (!active || health?.state !== 'temporarily_unavailable' || health.scope !== 'account') return;
    const next = nextEligible(snap, active.id, local, !native);
    if (!next) return;
    switching.current = true;
    void mutate('switch', { fromAccountId: active.id, toAccountId: next.id, reason: 'rate-limited', platform: native ? platform : 'docker' })
      .finally(() => { switching.current = false; });
  }, [snap, local, native, platform, busy, mutate]);

  const nativeSignIn = async (accountId: string) => {
    setBusy('signin'); setError(''); setMessage('');
    try {
      const out = await dl.ytSignIn(accountId);
      if ('cancelled' in out) setMessage('Sign-in closed. Nothing was saved.');
      else {
        await loadLocal();
        setYtSignedIn(out.saved);
        ytSignInChanged();
        await report(accountId, { state: out.saved ? 'available' : 'needs_sign_in', scope: 'account' });
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not sign in.'); }
    finally { setBusy(''); }
  };

  const nativeClear = async (accountId: string) => {
    setBusy('clear'); setError(''); setMessage('');
    try {
      await dl.ytCookiesClear(accountId);
      await loadLocal();
      ytSignInChanged();
      await report(accountId, { state: 'needs_sign_in', scope: 'account' });
      setMessage('Sign-in removed from this device. Other accounts are unchanged.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not remove the sign-in.'); }
    finally { setBusy(''); }
  };

  const check = async (accountId: string, retry: boolean) => {
    setBusy('test'); setError(''); setMessage('');
    try {
      const result = await testProfileAccount(accountId, retry);
      if (native && result.verdict) {
        const state = result.verdict === 'ok' ? 'available'
          : ['none','rotated'].includes(result.verdict) ? 'needs_sign_in' : 'unknown';
        // A challenge, outage or inconclusive check is not an account rate limit.
        await report(accountId, { state, scope: state === 'unknown' ? 'unknown' : 'account',
          cooldownUntil: result.cooldownUntil, lastCheckedAt: state === 'available' ? result.lastSuccess : result.lastFailure });
      }
      return result;
    } finally { setBusy(''); }
  };

  const dockerConnect = async (accountId: string) => {
    setBusy('connect'); setError(''); setMessage('');
    let popup: Window | null = null;
    try {
      popup = window.open('about:blank', '_blank', 'popup,width=540,height=720');
      if (popup) { popup.opener = null; popup.document.body.textContent = 'Opening Google sign-in…'; }
      const result = await hubRequest<{ url?: string; connected?: boolean; enabled?: boolean; connectionId?: string }>('youtube', { action: 'connect', accountId });
      if (!result.url) throw new Error('Google sign-in is not configured on this server.');
      if (popup) popup.location.replace(result.url); else window.location.assign(result.url);
      for (let i = 0; i < 40; i++) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        const status = await hubRequest<{ connected?: boolean; connectionId?: string }>('youtube', { action: 'status', accountId });
        if (status.connected && (!result.connectionId || status.connectionId && status.connectionId !== result.connectionId)) { popup?.close(); await load(); setMessage('Google account connected.'); return; }
      }
      throw new Error('Google sign-in did not finish. Try again.');
    } catch (e) {
      popup?.close();
      setError(e instanceof Error ? e.message : 'Could not connect Google.');
    } finally { setBusy(''); }
  };

  if (linkError && !snap) return null;
  if (!snap) return null;
  return <section className="card yta" aria-labelledby={heading}>
    <div className="yta__head">
      <div>
        <h2 id={heading}>YouTube accounts</h2>
        <p>Add as many accounts as you want. Credentials stay on the device or server that added them. Only labels, selection and status sync.</p>
        <p>{native ? 'Local sign-in checks count only tests on this device, not server catalog searches.' : 'Checks use your private Google connection, not the public search catalog.'} A check does not confirm playback.</p>
      </div>
      <label className="chk yta__auto">
        <input type="checkbox" checked={snap.autoSwitch !== false} disabled={!!busy}
          onChange={e => void mutate('auto-switch', { enabled: e.target.checked })}/>
        <span className="box" aria-hidden="true"/>
        <span>Auto-switch if one account is unavailable</span>
      </label>
    </div>
    <SearchBackup/>
    {message && <p className="yta__msg" role="status">{message}</p>}
    {error && <p role="alert" className="yta__error">{error}</p>}
    <form className="yta__add" onSubmit={e => { e.preventDefault(); void add(); }}>
      <label htmlFor={`${heading}-label`}>New account label</label>
      <div>
        <input id={`${heading}-label`} value={label} maxLength={40} placeholder="e.g. Main account"
          onChange={e => setLabel(e.target.value)} disabled={!!busy}/>
        <button type="submit" className="btn--primary" disabled={!!busy || !label.trim()}>Add account</button>
      </div>
      <label htmlFor={`${heading}-email`}>Email (optional)</label>
      <div>
        <input id={`${heading}-email`} type="email" value={email} maxLength={254} placeholder="you@gmail.com"
          autoComplete="email" onChange={e => setEmail(e.target.value)} disabled={!!busy}/>
      </div>
    </form>
    {!snap.accounts.length && <p className="yta__empty">No YouTube accounts saved yet.</p>}
    <div className="yta__list">
      {snap.accounts.map(account => {
        const active = snap.activeId === account.id;
        const own = local?.accounts?.[account.id];
        const ownLabel = native ? (own?.saved ? 'Signed in on this device' : 'Not signed in on this device') : (account.connected ? 'Google connected' : 'Google not connected');
        const observations = Object.entries(account.health ?? {}).filter(([, h]) => h?.state && h.state !== 'available' || h?.cooldownUntil);
        return <article key={account.id} className="yta__card" data-active={active || undefined}>
          <header>
            <div>
              <h3>{account.label}</h3>{active && <span className="yta__active">Active</span>}
              <p className="yta__email">{account.email || 'No email saved yet'}</p>
              <p>{ownLabel}</p>
            </div>
            <button type="button" className="push" disabled={!!busy || active} onClick={() => void mutate('select', { accountId: account.id })}>
              {active ? 'Selected' : 'Use this account'}
            </button>
          </header>
          {editing === account.id && <form className="yta__add yta__edit" onSubmit={e => { e.preventDefault(); void saveEdit(account); }}>
            <label htmlFor={`${heading}-edit-label-${account.id}`}>Label</label>
            <div>
              <input id={`${heading}-edit-label-${account.id}`} value={editLabel} maxLength={40} disabled={!!busy}
                onChange={e => setEditLabel(e.target.value)}/>
            </div>
            <label htmlFor={`${heading}-edit-email-${account.id}`}>Email (optional)</label>
            <div>
              <input id={`${heading}-edit-email-${account.id}`} type="email" value={editEmail} maxLength={254} disabled={!!busy}
                placeholder="you@gmail.com" autoComplete="email" onChange={e => setEditEmail(e.target.value)}/>
            </div>
            <div>
              <button type="submit" className="btn--primary" disabled={!!busy || !editLabel.trim()}>Save label</button>
              <button type="button" className="push" disabled={!!busy} onClick={() => setEditing('')}>Cancel</button>
            </div>
          </form>}
          {observations.map(([who, h]) => <div className="yta-health" key={who} data-state={h.state}>
            <span>{who}: {stateLabel[h.state ?? 'unknown'] ?? h.state ?? 'Unknown'}</span>
            {who !== (native ? platform : 'docker') && h.cooldownUntil && h.cooldownUntil > Date.now() &&
              <Cooldown until={h.cooldownUntil} known/>}
          </div>)}
          <ProfileChecks key={native ? own?.saved_at ?? String(!!own?.saved) : String(!!account.connected)}
            account={account} native={native} connected={native ? !!own?.saved : !!account.connected} busy={!!busy}
            check={retry => check(account.id, retry)}/>
          <div className="yta__actions">
            <button type="button" className="push" disabled={!!busy} onClick={() => startEdit(account)}>Edit label</button>
            {native ? <>
              <button type="button" className="push" disabled={!!busy} onClick={() => void nativeSignIn(account.id)}>{own?.saved ? 'Sign in again' : 'Sign in on this device'}</button>
              <button type="button" className="push" disabled={!!busy || !own} onClick={() => void nativeClear(account.id)}>Remove sign-in here</button>
            </> : <>
              <button type="button" className="push" disabled={!!busy} onClick={() => void dockerConnect(account.id)}>{account.connected ? 'Reconnect Google' : 'Connect with Google'}</button>
              {account.connected && <button type="button" className="push" disabled={!!busy} onClick={async () => {
                setBusy('disconnect'); setError('');
                try { await hubRequest('youtube', { action: 'disconnect', accountId: account.id }); await load(); }
                catch (e) { setError(e instanceof Error ? e.message : 'Could not disconnect Google.'); }
                finally { setBusy(''); }
              }}>Disconnect Google</button>}
            </>}
            <button type="button" className="push yta__delete" disabled={!!busy} onClick={() => void remove(account)}>Delete account</button>
          </div>
        </article>;
      })}
    </div>
  </section>;
}
