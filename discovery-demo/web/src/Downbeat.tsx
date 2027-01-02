import { useEffect, useRef, useState } from 'react';
import { downbeatUrl } from './engine/downbeat';
import { saveDownbeat } from './engine/queue-export';
import './downbeat.css';

export function Downbeat() {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function download() {
    if (active.current) return;
    const url = downbeatUrl(link);
    if (!url) {
      setError('Paste a link to one YouTube or YouTube Music recording.');
      return;
    }
    const work = new AbortController();
    active.current = work;
    setBusy(true);
    setError('');
    setMessage('Preparing MP3…');
    try {
      const result = await saveDownbeat(url, undefined, work.signal);
      if (work.signal.aborted) return;
      setMessage(result === 'cancelled' ? 'Download cancelled.' : result === 'shared' ? 'MP3 shared.' :
        window.AirwaveNative?.docker ? 'MP3 sent to your browser.' : 'MP3 saved.');
    } catch (e) {
      if (!work.signal.aborted) {
        setMessage('');
        setError((e as Error).message);
      }
    } finally {
      active.current = null;
      if (!work.signal.aborted) setBusy(false);
    }
  }

  return <section className="card downbeat" aria-labelledby="downbeat-title">
    <h2 id="downbeat-title">Downbeat</h2>
    <p className="note" id="downbeat-help">Save one public YouTube or YouTube Music track as an MP3 without signing in.
      YouTube may limit requests or require sign-in for some recordings.</p>
    <form onSubmit={event => { event.preventDefault(); void download(); }}>
      <input type="url" className="field" aria-label="YouTube or YouTube Music link" aria-describedby="downbeat-help"
        placeholder="YouTube or YouTube Music link" value={link} maxLength={2048} autoComplete="off" spellCheck={false}
        disabled={busy} onChange={event => { setLink(event.target.value); setError(''); setMessage(''); }} />
      <button type="submit" className="push push--default" disabled={busy || !link.trim()}>Download MP3</button>
    </form>
    {message && <p className="note" role="status">{message}</p>}
    {error && <p className="note note--bad" role="alert">{error}</p>}
  </section>;
}
