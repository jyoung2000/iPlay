import { NextPage } from './NextPage';
import { useEffect, useState, type ReactNode } from 'react';
import { api, type RecItem } from './api';
import { ImportedArt } from './ImportedArt';
import { PlayDisc, playOnRowClick } from './RowPlay';
import { historyChanged, listeningHistory, recentPlays, type HistoryRow } from './engine/listening-history';

const when = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function QueueHistory({ items, play, actions }: { items: RecItem[]; play: (row: HistoryRow, item?: RecItem) => void; actions: ReactNode }) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [limit, setLimit] = useState(40);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let request = 0;
    const load = async () => {
      const n = ++request;
      try {
        const [local, imported] = await Promise.all([listeningHistory(), api.youtubeHistory().catch(()=>({plays:[]}))]);
        const plays = [...local,...imported.plays];
        if (n === request) { setRows(recentPlays(plays)); setFailed(false); }
      } catch { if (n === request) setFailed(true); }
    };
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) setRows(old => old && recentPlays(old));
    }, 60000);
    window.addEventListener(historyChanged, load);
    document.addEventListener('visibilitychange', load);
    return () => {
      ++request;
      window.clearInterval(timer);
      window.removeEventListener(historyChanged, load);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);
  const byId = new Map(items.map(item => [item.track.key, item]));
  return <>
    <div className="queue__head">
      <h2 id="queue-h">Last 7 days <span className="count">{rows?.length}</span></h2>
      {actions}
    </div>
    {failed && <p role="alert">Could not load listening history.</p>}
    {!failed && !rows?.length && <p className="empty">{rows ? 'No songs played in the last 7 days.' : 'Loading history…'}</p>}
    {!!rows?.length && <ol className="recs" aria-label="Listening history">
      {rows.slice(0, limit).map((row, i) => {
        const item = row.id ? byId.get(row.id) : undefined;
        const replay = () => play(row, item);
        return <li className="rec history-row" key={row.at + '-' + i} onClick={playOnRowClick(replay)}>
          <span className="rec__art"><ImportedArt imported={row.imported} song={item?.track.artwork ? item.track : {
            title:row.title,artist:row.artist,artwork:row.artwork,provider:item?.track.provider,platform_id:item?.track.platform_id
          }}/></span>
          <div className="rec__text">
            <strong className="rec__title">{row.title}</strong>
            <span className="rec__artist">{row.artist || 'Unknown artist'}</span>
            <time className="note" dateTime={new Date(row.at).toISOString()}>{when.format(row.at)}</time>
          </div>
          <PlayDisc label={'Play ' + row.title} title="Play" onPlay={replay} />
        </li>;
      })}
    </ol>}
    {rows && limit < rows.length && <NextPage cursor={limit} load={() => setLimit(n => n + 40)}>Show more plays</NextPage>}
  </>;
}
