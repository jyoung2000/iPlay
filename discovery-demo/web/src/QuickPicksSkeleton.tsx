import { useState, type ReactNode } from 'react';
import { REFRESH_ARROW_PATH, REFRESH_ARROW_STROKE } from './icons';
import './quick-picks.css';

export const QUICK_TITLE = 'Quick picks';
export const ARTIST_TITLE = 'New from favorite artists';

function PickRefresh({title,busy,refresh}:{title:string; busy:boolean; refresh?: () => void}) {
  // Local picks can refresh in a single frame. Complete one full turn on
  // a tap, then keep turning only while the library is still working.
  const [turning, setTurning] = useState(false);
  return <button className="iconbtn pick-grid__refresh" type="button" aria-label={'Refresh ' + title}
    title={'Refresh ' + title} disabled={busy} onClick={() => {setTurning(true); refresh?.();}}>
    <svg className="pick-grid__arrow" viewBox="0 0 24 24" width="24" height="24" fill="none"
      stroke="currentColor" strokeWidth={REFRESH_ARROW_STROKE} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false" data-turning={busy || turning || undefined}
      onAnimationIteration={() => {if (!busy) setTurning(false);}}>
      {/* The ring is centred at (12,12). The arrowhead stays within its 4–20 bounds. */}
      <path d={REFRESH_ARROW_PATH}/>
    </svg>
  </button>;
}

/** The lazy fallback and the live shelves share the exact header, cover
 * aspect ratio, text line boxes and row gaps at every breakpoint. */
export function PickGridFrame({title, detail, busy = true, count = 0, refresh, empty, children}: {
  title: string; detail?: string; busy?: boolean; count?: number; refresh?: () => void;
  empty?: string; children?: ReactNode;
}) {
  return <section className="pick-grid" aria-label={title} aria-busy={busy}>
    <header>
      <div><h2>{title}</h2><p aria-live="polite">{busy && !count ? 'Finding songs…' : detail}</p></div>
      <PickRefresh title={title} busy={busy} refresh={refresh}/>
    </header>
    {count || busy ? <div className="pick-grid__songs">
      {children}
      {busy && Array.from({length: 9 - count}, (_, index) =>
        <span key={index} className="pick-song pick-song--skeleton" aria-hidden="true">
          <span className="pick-song__cover" />
          <strong>&nbsp;</strong>
          <span className="pick-song__artist">&nbsp;</span>
        </span>)}
    </div> : <p className="pick-grid__empty" role="status">{empty}</p>}
  </section>;
}

export function QuickPicksSkeleton() {
  return <div className="discover-picks">
    <PickGridFrame title={QUICK_TITLE} />
    <PickGridFrame title={ARTIST_TITLE} />
  </div>;
}
