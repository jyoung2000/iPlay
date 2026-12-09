/**
 * ARTIST-FAV-001 (owner, 2026-11-21): "let the user favorite and star artist to have their discovery algorithim and
 * find my next favorite button ... take these artist into account ... let the user see and edit their artist list in
 * the settings".
 */
import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { api, type ArtistSummary, type ArtistTarget } from './api';
import { Art } from './Art';
import { Glyph } from '@now-playing/aqua-ui/icons';
import { favArtistsStore } from './fav-artists-store';
import { ArtistHeartGlyph } from './icons';
import { CardIcon } from './ProfileFilter';
import { SearchField, matchesQuery } from './SearchField';
import './fav-artists.css';

const useStarred = (name: string): boolean => useSyncExternalStore(favArtistsStore.subscribe, () => favArtistsStore.has(name));

/**
 * The star beside an artist page's Play button, and on an artist in the search results (`row`). Black and white until
 * tapped, then a blue disc with a filled white star (ARTIST-STAR-LOOK-001).
 */
export function ArtistStarButton({ artist, row = false }: { artist: { id: string; name: string; picture: string | null; fans?: number | null }; row?: boolean }) {
  const starred = useStarred(artist.name);
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (starred) await favArtistsStore.remove(artist.name);
      else await favArtistsStore.add({ name: artist.name, pageId: artist.id, fans: artist.fans ?? null, picture: artist.picture });
    } catch { /* the star keeps its last known state */ } finally { setBusy(false); }
  };
  return (
    <button type="button" className={row ? 'iconbtn artist__star artist__star--row' : 'push artist__star'} aria-pressed={starred} disabled={busy}
      aria-label={starred ? `Unstar ${artist.name}` : `Star ${artist.name}: your discovery takes this artist into account`}
      title={starred ? `Starred: Find my next favorite takes ${artist.name} into account` : `Star ${artist.name}`}
      onClick={() => void toggle()}>
      <Glyph name={starred ? 'heart-filled' : 'heart'} size={16} />
    </button>
  );
}

/**
 * PLAYER-ARTIST-HEART-001 (owner, 2026-11-22): in the player, where the volume was, "a button and icon to heart the
 * current playing artist on the song and add them to your listening algorithim". One press stars every artist
 * credited on what is playing (the active algorithm's starred artists, which discovery takes into account); it shows
 * as on once all of them are starred, and a press then takes them off again.
 */
export function PlayingArtistHeart({ artists, variant = 'quiet' }: { artists: readonly string[]; variant?: 'quiet' | 'icon' }) {
  const names = artists.map((n) => n.trim()).filter(Boolean);
  const sig = names.join('\n');
  // A primitive, as useSyncExternalStore needs: true once every artist of the song is starred.
  const starred = useSyncExternalStore(favArtistsStore.subscribe, () => names.length > 0 && names.every((n) => favArtistsStore.has(n)));
  const [busy, setBusy] = useState(false);
  useEffect(() => { setBusy(false); }, [sig]);
  const toggle = async () => {
    if (busy || !names.length) return;
    setBusy(true);
    try {
      if (starred) for (const n of names) await favArtistsStore.remove(n);
      else for (const n of names) if (!favArtistsStore.has(n)) await favArtistsStore.add({ name: n });
    } catch { /* the heart keeps its last known state */ } finally { setBusy(false); }
  };
  const who = names.join(', ');
  const label = !names.length ? 'Star the artist: no artist is known for what is playing'
    : starred ? `Unstar ${who}`
    : `Star ${who}: your discovery takes ${names.length === 1 ? 'this artist' : 'these artists'} into account`;
  return (
    <button type="button" className={`${variant === 'icon' ? 'iconbtn' : 'quiet-control'} artist-heart`} aria-pressed={starred} disabled={busy || !names.length}
      aria-label={label} title={!names.length ? 'No artist known' : starred ? `Starred: Find my next favorite takes ${who} into account` : `Star ${who}`}
      onClick={() => void toggle()}>
      <span className="artist-heart__disc"><ArtistHeartGlyph size={17} on={starred} /></span>
    </button>
  );
}

/**
 * Every starred artist of the active algorithm, as rows on the Profile tab: their picture, a name that opens their
 * artist page, and the button that takes them off the list (ARTIST-FAV-ALGO-001). The search sits above the list and
 * does both jobs — it narrows the list to the names typed, and it finds real artists to add, carrying the right
 * artist and its size (ARTIST-ADD-SEARCH-001).
 *
 * ARTIST-LIST-PROFILE-001 (owner, 2026-12-09): "move the your artist section from settings to profile, add the
 * searchbar ontop and have each artist be row in a scrollable list with a max height, also add the artist image and
 * link to there artist page in the row". The list scrolls inside its own box instead of running the page long.
 */
export function FavArtistsCard({ query = '', onOpenArtist }: {
  /** The Profile's own search bar: it narrows every card, this one included (PROFILE-FILTER-001). */
  query?: string;
  /** Opens an artist's page; the row's name is that link. */
  onOpenArtist?: (target: ArtistTarget) => void;
}) {
  const all = useSyncExternalStore(favArtistsStore.subscribe, favArtistsStore.get);
  const algName = useSyncExternalStore(favArtistsStore.subscribe, favArtistsStore.algorithmName);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<ArtistSummary[]>([]);
  const id = useId();
  const list = all.filter((a) => matchesQuery(query, a.name) && matchesQuery(typed, a.name));
  const addArtist = async (a: { name: string; pageId?: string | null; fans?: number | null; picture?: string | null }) => {
    setError(null);
    try { await favArtistsStore.add(a); setTyped(''); setFound([]); } catch { setError(`${a.name} could not be added. Try again.`); }
  };
  const add = async () => {
    const n = typed.trim();
    if (!n) return;
    const exact = found.find((a) => a.name.trim().toLowerCase() === n.toLowerCase());
    await addArtist(exact ? { name: exact.name, pageId: exact.id, fans: exact.fans ?? null, picture: exact.picture } : { name: n });
  };
  // As you type, real artists are suggested (picture and fans), so the star carries the right artist and its size.
  const words = typed.trim();
  useEffect(() => {
    if (words.length < 2) { setFound([]); return; }
    const c = new AbortController();
    const t = window.setTimeout(() => {
      Promise.resolve().then(() => api.searchArtists(words, c.signal)).then((r) => { if (!c.signal.aborted) setFound(r.artists.slice(0, 5)); }, () => undefined);
    }, 350);
    return () => { window.clearTimeout(t); c.abort(); };
  }, [words]);
  const suggestions = found.filter((a) => !favArtistsStore.has(a.name));
  return (
    <section className="card fav-artists" aria-labelledby={id}>
      <div className="card__head">
        <CardIcon section="artists" />
        <h2 id={id}>Your artists</h2>
        <span className="note">
          {algName ? `Starred for “${algName}”` : 'Starred artists'}
          {all.length ? ` · ${list.length === all.length ? all.length : `${list.length} of ${all.length}`}` : ''}
        </span>
      </div>
      {/* ARTIST-LIST-PROFILE-001: the search bar sits above the list, in the app's own search-box look. */}
      <SearchField id={`${id}-q`} label="Search or add an artist" placeholder="Search or add an artist" value={typed}
        onChange={setTyped} onSubmit={() => void add()} className="fav-artists__search" />
      {suggestions.length > 0 && (
        <ul className="well tracks fav-artists__found" aria-label="Artists to add">
          {suggestions.map((a) => (
            <li key={a.id} className="track album-row">
              <span className="artist-pic"><Art src={a.picture} size={44} /></span>
              <span className="track__text">
                <span className="track__title">{a.name}</span>
                <span className="track__meta">Artist{a.detail ? ` · ${a.detail}` : ''}</span>
              </span>
              <button type="button" className="iconbtn artist__star artist__star--row"
                aria-label={`Add ${a.name} to your artists`} title={`Add ${a.name}`}
                onClick={() => void addArtist({ name: a.name, pageId: a.id, fans: a.fans ?? null, picture: a.picture })}>
                <Glyph name="heart" size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {list.length === 0 ? (
        <p className="note fav-artists__empty" role="status">
          {all.length ? 'No starred artist matches.' : 'No starred artists yet. Star one on its artist page, or search for one above.'}
        </p>
      ) : (
        <ul className="tracks fav-artists__rows" aria-label="Your starred artists">
          {list.map((a) => (
            <li key={a.name} className="track album-row fav-artists__row">
              <button type="button" className="album-row__open fav-artists__open"
                aria-label={`Open the artist ${a.name}`} title={`Open the artist ${a.name}`}
                onClick={() => onOpenArtist?.({ ...(a.pageId ? { id: a.pageId } : {}), name: a.name })}>
                <span className="artist-pic"><Art src={a.picture} size={44} /></span>
                <span className="track__text">
                  <span className="track__title fav-artists__name">{a.name}</span>
                  <span className="track__meta">{a.fans ? `Artist · ${a.fans.toLocaleString()} fans` : 'Artist'}</span>
                </span>
              </button>
              <button type="button" className="iconbtn fav-artists__remove" aria-label={`Remove ${a.name} from your artists`} title={`Remove ${a.name}`}
                onClick={() => void favArtistsStore.remove(a.name).catch(() => setError(`${a.name} could not be removed. Try again.`))}>
                <Glyph name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="note" role="alert">{error}</p>}
    </section>
  );
}
