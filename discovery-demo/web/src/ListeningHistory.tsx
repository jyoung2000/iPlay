import { NextPage } from './NextPage';
import { useEffect, useState } from 'react';
import { historyChanged, listeningHistory, type HistoryRow } from './engine/listening-history';
import './listening-history.css';

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });

export function ListeningHistory() {
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [limit, setLimit] = useState(20);
  const [oldest, setOldest] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = 0;
    const load = () => {
      const n = ++current;
      void listeningHistory().then(plays => {
        if (current === n) { setRows(plays.slice(0, 500)); setError(false); }
      }, () => { if (current === n) setError(true); });
    };
    load();
    window.addEventListener(historyChanged, load);
    document.addEventListener('visibilitychange', load);
    return () => {
      ++current;
      window.removeEventListener(historyChanged, load);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);
  const clear = async () => {
    try { setRows(await listeningHistory(true)); setLimit(20); setConfirm(false); }
    catch { setError(true); }
  };
  return <section className="listen-log" aria-label="Playback on this device">
    <div className="listen-log__head">
    <div><h3>Listening history</h3>
    <p className="note">Your last 500 song starts on this device, including replays. Clearing this list keeps your queue and recommendations.</p></div>
    {error && <p role="alert">Could not update listening history.</p>}
    {!!rows.length &&
      <div className="listen-log__tools">
        <label>Order <select value={oldest ? 'old' : 'new'} onChange={e => { setOldest(e.target.value === 'old'); setLimit(20); }}>
          <option value="new">Newest first</option><option value="old">Oldest first</option>
        </select></label>
        {!confirm && <button className="push" type="button" onClick={() => setConfirm(true)}>Clear history</button>}
        {confirm && <><button type="button" className="push" onClick={() => void clear()}>Confirm clear</button>
          <button type="button" className="push" onClick={() => setConfirm(false)}>Cancel</button></>}
      </div>}
    </div>
    {!rows.length && !error && <p className="note">Songs will appear here when they start playing.</p>}
    {!!rows.length && <>
      <ol aria-label="Songs played">
        {(oldest ? [...rows].reverse() : rows).slice(0, limit).map((r, i) =>
          <li key={i}>
            <span><strong>{r.title}</strong><small>{r.artist || 'Unknown artist'}</small></span>
            <time dateTime={new Date(r.at).toISOString()}>{time.format(r.at)}<small>{date.format(r.at)}</small></time>
          </li>)}
      </ol>
      {limit < rows.length && <NextPage cursor={limit} load={() => setLimit(n => n + 30)}>Show more plays</NextPage>}
    </>}
  </section>;
}
