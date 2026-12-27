import { PlaylistLink, SharedPlaylist } from './PlaylistLink';
import { playlistSearch } from './engine/playlist-search';
import { usePageBack } from './navigation';
import { SongCard } from './card-cache-context';
import { radioTagBubbles, songTagBubbles } from './engine/display-tags';
import { radioSession } from './engine/radio-client';
import type { RadioStation } from './engine/radio';
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import { PencilGlyph } from './icons';
import { QueueTop } from './QueueTop';
import { LocalMusicImport } from './LocalMusicImport';
import { isBrowserSong, storedBrowserSongs } from './engine/browser-music';
import { localLibrary } from './engine/local-audio';

import { api, type AlbumSummary, type ArtistTarget, type Characteristics, type PlaylistSummary, type SavedItem, type Track } from './api';
import { Art } from './Art';
import { ListDownloadButton } from './ListDownloadBar';
import { MusicLoader } from './MusicLoader';
import { ListSaveButton } from './ListSaveButton';
import { albumFolderName } from './engine/list-save';
import { SaveMenu } from './SaveMenu';
import { SongStar, inPlaylist } from './SongStar';
import { SimilarGlyph } from './icons';
import { ALBUM_KIND } from './AlbumShelf';
import { SongCredits } from './SongCredits';
import { PLAYLIST_NAME_MAX } from './engine/playlists';
import type { CardCache } from './engine/queue-controls';
import { classNames, fmtDuration } from './util';

/** PLAYLIST-HEAD-001: the phone layout is Android only; Windows keeps the boxed header. */
const isPhone = (): boolean => typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
import { GenreBubbleView } from './Results';
import { TagStrip } from './TagStrip';
import { ListPlayButton, RowDownloadButton, RowPlayButton, playOnRowClick } from './RowPlay';
import { Marquee } from './Marquee';
import { ROW_COVER } from './row-cover';
import { listStrip } from './list-strip';
import './save-menu.css';
import './saved-lists.css';
import './list-strip.css';

interface Props {
  profile?: React.ReactNode;
  initialList?: string;
  saved: SavedItem[] | null;
  lists: PlaylistSummary[];
  onLists: (lists: PlaylistSummary[]) => void;
  /** `listId` is the list the play started from, so the engine can apply that list's rule. */
  onPreview: (track: Track, listId?: string) => void;
  /** SHUFFLE-START-001: play the whole saved album; the app chooses the song it starts on. */
  onPlayShared?: (tracks:Track[])=>void;
  onPlayAll?: (list: Track[], listId: string) => void;
  onRemoveSaved: (track: Track) => void;
  onDownload?: (track: Track) => void;
  /** Per-song cache state for the row rail; absent where there is no local downloader. */
  cacheOf?: (key: string) => CardCache | null;
  onVisibleList?: (id: string) => void;
  /** PLAYLIST-QUEUE-001: put this list in the now playing queue, its songs as the starting songs. */
  onUseAsQueue?: (id: string) => void;
  /** The list now in the now playing queue, if any. */
  queueListId?: string | null;
  /** ALBUM-OPEN-001: open the album a song is on. */
  onOpenAlbum?: ((t: Track) => void) | undefined;
  /** ALBUM-SAVE-001: open a saved album's full album page. */
  onOpenAlbumId?: ((id: string) => void) | undefined;
  /** ARTIST-PAGE-001: each artist named on a song opens that artist's page. */
  onOpenArtist?: ((t: ArtistTarget) => void) | undefined;
  /** ROW-UNIFY-001: Find similar sound, as on a Discover row. */
  onSimilar?: ((t: Track) => void) | undefined;
  similarBusy?: boolean;
}

const ALL = 'all';
const SAVED_NAME_KEY = 'jplay.saved-name.v1';
const DEFAULT_NAME = 'All saved';

/**
 * PLAYLISTS-001. Saved songs, plus the lists the listener makes out of them.
 *
 * The built-in collection can be renamed without changing which songs it contains.
 * There is deliberately no per-song "Add" button here: a single saved song is not a starting song,
 * and the owner asked for that control to go. A whole list can become the now playing queue instead,
 * and then every song in it is a starting song (PLAYLIST-QUEUE-001).
 */
export function SavedView({ profile, initialList, saved, lists, onLists, onPreview, onPlayAll, onPlayShared, onRemoveSaved, onDownload, cacheOf, onVisibleList, onUseAsQueue, queueListId, onOpenAlbum, onOpenAlbumId, onOpenArtist, onSimilar, similarBusy }: Props) {
  const [query, setQuery] = useState('');
  const [managing, setManaging] = useState<'options' | 'delete' | null>(null);
  const [allRemoved, setAllRemoved] = useState(() => {
    try { return localStorage.getItem(SAVED_NAME_KEY) === ''; } catch { return false; }
  });
  const [view, setView] = useState<string>(initialList ?? ALL);
  const [savedName, setSavedName] = useState(() => {
    try { return localStorage.getItem(SAVED_NAME_KEY)?.trim().slice(0, PLAYLIST_NAME_MAX) || DEFAULT_NAME; }
    catch { return DEFAULT_NAME; }
  });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  /** A chip pressed at the edge of a sideways row is brought fully into view, so the open list or
   *  album is never half off the card (ALBUM-SAVE-001; the lists row had the same flaw). */
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancelPress, []);
  const manage = (id: string) => {
    cancelPress();
    if (busy) return;
    setView(id);
    setRenaming(false);
    setCreating(false);
    setError(null);
    setManaging('options');
  };
  const chipActions = (id: string) => ({
    title: 'Hold or right-click for playlist options',
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); manage(id); },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); manage(id); }
    },
    onPointerDown: (e: React.PointerEvent) => {
      cancelPress();
      if (e.button !== 0) return;
      press.current = { x: e.clientX, y: e.clientY, timer: window.setTimeout(() => manage(id), 500) };
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) cancelPress();
    },
    onPointerLeave: cancelPress, onPointerCancel: cancelPress, onPointerUp: cancelPress,
  });
  const open = (id: string, chip: HTMLElement) => {
    if (view !== id) setManaging(null);
    setView(id);
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    chip.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: still ? 'auto' : 'smooth' });
  };
  usePageBack(() => {
    if (managing) setManaging(null);
    else if (menuFor) setMenuFor(null);
    else if (renaming) setRenaming(false);
    else if (creating) setCreating(false);
    else if (view !== ALL) setView(ALL);
    else return false;
    return true;
  });
  const newId = useId();
  const renameId = useId();

  const current = lists.find((l) => l.id === view) ?? null;
  useEffect(() => {
    const keys = current?.items.map(i => i.key).filter(isBrowserSong);
    if (!keys?.length) return;
    let live = true;
    // Read only the index for the badges. Prime two decks for the first play and skip.
    void storedBrowserSongs().then(stored => {
      if (!live) return;
      const present = keys.filter(key => stored.has(key));
      localLibrary.acceptBrowserFiles(present);
      for (const key of present.slice(0, 2)) void localLibrary.refresh(key);
    }).catch(() => {});
    return () => { live = false; };
  }, [current]);
  // ALBUM-SAVE-001: saved albums have their own row; the listener's own lists keep theirs.
  const search = useMemo(() => playlistSearch(lists, saved ?? [], savedName), [lists, saved, savedName]);
  const matches = search(query);
  const showAll = !allRemoved && matches(ALL);
  const ownLists = lists.filter((l) => !l.album && matches(l.id));
  const albums = lists.filter((l) => l.album && matches(l.id));
  const albumOf = current?.album ?? null;
  const pendingOf = (l: PlaylistSummary) => Number((l as PlaylistSummary & { genre_pending?: number }).genre_pending ?? 0);
  const looking = current ? pendingOf(current) : 0;
  // IMPORT-GENRES-001: while the engine is still looking up imported songs, read the lists again now
  // and then so their genres, covers and strips fill in without the listener doing anything.
  const anyPending = lists.some((l) => pendingOf(l) > 0);
  useEffect(() => {
    if (!anyPending) return;
    let live = true;
    const t = window.setInterval(() => {
      api.playlists().then((r) => live && onLists(r.lists), () => undefined);
    }, 4000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [anyPending, onLists]);
  useEffect(() => { onVisibleList?.(view); }, [view, onVisibleList]);
  useEffect(() => { setRenaming(false); setCreating(false); setName(''); }, [view]);

  // A list deleted elsewhere must not leave the page showing an empty mystery.
  useEffect(() => {
    if (view !== ALL && !lists.some((l) => l.id === view)) { setManaging(null); setView(ALL); }
  }, [lists, view]);

  const run = async (fn: () => Promise<{ lists: PlaylistSummary[] }>) => {
    setBusy(true);
    setError(null);
    try {
      onLists((await fn()).lists);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    const clean = name.trim();
    if (!clean) {
      setError('Give the list a name.');
      return;
    }
    if (await run(() => api.playlistEdit('create', { name: clean }))) {
      setName('');
      setCreating(false);
      // A new list is appended, so on a phone it lands past the right edge of the swipe row.
      requestAnimationFrame(() => {
        const el = scroller.current;
        if (el) el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' });
      });
    }
  };

  const rename = async () => {
    const clean = name.trim();
    if (!clean || busy) return;
    setQuery('');
    if (view === ALL) {
      try { localStorage.setItem(SAVED_NAME_KEY, clean); }
      catch { setError('Could not save the playlist name on this device.'); return; }
      setSavedName(clean);
      setName('');
      setRenaming(false);
      setError(null);
      return;
    }
    if (!current) return;
    if (await run(() => api.playlistEdit('rename', { id: current.id, name: clean }))) {
      setName('');
      setRenaming(false);
    }
  };

  const setCollectionVisible = (visible: boolean) => {
    try {
      if (visible) localStorage.removeItem(SAVED_NAME_KEY);
      else localStorage.setItem(SAVED_NAME_KEY, '');
    } catch { setError('Could not update this playlist.'); return; }
    setAllRemoved(!visible);
    setSavedName(DEFAULT_NAME);
    setManaging(null);
    setView(visible ? ALL : lists.find(l => !l.album)?.id ?? ALL);
    setQuery('');
  };
  const remove = async () => {
    if (!albumOf && managing !== 'delete') { setManaging('delete'); return; }
    if (view === ALL) { setCollectionVisible(false); return; }
    if (!current) return;
    if (await run(() => api.playlistEdit('delete', { id: current.id }))) {
      setManaging(null); setQuery(''); setView(ALL);
    }
  };

  // What the chosen view shows. A list holds keys, so its songs come from the saved rows where
  // possible and from the engine's own copy of the track otherwise.
  const byKey = new Map((saved ?? []).map((s) => [s.track.key, s.track]));
  // TAGS-SAME-001: a programme bookmark of the station playing shows what the radio player shows.
  const liveStationId = useSyncExternalStore(radioSession.subscribe, () => radioSession.get().station?.id ?? null);
  const liveIdentified = useSyncExternalStore(radioSession.subscribe, () => radioSession.get().identified);
  const liveCharacteristics = useSyncExternalStore(radioSession.subscribe, () => radioSession.get().characteristics ?? null);
  const liveRadio = { station: liveStationId ? { id: liveStationId } : null, identified: liveIdentified, characteristics: liveCharacteristics };
  const rows: { track: Track; played?: boolean; characteristics?: Characteristics }[] =
    current === null
      // TAGS-ALWAYS-001: the engine sends every saved song's genres worked out (as a Discover row).
      ? (saved ?? []).map((s) => ({ track: s.track, characteristics: s.characteristics }))
      : current.items
          // IMPORT-GENRES-001: an imported song's list copy carries the cover and genres it was given.
          .map((i) => ({ track: (String(i.track?.provider) === 'imported' ? i.track : byKey.get(i.key) ?? i.track) as Track | null, played: i.played, characteristics: (i as typeof i & { characteristics?: Characteristics }).characteristics }))
          .filter((r): r is { track: Track; played: boolean; characteristics: Characteristics | undefined } => Boolean(r.track));

  const showSongs = matches(view) && (view !== ALL || !allRemoved);
  const playable = rows.map(r => r.track).filter(t => t.kind !== 'radio-programme');
  return (
    <section className="card saved-library" aria-labelledby="saved-h">
      {/* SAVED-TOP-001 (owner, 2026-12-09): "Add a back to top button to saved, profile, and settings as well". */}
      <QueueTop headingId="saved-h" />
      <div className="saved-browser">
      <div className="queue__head">
        <h2 id="saved-h">My Music</h2>
      </div>
      {profile}
      <SharedPlaylist onPlay={onPlayShared} onSave={(updated,id)=>{onLists(updated);setView(id);setQuery('')}}/>
      <LocalMusicImport lists={lists} disabled={busy} onImported={(updated, id) => {
        onLists(updated);
        setQuery('');
        setManaging(null);
        setView(id);
      }} />

      <input className="field lists__search" type="search" value={query}
        aria-label="Search playlists by name, genre or subgenre" placeholder="Playlist name, genre or subgenre"
        onChange={e => { setQuery(e.target.value); setManaging(null); setRenaming(false); setCreating(false); }} />
      {query.trim() && !showAll && !ownLists.length && !albums.length && <p role="status" className="note">No matching playlists.</p>}
      <div className="lists" role="group" aria-label="Your saved lists">
        {/* One row on a phone, swiped sideways for the lists that do not fit. The create field is
            deliberately outside the scroller: a text input inside it would be unusable. */}
        <div className="lists__scroll" ref={scroller}>
          {showAll && <button
            {...chipActions(ALL)}
            className={classNames('lists__tab', view === ALL && 'is-on')}
            type="button"
            aria-pressed={view === ALL}
            onClick={e => open(ALL, e.currentTarget)}
          >
            <Glyph name={view === ALL ? 'heart-filled' : 'heart'} size={13} /> {savedName}
            <span className="lists__count">{saved?.length ?? 0}</span>
          </button>}
          {ownLists.map((l) => (
            <button
              key={l.id}
              {...chipActions(l.id)}
              className={classNames('lists__tab', view === l.id && 'is-on')}
              type="button"
              aria-pressed={view === l.id}
              onClick={(e) => open(l.id, e.currentTarget)}
            >
              {l.name}
              <span className="lists__count">{l.count}</span>
              {/* LIST-STRIP-001: the list's colour strip, from its songs' genres (empty until any has one). */}
              <ListStripBar tracks={l.items.map((i) => i.track)} />
            </button>
          ))}
          {!creating && !query.trim() && !managing && (
            <button className="lists__add" type="button" onClick={() => { setRenaming(false); setCreating(true); setName(''); setError(null); }}>
              <Glyph name="add" size={13} /> New list
            </button>
          )}
        </div>
      </div>

      {allRemoved && !query && <button type="button" className="linkbtn" onClick={() => setCollectionVisible(true)}>Restore All saved</button>}
      {managing && !albumOf && (
        <div className="lists__bar" role="group" aria-label="Playlist options" onKeyDown={e => { if (e.key === 'Escape') setManaging(null); }}>
          {managing === 'delete' ? <>
            <span>Delete “{current?.name ?? savedName}”? {current ? 'Your songs and other playlists will stay.' : 'This removes the playlist from My Music. Your likes stay and you can restore All saved.'}</span>
            <button type="button" className="linkbtn linkbtn--bad" disabled={busy} onClick={() => void remove()}>Confirm delete</button>
          </> : <>
            <strong>{current?.name ?? savedName}</strong>
            <button type="button" className="iconbtn" title="Rename" aria-label="Rename" onClick={() => { setManaging(null); setName(current?.name ?? savedName); setRenaming(true); }}><PencilGlyph /></button>
            <button type="button" className="linkbtn linkbtn--bad" onClick={() => setManaging('delete')}>Delete playlist</button>
          </>}
          <button type="button" className="linkbtn" autoFocus disabled={busy} onClick={() => setManaging(null)}>Cancel</button>
        </div>
      )}
      {albums.length > 0 && (
        <div className="lists lists--albums" role="group" aria-label="Your saved albums">
          <h3 className="lists__h">Albums</h3>
          <div className="lists__scroll">
            {albums.map((l) => (
              <button
                key={l.id}
                className={classNames('lists__tab lists__album', view === l.id && 'is-on')}
                type="button"
                aria-pressed={view === l.id}
                aria-label={`${l.name} by ${l.album!.artist}, ${l.count} ${l.count === 1 ? 'song' : 'songs'}`}
                onClick={(e) => open(l.id, e.currentTarget)}
              >
                <Art src={l.album!.artwork} size={44} />
                <span className="lists__album-text">
                  <span className="lists__album-title">{l.name}</span>
                  <span className="lists__album-artist">{l.album!.artist}</span>
                </span>
                <span className="lists__count">{l.count}</span>
                <ListStripBar tracks={l.items.map((i) => i.track)} />
              </button>
            ))}
          </div>
        </div>
      )}

      {error && <p className="banner banner--bad" role="alert">{error}</p>}
      {creating && (
        <div className="lists__create">
          <label className="vh" htmlFor={newId}>
            New list name
          </label>
          <input
            id={newId}
            className="field"
            autoFocus
            value={name}
            maxLength={PLAYLIST_NAME_MAX}
            placeholder="Late night"
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void create();
              }
              if (e.key === 'Escape') {
                setCreating(false);
                setName('');
                setError(null);
              }
            }}
          />
          <button className="push" type="button" disabled={busy || !name.trim()} onClick={() => void create()}>
            Create
          </button>
          <button className="linkbtn" type="button" onClick={() => { setCreating(false); setName(''); setError(null); }}>
            Cancel
          </button>
        </div>
      )}

      {showSongs && <>
      {current && albumOf && (
        <div className="lists__bar lists__bar--album">
          <p className="lists__state">
            {[ALBUM_KIND[albumOf.kind as AlbumSummary['kind']] ?? 'Album', albumOf.artist, albumOf.year].filter(Boolean).join(' · ')}
          </p>
          {onUseAsQueue && current.count > 0 && (
            queueListId === current.id ? (
              <span className="lists__inqueue">In your now playing queue</span>
            ) : (
              <button className="push" type="button" title="Replace your now playing queue with this album. Every song in it becomes a starting song, and new music is found from them. You can bring your queue back." onClick={() => onUseAsQueue(current.id)}>
                Play as my queue
              </button>
            )
          )}
          {current.count > 0 && <ListSaveButton tracks={rows.map((r) => r.track)} kind="album" name={albumFolderName(current.name, albumOf.artist)} label={`the album ${current.name}`} />}
          {onOpenAlbumId && (
            <button className="linkbtn" type="button" onClick={() => onOpenAlbumId(albumOf.id)}>
              Open album
            </button>
          )}
          <button className="linkbtn linkbtn--bad" type="button" disabled={busy} onClick={() => void remove()}>
            Remove album
          </button>
        </div>
      )}

      {!managing && !albumOf && (current || (view === ALL && renaming)) && (
        <div className={classNames('lists__bar', !renaming && isPhone() && 'lists__bar--head')}>
          {renaming || !current ? (
            <>
              <label className="vh" htmlFor={renameId}>
                Rename {current?.name ?? savedName}
              </label>
              <input
                id={renameId}
                className="field"
                autoFocus
                value={name}
                maxLength={PLAYLIST_NAME_MAX}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void rename();
                  }
                  if (e.key === 'Escape') setRenaming(false);
                }}
              />
              <button className="push" type="button" disabled={busy || !name.trim()} onClick={() => void rename()}>
                Save name
              </button>
              <button className="linkbtn" type="button" onClick={() => setRenaming(false)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              {/* Why this list is or is not asking for more songs — the owner's rule, stated. */}
              <p className="lists__state">
                {current.count === 0
                  ? 'Empty. Like a song and pick this list to fill it.'
                  : current.discovery_ready
                    ? 'You have played everything here, so discovery may add to it.'
                    : `${current.unplayed} of ${current.count} still to play. Discovery waits until you have heard them all.`}
              </p>
              {onUseAsQueue && current.count > 0 && (
                queueListId === current.id ? (
                  <span className="lists__inqueue">In your now playing queue</span>
                ) : (
                  isPhone() ? (
                    /* PLAYLIST-HEAD-001: on the phone, Play is an icon inline with Download; its words stay for screen readers. */
                    <button className="iconbtn lists__play" type="button" title="Play as my queue: replace your now playing queue with this list. Every song in it becomes a starting song, and new music is found from them." onClick={() => onUseAsQueue(current.id)}>
                      <Glyph name="play" size={14} /><span className="vh">Play as my queue</span>
                    </button>
                  ) : (
                    <button className="push push--default" type="button" title="Replace your now playing queue with this list. Every song in it becomes a starting song, and new music is found from them. You can bring your queue back." onClick={() => onUseAsQueue(current.id)}>
                      <Glyph name="play" size={12} /> Play as my queue
                    </button>
                  )
                )
              )}
              {/* LIST-SAVE-FOLDER-001: the whole list, downloaded into a folder of its own. */}
              {current.count > 0 && <ListSaveButton icon={isPhone()} tracks={rows.map((r) => r.track)} kind="list" name={current.name} label={`“${current.name}”`} />}
              {!isPhone() && (
                <>
                  <button className="linkbtn linkbtn--bad" type="button" disabled={busy} onClick={() => void remove()}>
                    Delete list
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}

      {current && current.count > 0 && (
        <ListStripBar tracks={current.items.map((i) => i.track)} header pending={looking} />
      )}

      {!managing && current && !albumOf && !renaming && isPhone() && (
        <div className="lists__manage">
          <button className="linkbtn linkbtn--bad" type="button" disabled={busy} onClick={() => void remove()}>
            Delete list
          </button>
        </div>
      )}

      </>}
      </div>
      {showSongs ? <div className="saved-queue">
        <div className="queue__head">
          <h2 className="saved-queue__title"><span>{current?.name ?? savedName}</span> <span className="count">{rows.length}</span></h2>
          {(playable.length > 0 || !albumOf) && (
            <div className="queue__actions">
              {playable.length > 0 && <ListPlayButton list={view} tracks={playable} cacheOf={cacheOf} className="iconbtn queue__play"
                label={albumOf ? 'Play album' : current ? 'Play ' + current.name : savedName === DEFAULT_NAME ? 'Play all saved songs' : 'Play ' + savedName}
                onClick={() => onPlayAll ? onPlayAll(playable, view) : onPreview(playable[0]!, view)}>
                <Glyph name="play" size={14} />
              </ListPlayButton>}
              {!albumOf && !renaming && !creating && !managing && (
                <button className="iconbtn" type="button" aria-label="Rename" title="Rename"
                  onClick={() => { setRenaming(true); setName(current?.name ?? savedName); setError(null); }}>
                  <PencilGlyph />
                </button>
              )}
              <PlaylistLink key={view} list={view} name={current?.name ?? savedName} tracks={playable}/>
              {playable.length > 0 && <ListDownloadButton tracks={playable} label={current?.name ?? (savedName === DEFAULT_NAME ? 'all saved songs' : savedName)} />}
            </div>
          )}
        </div>
      {saved == null ? (
        <MusicLoader />
      ) : rows.length === 0 ? (
        <p className="empty">{current ? 'Nothing in this list yet.' : 'Songs you like appear here.'}</p>
      ) : (
        <ul key={view} aria-label={current?.name ?? savedName} className="well tracks tracks--saved">
          {rows.map(({ track, played, characteristics }, index) => {
            // IMPORT-GENRES-001 / SAVED-GENRES-001: every saved song the engine placed shows its genre bubbles.
            // RADIO-GENRES-001: a programme bookmark shows what its station broadcasts (a format, not a song genre).
            const station = (track as Track & { radio_station?: RadioStation }).radio_station;
            const bubbles = track.kind === 'radio-programme' && station
              ? radioTagBubbles(station, liveRadio.station?.id === station.id ? liveRadio : undefined)
              : songTagBubbles(characteristics, track.tags);
            return (
            <SongCard key={track.key} id={track.key} lookup={cacheOf}>{cache => (
            <li key={track.key} className="track" data-dl={cache?.state} onClick={playOnRowClick(() => onPreview(track, current?.id))}
              style={cache ? ({ '--dl': `${cache.progress}%` } as CSSProperties) : undefined}>
              {cache && (
                <span className="rec__dl" data-dl={cache.state} data-indeterminate={cache.indeterminate || undefined}>
                  <span className="rec__dl-rail" aria-hidden="true" />
                  <span className="sr">{cache.keptText ? `${cache.text}. ${cache.keptText}.` : `${cache.text}.`}</span>
                </span>
              )}
              <span aria-hidden="true" className="saved-queue__number">{index + 1}</span>
              <Art src={track.artwork} size={ROW_COVER} />
              <div className="track__text">
                <Marquee className="track__title" title={track.title}>{track.title}</Marquee>
                <SongCredits track={track} onOpenAlbum={onOpenAlbum} onOpenArtist={onOpenArtist} />
                {bubbles.length > 0 && (
                  <TagStrip className="rec__facts list-strip__facts">
                    {bubbles.map((g) => <GenreBubbleView key={g.label} bubble={g} />)}
                  </TagStrip>
                )}
              </div>
              {current && (
                <span className={classNames('track__played', played && 'is-on')}>
                  {played ? 'Played' : 'Not played'}
                </span>
              )}
              {track.duration != null && <span className="saved-queue__duration">{fmtDuration(track.duration)}</span>}
              <span className="track__actions">
                {/* ROW-UNIFY-001 / STAR-MENU-001 (owner, 2026-11-19): the Discover row's order - Play, star
                    (the saved-list menu), X, Download, Find similar - so the three lists work alike. */}
                <RowPlayButton track={track} cache={cache} onPlay={() => onPreview(track, current?.id)} />
                <button
                  className={classNames('iconbtn', menuFor === track.key && 'is-on')}
                  type="button"
                  aria-expanded={menuFor === track.key}
                  aria-label={`Choose lists for ${track.title}${inPlaylist(track.key, lists) ? ' — saved to a playlist' : ''}`}
                  title="Save to lists"
                  onClick={() => setMenuFor(menuFor === track.key ? null : track.key)}
                >
                  <SongStar on={menuFor === track.key} saved={inPlaylist(track.key, lists)} />
                </button>
                {/* A saved album keeps the album's songs (ALBUM-SAVE-001); it is removed whole. */}
                {!albumOf && <button
                  className="iconbtn"
                  type="button"
                  aria-label={current ? `Remove ${track.title} from ${current.name}` : `Remove ${track.title} from My Music`}
                  title={current ? `Remove from ${current.name}` : 'Remove from My Music'}
                  onClick={() => {
                    if (current) void run(() => api.playlistEdit('remove', { id: current.id, key: track.key }));
                    else onRemoveSaved(track);
                  }}
                >
                  <Glyph name="close" size={14} />
                </button>}
                {onDownload && <RowDownloadButton track={track} cache={cache} onDownload={onDownload} />}
                {onSimilar && (
                  <button className="iconbtn rec__similar" type="button" onClick={() => onSimilar(track)} disabled={similarBusy} aria-label={`Find similar sound to ${track.title}`} title="Find similar sound">
                    <SimilarGlyph size={16} />
                  </button>
                )}
              </span>
              {menuFor === track.key && (
                <div className="track__savemenu">
                  <SaveMenu songKey={track.key} title={track.title} lists={lists} onLists={onLists} onClose={() => setMenuFor(null)} />
                </div>
              )}
            </li>
            )}</SongCard>
            );
          })}
        </ul>
      )}
      </div> : <div className="saved-queue saved-queue--prompt">
        <p className="empty">Select a playlist to see its songs.</p>
      </div>}
    </section>
  );
}

/**
 * LIST-STRIP-001: a list's colour strip - the Sound card's gradient (same palette, same mapping)
 * drawn from the list's songs' stated genres. Neutral and labelled honestly until any song has one.
 */
function ListStripBar({ tracks, header = false, pending = 0 }: { tracks: (Track | null)[]; header?: boolean; pending?: number }) {
  const s = listStrip(tracks);
  const words = s.gradient
    ? `Genre mix: ${s.label}${s.placed < s.songs ? ` (${s.placed} of ${s.songs} songs placed)` : ''}`
    : pending > 0 ? 'Genre mix: looking up genres' : `Genre mix: ${s.label.toLowerCase()}`;
  return (
    <span
      className={classNames('list-strip', header && 'list-strip--header', !s.gradient && 'list-strip--empty')}
      role="img"
      aria-label={words}
      title={words}
      style={s.gradient ? ({ '--list-strip': s.gradient } as CSSProperties) : undefined}
    />
  );
}
