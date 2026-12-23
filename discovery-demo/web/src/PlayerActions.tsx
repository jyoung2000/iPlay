import { useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Glyph } from '@now-playing/aqua-ui/icons';
import type { FeedbackKind, PlaylistSummary } from './api';
import type { FeedbackFlags } from './Results';
import { SongStar, inPlaylist } from './SongStar';
import { SimilarGlyph } from './icons';
import { SaveMenu } from './SaveMenu';
import './play-state.css';

export type PlayerDownloadState = 'idle' | 'working' | 'done' | 'error';
export interface TrackActionProps {
  songKey?: string;
  /** STAR-MENU-001: the song's title for the save menu's heading. */
  songTitle?: string;
  lists?: PlaylistSummary[];
  /** STAR-MENU-001: with this, the star opens the saved-list menu (as on every song row). */
  onLists?: (lists: PlaylistSummary[]) => void;
  flags: FeedbackFlags;
  downloadState: PlayerDownloadState;
  downloadPercent?: number | null;
  downloadAvailable: boolean;
  onFeedback: (kind: FeedbackKind) => Promise<void>;
  onDownload: () => Promise<boolean>;
  onDownloads: () => void;
  /** PLAYER-SIMILAR-001: Find similar songs for the song playing; absent = no button (nothing to compare). */
  onSimilar?: () => void;
  similarBusy?: boolean;
  /** DOCK-CENTRE-001: draw only these buttons (the phone row splits them either side of play). */
  only?: readonly ('star' | 'dislike' | 'download' | 'similar')[];
  /** ALBUM-NO-X-001: an album is playing, so there is no Dislike (X). */
  noDislike?: boolean;
  /** PLAYER-TRUTH-001: the player shows the song still sounding while the chosen one opens; these wait. */
  held?: boolean;
}

/** These controls stay with the current song, not whichever row happens to be focused. */
export function PlayerActions({ flags, songKey, songTitle, lists, onLists, downloadState, downloadPercent, downloadAvailable, onFeedback, onDownload, onDownloads, onSimilar, similarBusy, only, noDislike, held }: TrackActionProps) {
  const has = (b: 'star' | 'dislike' | 'download' | 'similar') => (b !== 'dislike' || !noDislike) && (!only || only.includes(b));
  const saved = inPlaylist(songKey, lists);
  const [feedbackBusy, setFeedbackBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const [menu, setMenu] = useState(false);
  const [menuBottom, setMenuBottom] = useState(120);
  const group = useRef<HTMLDivElement | null>(null);
  /** STAR-MENU-001 (owner, 2026-11-19): "the star icon ... brings up the saved playlist submenu, even if
   *  its pressed via player controls". A first press stars the song; every press opens the menu, and a
   *  starred song is unstarred from the menu, the same as a song row. */
  const star = () => {
    if (!onLists || !songKey) { void feedback(flags.like ? 'unlike' : 'like'); return; }
    if (menu) { setMenu(false); return; }
    if (!flags.like) void feedback('like');
    const np = group.current?.closest('.np')?.getBoundingClientRect();
    setMenuBottom(np ? Math.max(8, Math.round(window.innerHeight - np.top + 8)) : 120);
    setMenu(true);
  };
  const busy = starting || downloadState === 'working';
  const percent = downloadState === 'working' && typeof downloadPercent === 'number' && Number.isFinite(downloadPercent)
    ? Math.min(100, Math.max(0, Math.round(downloadPercent))) : null;
  const feedback = async (kind: FeedbackKind) => {
    if (pending.current) return;
    pending.current = true;
    setFeedbackBusy(true);
    setError('');
    try { await onFeedback(kind); }
    catch { setError('Could not save. Try again.'); }
    finally { pending.current = false; setFeedbackBusy(false); }
  };
  const download = async () => {
    if (starting) return;
    if (downloadState === 'done' || downloadState === 'working' || !downloadAvailable) { onDownloads(); return; }
    setStarting(true);
    setError('');
    try { if (!(await onDownload())) setError('Download failed. Open Settings → Downloads to retry.'); }
    catch { setError('Download failed. Open Settings → Downloads to retry.'); }
    finally { setStarting(false); }
  };
  const menuOn = Boolean(onLists && songKey);
  const starLabel = menuOn
    ? `${flags.like ? 'Liked: choose lists for this song' : 'Like this song and choose lists'}${saved ? ' — saved to a playlist' : ''}`
    : `${flags.like ? 'Unlike this song' : 'Like this song'}${saved ? ' — saved to a playlist' : ''}`;
  return <div className={held ? 'np__track-actions np__actions-held' : 'np__track-actions'} role="group" aria-label="This song" ref={group} aria-disabled={held || undefined}>
    {has('star') && <button className="quiet-control" type="button" aria-label={starLabel} title={saved ? 'Saved to a playlist' : flags.like ? 'Liked — choose lists' : 'Like and choose lists'} aria-pressed={Boolean(flags.like)} aria-expanded={menuOn ? menu : undefined} disabled={feedbackBusy} onClick={star}><SongStar on={Boolean(flags.like)} saved={saved} size={17} /></button>}
    {has('dislike') && <button className="quiet-control" type="button" aria-label={flags.dislike ? 'Undo dislike for this song' : 'Dislike this song'} aria-pressed={Boolean(flags.dislike)} disabled={feedbackBusy} title={flags.dislike ? 'Disliked' : 'Not for me'} onClick={() => void feedback(flags.dislike ? 'undislike' : 'dislike')}><Glyph name="close" size={17} /></button>}
    {has('download') && <button className="quiet-control" type="button" aria-label={busy ? 'Downloading: view progress' : downloadState === 'done' ? 'Downloaded: view file' : downloadState === 'error' ? 'Retry song download' : 'Download this song'} data-download-state={busy ? 'working' : downloadState}
      aria-busy={busy || undefined} data-progress={busy || undefined} data-moving={(busy && !percent) || undefined}
      title={busy ? (percent === null ? 'Downloading' : `Downloading, ${percent}%`) : undefined}
      style={busy ? ({ '--dl': String(percent ?? 0) } as CSSProperties) : undefined}
      disabled={starting} onClick={() => void download()}>
      <Glyph name={downloadState === 'done' ? 'check' : 'download'} size={17} />
    </button>}
    {/* PLAYER-SIMILAR-001 (owner, 2026-11-19): inline with the other controls, the same icon as a song row and the car. */}
    {onSimilar && has('similar') && <button className="quiet-control" type="button" aria-label={similarBusy ? 'Finding similar songs…' : 'Find similar songs to this one'} title={similarBusy ? 'Finding similar songs…' : 'Find similar songs'} aria-busy={similarBusy || undefined} disabled={similarBusy} onClick={onSimilar}>
      <SimilarGlyph size={17} />
      {similarBusy && <span className="action-progress" aria-hidden="true" />}
    </button>}
    {error && <span className="np__action-error" role="status">{error}</span>}
    {menu && onLists && songKey && typeof document !== 'undefined' && createPortal(
      <div className="np__savemenu" style={{ '--np-menu-bottom': `${menuBottom}px` } as React.CSSProperties}>
        <SaveMenu songKey={songKey} title={songTitle ?? 'this song'} lists={lists ?? []} onLists={onLists} onClose={() => setMenu(false)}
          onUnstar={flags.like ? () => void feedback('unlike') : undefined} />
      </div>, document.body)}
  </div>;
}
