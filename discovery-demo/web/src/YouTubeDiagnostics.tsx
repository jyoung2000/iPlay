import { useEffect, useState } from 'react';
import type { Diagnostics } from './engine/profile-diagnostics';
import './youtube-diagnostics.css';

// Provider responses and exceptions may contain credentials. Render only known categories.
const reasons: Record<string,string> = {
  unused:'Zero requests today',
  quota:'Shared quota reached', 'rate-limited':'Rate limited', cooldown:'Rate limited',
  timeout:'Request timed out', network:'Network error', unavailable:'Service unavailable',
  denied:'Access denied', revoked:'Access revoked. Sign in again.', expired:'Sign in again',
  'needs-sign-in':'Sign in again', needs_sign_in:'Sign in again', auth:'Sign in again',
  none:'Not signed in', rotated:'Sign in again', bot:'YouTube requested verification',
  age_unverified:'Age not verified', gone:'Test unavailable', setup:'Setup incomplete',
  web:'YouTube check unavailable', unknown:'Could not verify the sign-in',
  'Sign in again on this device.':'Sign in again on this device',
  'No sign-in saved here.':'No sign-in saved here',
  'YouTube refused this check. Wait before retrying.':'YouTube refused this check. Wait before retrying.',
  'Check the network connection.':'Check the network connection',
  'Could not verify the local sign-in.':'Could not verify the local sign-in',
};
export function diagnosticReason(value?: string, verdict?: string) {
  for (const key of [value, verdict]) {
    if (key && Object.hasOwn(reasons,key)) return reasons[key];
  }
  return 'Reason unavailable';
}

function timestamp(ms?: number) {
  if (!ms || !Number.isFinite(ms) || !Number.isFinite(new Date(ms).getTime())) return 'Not recorded';
  const date = new Date(ms);
  return <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>;
}

function remaining(until: number, now: number) {
  const seconds = Math.ceil((until - now) / 1000);
  const pad = (n: number) => String(n).padStart(2,'0');
  const minutes = Math.floor(seconds / 60);
  return `${minutes >= 60 ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}` : minutes}:${pad(seconds % 60)}`;
}

export function Cooldown({ until, quotaUntil, known }: { until?: number; quotaUntil?: number; known?: boolean }) {
  const [now, setNow] = useState(Date.now);
  const end = Math.max(until ?? 0, quotaUntil ?? 0);
  useEffect(() => {
    if (!end) return;
    if (end <= Date.now()) { setNow(Date.now()); return; }
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= end) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [end]);
  const account = until && until > now ? remaining(until,now) : '';
  const shared = quotaUntil && quotaUntil > now ? `Shared quota · ${remaining(quotaUntil,now)}` : '';
  if (!account && !shared) return known ? 'None' : 'Unavailable';
  return <span role="timer">{[account,shared].filter(Boolean).join(' · ')}</span>;
}

type Props = {
  label: string;
  scope: 'catalog' | 'profile' | 'native';
  data?: Diagnostics & { searchesInFlight?: number };
  disabled: boolean;
  quotaUntil?: number;
  cooldownUntil?: number;
  onCheck: (retry: boolean) => Promise<Diagnostics | undefined>;
};

export function YouTubeDiagnostics({label,scope,data,disabled,quotaUntil,cooldownUntil,onCheck}: Props) {
  const [pending,setPending] = useState('');
  const [feedback,setFeedback] = useState('');
  const [failed,setFailed] = useState(false);
  const count = Number.isSafeInteger(data?.requestsToday) ? data?.requestsToday : undefined;
  // Earlier snapshots count connection checks and searches together.
  const inFlight = data?.searchesInFlight ?? data?.inFlight;
  const searches = Number.isSafeInteger(inFlight) ? inFlight : undefined;
  const activity = scope !== 'catalog' ? 'No · private sign-in only'
    : searches == null ? 'Unavailable' : searches > 0 ? `Yes · ${searches} in progress` : 'No';

  async function check(retry: boolean) {
    setPending(retry ? 'retry' : 'test'); setFailed(false); setFeedback('');
    try {
      const next = await onCheck(retry);
      const success = next?.lastSuccess ?? 0, failure = next?.lastFailure ?? 0;
      if (failure > (data?.lastFailure ?? 0) && failure >= success) {
        setFeedback(`Check failed: ${diagnosticReason(next?.reason, next?.verdict)}`);
      } else if (success > (data?.lastSuccess ?? 0) && success > failure) {
        setFeedback('Connection check passed.');
      } else setFeedback('No new result. Check the cooldown or try again later.');
    } catch {
      setFailed(true); setFeedback('Could not check this connection. Try again later.');
    } finally { setPending(''); }
  }

  return <div className="yta-diagnostics" role="group" aria-label={`Connection details for ${label}`}>
    <dl>
      <div><dt>Handling public searches{scope === 'catalog' && data?.searchesInFlight == null ? ' or checks' : ''}</dt><dd>{activity}</dd></div>
      <div><dt>{scope === 'native' ? 'Sign-in checks today' : 'Requests today'}</dt><dd>{count ?? 'Unavailable'}</dd></div>
      <div><dt>Last success</dt><dd>{data ? timestamp(data.lastSuccess) : 'Unavailable'}</dd></div>
      <div><dt>Last failure</dt><dd>{data ? timestamp(data.lastFailure) : 'Unavailable'}
        {data?.lastFailure ? ` · ${diagnosticReason(data.reason, data.verdict)}` : null}</dd></div>
      <div><dt>Cooldown</dt><dd><Cooldown until={data?.cooldownUntil ?? cooldownUntil} quotaUntil={quotaUntil} known={!!data || !!cooldownUntil}/></dd></div>
    </dl>
    <div className="yta__actions">
      <button type="button" className="push" disabled={disabled || !!pending} onClick={() => void check(false)}>
        {pending === 'test' ? 'Testing…' : 'Test connection'}
      </button>
      <button type="button" className="push" disabled={disabled || !!pending} onClick={() => void check(true)}>
        {pending === 'retry' ? 'Retrying…' : 'Retry'}
      </button>
    </div>
    {feedback && <div role={failed ? 'alert' : 'status'}>{feedback}</div>}
  </div>;
}
