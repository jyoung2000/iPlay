import { useState } from 'react';
import { familyLabel, gradientOf, snapshotColor, type Snapshot } from './taste-view';

function entries(snapshot: Snapshot) {
  return snapshot.segs.filter((s) => Number.isFinite(s.share) && s.share > 0)
    .map((s) => ({ ...s, label: s.label ?? familyLabel(s.slug), color: s.color ?? snapshotColor(s.slug) }));
}

export function TasteHistory({ history, plays = false }: { history: Snapshot[]; plays?: boolean }) {
  // null follows the newest play. Keep the selected timestamp as new ones arrive.
  const [chosen, setChosen] = useState<number | null>(null);
  const index = chosen == null ? history.length - 1 : Math.max(0, history.findIndex((s) => s.t === chosen));
  const snapshot = history[index];
  if (history.length < 2 || !snapshot) return null;
  const when = new Date(snapshot.t);
  const active = entries(snapshot);
  const label = active.map((s) => s.label + (plays ? '' : ' ' + Math.round(s.share * 100) + '%')).join(' · ');
  const width = 100 / history.length;
  return <div className="sound__hist">
    <p className="sound__histh">Listening timeline <span>{history.length} {plays ? 'recent plays' : 'saved mixes'}</span></p>
    <div className="taste-history">
      <div className="taste-history__bands" aria-hidden="true">
        {history.map((s, i) => <span key={s.t + ':' + i} style={{ backgroundImage: gradientOf(entries(s)) }} />)}
        <i style={{ left: width * index + '%', width: width + '%' }} />
      </div>
      <input className="taste-history__scrub" type="range" min="0" max={history.length - 1} step="1" value={index}
        aria-label="Inspect taste history" aria-valuetext={[index + 1 + ' of ' + history.length, when.toLocaleString(), label].join(', ')}
        title={label}
        onChange={(e) => {
          const pos = e.target.valueAsNumber;
          setChosen(pos === history.length - 1 ? null : history[pos]!.t);
        }} />
    </div>
    <div className="taste-history__axis"><span>Earlier</span><span>Latest</span></div>
    <div className="taste-history__detail" aria-live="polite" aria-atomic="true">
      <time dateTime={when.toISOString()}>{when.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
      <span>{label}</span>
    </div>
  </div>;
}
