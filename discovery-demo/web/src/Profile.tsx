import { NextPage } from './NextPage';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Glyph } from '@now-playing/aqua-ui/icons';
import { api, type ArtistTarget, type Profile, type Settings } from './api';
import { ListeningChoices } from './MusicSync';
import { QueueTop } from './QueueTop';
import { CardIcon, PROFILE_SECTIONS, ProfileFilter, SECTION_LABEL, matchesQuery, toggleSection, type ProfileSection } from './ProfileFilter';
import { favArtistsStore } from './fav-artists-store';
import { classNames, fmtBytes, ledgerLabel } from './util';
import { TastePicker, type TrailPoint } from './TastePicker';
import { familyName, placeGenre, placeSong } from './taste-map';
import { Art } from './Art';
import { AlgorithmManager } from './AlgorithmManager';
import { FavArtistsCard } from './FavArtists';
import { PARAM_FIELDS, formulaText, getParam } from './engine/algorithms';
import { useAlgorithmLabel, useAlgorithms } from './useAlgorithms';
import { useAlgorithmDraft } from './useAlgorithmDraft';
import './algorithm-manager.css';

/** What each scoring factor means, in the words the rest of the app uses. */
const FACTOR_TEXT: Record<string, [string, string]> = {
  audio: ['Sound', 'How close the 30-second preview sounds to a starting song (audio model).'],
  genre: ['Genre', 'Shared genres with a starting song.'],
  artist: ['Artist', 'Same artist as a starting song, or one the services call related.'],
  provider: ['Services', 'How high the music services ranked it as related to a starting song.'],
  feedback: ['Your feedback', 'Likes, saves, full listens, skips and dislikes on this song and artist.'],
  tempo: ['Tempo', 'BPM close to a starting song (half and double time count as close).'],
  freshness: ['New', 'Released recently, when the source gives a real date.'],
  novelty: ['Discovery', 'An artist that is not already in your starting songs.'],
  taste: ['Listening taste', 'Genres and tempo learned from what you finish and what you skip.'],
};

const KIND_LABEL: Record<string, string> = {
  complete: 'Full listens',
  qualified: 'Part listens',
  replay: 'Replays',
  skip: 'Skips',
  like: 'Likes',
  save: 'Saves',
  dislike: 'Dislikes',
  hide: 'Hidden',
};

const TIER_LABEL: Record<string, string> = { strong: 'Close match', related: 'Related', emerging: 'New artist', experimental: 'Wildcard' };

const LIMIT_LABEL: Record<string, string> = {
  feedback_half_life_days: 'Feedback counts half after (days)',
  taste_half_life_days: 'Taste counts half after (days)',
  max_per_artist: 'Songs per artist in one list',
  artist_skip_threshold: 'Skipped songs before an artist sinks',
  exposure_penalty: 'Penalty per time already shown',
  exposure_penalty_max: 'Largest repeat penalty',
  coverage_floor: 'Score kept with thin evidence',
  best_seed_share: 'Weight of the best-matching starting song',
  new_release_days: 'New release window (days)',
  audio_candidates_per_request: 'Songs compared by sound per run',
};

const TIMING_LABEL: Record<string, string> = {
  profile_ms: 'Reading starting songs',
  gather_ms: 'Asking the services',
  metadata_ms: 'First list ready',
  total_ms: 'Finished',
};

/** TASTE-MAP-POP-001: how one song was played, for its card on the taste map. */
const PLAYED_AS: Record<string, string> = { complete: 'Played in full', qualified: 'Played in part', replay: 'Replayed', skip: 'Skipped', like: 'Liked', save: 'Saved', dislike: 'Disliked', hide: 'Hidden' };

function fmtListen(sec: number): string {
  if (sec < 60) return `${sec} s`;
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
function fmtWhen(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** A bar from the centre: right and accented for positive, left and red for negative. */
function SignedBar({ value, max, label }: { value: number; max: number; label: string }) {
  const w = max > 0 ? Math.min(50, (Math.abs(value) / max) * 50) : 0;
  return (
    <span className="sbar" role="img" aria-label={label}>
      <span className={classNames('sbar__fill', value < 0 && 'is-neg')} style={value < 0 ? { right: '50%', width: `${w}%` } : { left: '50%', width: `${w}%` }} />
    </span>
  );
}

function Bar({ value, label }: { value: number; label: string }) {
  return (
    <span className="pbar" role="img" aria-label={label}>
      <span className="pbar__fill" style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </span>
  );
}

/** What the running engine is using for one algorithm parameter (the Now column). */
function engineNow(p: Profile, path: string): number | undefined {
  const [group, key] = path.split('.');
  const f = p.formula;
  if (group === 'seedWeights') return f.affinity.factors.find((x) => x.factor === key)?.weight;
  if (group === 'globalWeights') return f.affinity.global.find((x) => x.factor === key)?.weight;
  return ({ bestSeedShare: f.affinity.best_seed_share, tasteWeight: f.taste.weight, coverageFloor: f.coverage.floor, exposurePerShow: f.exposure.per_show, exposureMax: f.exposure.max } as Record<string, number>)[path];
}

/** "Your algorithm": everything the recommender tracks, what it learned, and how it uses it. Read-only. */
export function ProfileView({ onOpenArtist, home, account, settings, onSettings, onSaved, onMusicChanged, managePresets }: {
  home?: React.ReactNode; account?: React.ReactNode; onOpenArtist?: (target: ArtistTarget) => void;
  settings?: Settings|null; onSettings?: (patch:Partial<Settings>)=>void;
  onSaved?: (next:Settings)=>void; onMusicChanged?:()=>void; managePresets?:boolean;
} = {}) {
  const [p, setP] = useState<Profile | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  // PROFILE-FILTER-001: the search bar's words and the icon row's chosen kinds. Nothing chosen shows everything.
  const [q, setQ] = useState('');
  const [mapEpoch, resetMap] = useState(0);
  const [sections, setSections] = useState<ReadonlySet<ProfileSection>>(() => new Set<ProfileSection>(managePresets?['algorithm']:[]));
  const show = (s: ProfileSection) => sections.size === 0 || sections.has(s);
  const starred = useSyncExternalStore(favArtistsStore.subscribe, favArtistsStore.get);
  // ALGO-MANAGER-001: the same active algorithm Settings shows; its numbers drive the formula below.
  const algs = useAlgorithms(null);
  const alg = algs.active;
  const algorithmLabel = useAlgorithmLabel();
  // ALGO-FORM-001: the unsaved edits of the form above, so this card never contradicts it.
  const draft = useAlgorithmDraft(alg);

  const load = () => {
    setBusy(true);
    setErr(null);
    api
      .profile()
      .then(setP, (e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  };
  // PROFILE-FRESH-001 (owner, 2026-12-06, "why is the refresh button on the profile tab"): there is none. The tab reads
  // the profile when it opens and again whenever the app comes back to the front, so what it shows is current.
  useEffect(() => {
    load();
    const again = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => { document.removeEventListener('visibilitychange', again); window.removeEventListener('focus', again); };
  }, []);
  const filtering = !!q || sections.size > 0;
  const accountShown=!!account && (!filtering||(!sections.size&&matchesQuery(q,'profile account sign in name password email sync code devices linked library saved music folders preload')));
  const [depth,setDepth]=useState(1);
  useEffect(()=>setDepth(1),[q,sections]);
  const nextSection=sections.size?PROFILE_SECTIONS.find(k=>!sections.has(k)):undefined;
  const filter = <>
    <ProfileFilter home={home} query={q} onQuery={setQ} selected={sections}
      onReset={() => { setQ(''); setSections(new Set()); resetMap(n => n + 1) }}
      onToggle={(s) => setSections((cur) => toggleSection(cur, s))} />
    {account&&<select aria-label="Profile sections" className="field setting-directory" value="" onChange={event=>{
      const key=event.target.value;
      setQ('');setSections(new Set(PROFILE_SECTIONS.filter(k=>k===key)));
      if(key==='account')requestAnimationFrame(()=>{
        const panel=document.getElementById('music-server');
        panel?.querySelector<HTMLButtonElement>('.profile-expand[aria-expanded=false]')?.click();
        panel?.scrollIntoView?.({block:'start'});
      });
    }}>
      <option value="">All profile sections…</option>
      <option value="account">Profile, sync and devices</option>
      {PROFILE_SECTIONS.map(k=><option key={k} value={k}>{SECTION_LABEL[k].name}</option>)}
    </select>}
    {accountShown && account}
  </>;
  // The algorithm form answers to its own words: the algorithms' names and every parameter's label and meaning.
  const algorithmMatches = matchesQuery(q, 'algorithm listening preset sources remove history likes spotify youtube music', ...algs.all.map(algorithmLabel), ...PARAM_FIELDS.flatMap((f) => [f.label, f.meaning]));
  const manager = show('algorithm') && algorithmMatches ? <AlgorithmManager state={algs} onChanged={load} onSaved={onSaved} /> : null;

  if (!p) {
    return (
      <div className="profile">
        {/* PROFILE-TOP-001 (owner, 2026-12-09): "Add a back to top button to saved, profile, and settings as well". */}
        <QueueTop headingId="pf-h" />
        {filter}
        <section className="card" aria-labelledby="pf-h">
          <div className="card__head"><CardIcon section="activity" /><h2 id="pf-h">Listening overview</h2></div>
          {err ? <p className="state state--bad">{err}</p> : <p className="state">Loading listening history…</p>}
        </section>
      </div>
    );
  }

  const t = p.tracked;
  const gMax = Math.max(0.01, ...p.taste.genres.map((g) => Math.abs(g.score)));
  // TASTE-ACCURACY-001: only the genres the listener actually KEPT are drawn as their taste.
  // `taste.genres` filters on Math.abs(score), so it carries avoided genres too; plotting those
  // alongside the kept ones put genres the listener had only ever skipped on their own taste map.
  const keptGenres = p.taste.genres.filter((g) => g.score > 0);
  const placedAll = keptGenres.map((g) => ({ g, at: placeGenre(g.name) }));
  const placed = placedAll.flatMap(({ g, at }) =>
    at
      ? [
          {
            hue: at.hue,
            bpm: at.bpm,
            // A family word places at its band centre; say so rather than naming a subgenre the
            // listener may never have played.
            label: at.broad
              ? `${g.label} (anywhere in ${familyName(at.family)}): score ${g.score}`
              : `${g.label} (${at.sub.name}): score ${g.score}`,
          },
        ]
      : [],
  );
  const unplaced = placedAll.length - placed.length;
  // Where the field should open, so the reading under it describes the listener from the first
  // frame instead of a hardcoded point in the Electronic band. A genre they actually named wins
  // over a bare family word: opening on the middle of the hip-hop band reads out whichever
  // subgenre happens to sit there, which is the same mistake in a smaller form. Only if they have
  // no named subgenre at all does the strongest family placement stand in.
  const strongestBy = (pick: (broad: boolean) => boolean) =>
    placedAll.reduce<{ hue: number; bpm: number; score: number } | null>((best, { g, at }) => {
      if (!at || !pick(at.broad)) return best;
      return !best || g.score > best.score ? { hue: at.hue, bpm: at.bpm, score: g.score } : best;
    }, null);
  const focus = strongestBy((broad) => !broad) ?? strongestBy(() => true);
  // The last ten DISTINCT songs played, oldest first, on the same field. One song on repeat was
  // ten tiles of one cover (the owner: "the same cover art over and over"); now it is one tile, at
  // its latest play. A song with no known genre or tempo cannot be placed.
  const seenKeys = new Set<string>();
  const distinctNewestFirst = p.played.filter((s) => {
    if (seenKeys.has(s.key)) return false;
    seenKeys.add(s.key);
    return true;
  });
  const playedOldestFirst = distinctNewestFirst.slice(0, 10).reverse();
  const trail: TrailPoint[] = [];
  const notPlaced: string[] = [];
  for (const s of playedOldestFirst) {
    const at = placeSong(s.genre_names, s.bpm);
    if (at) trail.push({ hue: at.hue, bpm: at.bpm, label: `${s.title} (${Math.round(at.bpm)} BPM)`, art: s.artwork, title: s.title, artist: s.artist, genres: s.genres, kind: PLAYED_AS[s.kind] ?? KIND_LABEL[s.kind] ?? s.kind, when: fmtWhen(s.ts), radio: s.radio });
    else notPlaced.push(s.title);
  }
  const aMax = Math.max(0.01, ...p.artists.map((a) => Math.abs(a.score)));
  const albums = p.albums ?? [];
  const alMax = Math.max(0.01, ...albums.map((a) => Math.abs(a.score)));
  const sMax = Math.max(0.01, ...p.songs.map((s) => Math.abs(s.score)));
  const run = p.last_run;

  // PROFILE-FILTER-001: what each card has left once the typed words and the chosen kinds apply.
  const tiles = ([
    ['Starting songs', p.seeds.length],
    ['Events recorded', t.events],
    ['Songs played', t.songs_played],
    ['Heard on radio', t.radio_listens ?? 0],
    ['Listening time', fmtListen(t.listened_sec)],
    ['Artists heard', t.artists],
    ['Shown in lists', `${t.impressions.shown}`],
    ['Songs analysed by sound', t.vectors],
    ['Excluded or hidden', p.excluded + p.hidden],
  ] as const).filter(([k]) => matchesQuery(q, k));
  const kinds = Object.entries(KIND_LABEL).filter(([, l]) => matchesQuery(q, l));
  const summaryShown = show('activity') && (tiles.length > 0 || kinds.length > 0 || matchesQuery(q, 'your algorithm', 'events', 'songs shown'));
  const genresShown = p.taste.genres.filter((g) => matchesQuery(q, g.label, g.name));
  const tasteShown = show('taste') && (!q || genresShown.length > 0 || matchesQuery(q, 'listening taste', 'tempo', 'bpm'));
  const playedShown = playedOldestFirst.filter((s) => matchesQuery(q, s.title, s.artist, ...s.genres));
  const mapShown = show('taste') && (!q || playedShown.length > 0 || matchesQuery(q, 'taste map'));
  const starredShown = starred.filter((a) => matchesQuery(q, a.name));
  const favShown = show('artists') && (!q || starredShown.length > 0 || matchesQuery(q, 'your artists', 'starred'));
  const artistsMatches = show('artists') ? p.artists.filter((a) => matchesQuery(q, a.name)) : [];
  const artistsShown = artistsMatches.slice(0,20*depth);
  const albumsMatches = show('albums') ? albums.filter((a) => matchesQuery(q, a.name, a.artist)) : [];
  const albumsShown = albumsMatches.slice(0,12*depth);
  const songsMatches = show('songs') ? p.songs.filter((s) => matchesQuery(q, s.title, s.artist)) : [];
  const songsShown = songsMatches.slice(0,25*depth);
  const formulaRows = PARAM_FIELDS.filter((f) => matchesQuery(q, f.label, f.meaning));
  const formulaShown = show('algorithm') && (!q || formulaRows.length > 0 || matchesQuery(q, 'recommendation formula', algorithmLabel(alg)));
  const weightsShown = p.algorithm.weights.filter((w) => matchesQuery(q, ...(FACTOR_TEXT[w.factor] ?? [w.factor, ''])));
  const scoredShown = show('algorithm') && (!q || weightsShown.length > 0 || matchesQuery(q, 'how songs are scored', ...Object.values(LIMIT_LABEL), ...Object.values(TIER_LABEL)));
  const seedsShown = p.seeds.filter((s) => matchesQuery(q, s.title, s.artist, ...s.genres));
  const runShown = show('algorithm') && (!q || matchesQuery(q, 'last discovery run', ...Object.values(TIER_LABEL), ...Object.values(TIMING_LABEL)));
  const recentShown = p.recent.filter((e) => matchesQuery(q, e.title, e.artist, KIND_LABEL[e.kind] ?? e.kind));
  const activityShown = show('activity') && (!q || recentShown.length > 0 || matchesQuery(q, 'recent activity'));
  const rawShown = show('activity') && (!q || matchesQuery(q, 'raw data', 'json'));
  const kindShown: Record<ProfileSection, boolean> = {
    taste: tasteShown || mapShown,
    artists: favShown || artistsShown.length > 0,
    albums: albumsShown.length > 0,
    songs: songsShown.length > 0 || (show('songs') && seedsShown.length > 0),
    algorithm: manager !== null || formulaShown || scoredShown || runShown,
    activity: summaryShown || activityShown || rawShown,
  };
  const anyShown = accountShown || PROFILE_SECTIONS.some((k) => kindShown[k]);
  // PROFILE-EMPTY-001 (owner: "the album button doesnt load anything"): a chosen kind with nothing to show says why.
  const emptyKinds = q ? [] : PROFILE_SECTIONS.filter((k) => sections.has(k) && !kindShown[k]);

  const copy = () => {
    const text = JSON.stringify(p, null, 2);
    const done = (ok: boolean) => {
      setCopied(ok ? 'Copied' : 'Copy failed');
      window.setTimeout(() => setCopied(null), 1500);
    };
    // Fallback for WebViews and unfocused windows where the async clipboard is refused.
    const legacy = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      ta.remove();
      return ok;
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => done(true),
        () => done(legacy()),
      );
    } else done(legacy());
  };

  return (
    <div className="profile">
      {/* PROFILE-TOP-001: the same button once the Your algorithm heading has scrolled away. */}
      <QueueTop headingId="pf-h" />
      {filter}
      {!anyShown && q && <p className="pfilter__none" role="status">Nothing in your algorithm matches “{q}”.</p>}
      {emptyKinds.map((k) => (
        <section className="card" key={k} aria-labelledby={`pf-empty-${k}`}>
          <div className="card__head"><CardIcon section={k} /><h2 id={`pf-empty-${k}`}>{SECTION_LABEL[k].name}</h2></div>
          <p className="note" role="status">{SECTION_LABEL[k].empty}</p>
        </section>
      ))}
      {summaryShown && (
      <section className="card" aria-labelledby="pf-h">
        <div className="card__head">
          <CardIcon section="activity" /><h2 id="pf-h">Listening overview</h2>
        </div>
        {tiles.length > 0 && (
        <div className="tiles" role="list" aria-label="What is tracked">
          {tiles.filter(([k]) => filtering || ['Songs played', 'Listening time', 'Artists heard', 'Heard on radio'].includes(k)).map(([k, v]) => (
            <div className="tile" role="listitem" key={k}>
              <span className="tile__v">{v}</span>
              <span className="tile__k">{k}</span>
            </div>
          ))}
        </div>
        )}
        <details className="profile-counts" open={filtering}>
          <summary>Listening details</summary>
        <dl className="kv">
          {!filtering && tiles.filter(([k]) => !['Songs played', 'Listening time', 'Artists heard', 'Heard on radio'].includes(k)).map(([k, v]) =>
            <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          {kinds.map(([k, l]) => (
            <div key={k}>
              <dt>{l}</dt>
              <dd>{t.counts[k] ?? 0}</dd>
            </div>
          ))}
          {!q && (
            <>
              <div>
                <dt>First event</dt>
                <dd>{fmtWhen(t.first)}</dd>
              </div>
              <div>
                <dt>Latest event</dt>
                <dd>{fmtWhen(t.last)}</dd>
              </div>
              <div>
                <dt>Songs shown (last {t.impressions.window_days} days)</dt>
                <dd>{t.impressions.songs}</dd>
              </div>
            </>
          )}
        </dl>
        </details>
      </section>
      )}

      {mapShown && (
      <section className="card" aria-labelledby="pf-map">
        <div className="card__head">
          <CardIcon section="taste" /><h2 id="pf-map">Taste map</h2>
        </div>
        <p className="note map-guide">Colors show genres. Faster songs sit higher. Drag the circle to explore.
          {trail.length ? ' Select a song for details. The latest one has a ring.' : ' Play songs to see them here.'}</p>
        <TastePicker key={mapEpoch} placed={placed} trail={trail} focus={focus} />
        {p.played.length > 0 && <details className="map-history" open={filtering}>
          <summary>Recent plays ({p.played.length})</summary>
          <p className="note">Oldest to newest{unplaced > 0 ? ' · Some genres could not be mapped' : ''}</p>
          <ol className="plog">
            {playedShown.map((s) => { const i = playedOldestFirst.indexOf(s); return (
              <li key={`${s.ts}-${s.key}-${i}`} className="plog__row">
                <span className="plog__when">{i + 1}</span>
                <Art src={s.artwork} size={28} />
                <span className={classNames('fact', `plog__kind--${s.kind}`)}>{KIND_LABEL[s.kind] ?? s.kind}</span>
                <span className="plog__what">
                  {s.title}
                  {s.artist ? ` — ${s.artist}` : ''}
                  <span className="note">
                    {' '}
                    {s.radio ? '· radio ' : ''}
                    {s.bpm !== null ? `· ${s.bpm} BPM` : '· no tempo'}
                    {s.genres.length ? ` · ${s.genres.join(', ')}` : ' · no genre'}
                  </span>
                </span>
                {s.listened !== null && <span className="plog__len">{fmtListen(Math.round(s.listened))}</span>}
              </li>
            ); })}
          </ol>
        {notPlaced.length > 0 && !q && (
          <p className="note">Not on the map (no known genre, or no genre with a tempo): {notPlaced.join(', ')}.</p>
        )}
        </details>}
      </section>
      )}

      {tasteShown && (
      <section className="card" aria-labelledby="pf-taste">
        <div className="card__head">
          <CardIcon section="taste" /><h2 id="pf-taste">Listening taste</h2>
          {p.taste.events > 0 && <span className="note">{p.taste.events} {p.taste.events === 1 ? 'event' : 'events'} · {p.taste.positives} kept · {p.taste.negatives} skipped</span>}
        </div>
        {p.taste.events === 0 ? (
          <p className="note">Play, skip or like songs to see your favorite genres and tempos.</p>
        ) : (
          <>
            <dl className="kv">
              <div>
                <dt>Tempo you keep</dt>
                <dd>{p.taste.bpm !== null ? `${p.taste.bpm} BPM${p.taste.bpm_used ? '' : ' (not used yet: too few songs)'}` : 'not known yet'}</dd>
              </div>
              <div>
                <dt>Tempo you skip</dt>
                <dd>{p.taste.skip_bpm !== null ? `${p.taste.skip_bpm} BPM` : '—'}</dd>
              </div>
            </dl>
            {genresShown.length > 0 && (
              <table className="ptable">
                <caption>Genres, from liked to avoided</caption>
                <thead>
                  <tr>
                    <th scope="col">Genre</th>
                    <th scope="col">Kept</th>
                    <th scope="col">Skipped</th>
                    <th scope="col" className="ptable__bar">
                      Score
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {genresShown.map((g) => (
                    <tr key={g.name}>
                      <th scope="row">{g.label}</th>
                      <td>{g.plays}</td>
                      <td>{g.skips}</td>
                      <td className="ptable__bar">
                        <div className="pcell">
                        <SignedBar value={g.score} max={gMax} label={`${g.label} ${g.score > 0 ? 'liked' : g.score < 0 ? 'avoided' : 'neutral'}, score ${g.score}`} />
                        <span className="num">{g.score > 0 ? `+${g.score}` : g.score}</span>
                      </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </section>
      )}

      {manager && settings && onSettings && <div className="card">
        <ListeningChoices activeOnly settings={settings} save={onSettings} onChanged={()=>{load();onMusicChanged?.()}}/>
      </div>}
      {manager && <details className="profile-fold" open={filtering}><summary>Customize recommendations</summary>{manager}</details>}
      {favShown && <FavArtistsCard query={q} onOpenArtist={onOpenArtist} />}

      {(artistsShown.length > 0 || albumsShown.length > 0 || songsShown.length > 0) && (
        <section className="card" aria-labelledby="pf-fb">
          <div className="card__head">
            <CardIcon section={artistsShown.length > 0 ? 'artists' : albumsShown.length > 0 ? 'albums' : 'songs'} />
            <h2 id="pf-fb">{[artistsShown.length > 0 && 'Artists', albumsShown.length > 0 && 'Albums', songsShown.length > 0 && 'Songs'].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1')}</h2>
            <span className="note">Feedback scores</span>
          </div>
          {artistsShown.length > 0 && (
            <table className="ptable ptable--scores">
              <caption>Artists</caption>
              <tbody>
                {artistsShown.map((a) => (
                  <tr key={a.name}>
                    <th scope="row">
                      <span className="ptable__title">{a.name}</span>
                      {a.liked && <span className="ptable__facts"><span className="fact">favourite</span></span>}
                    </th>
                    <td className="ptable__bar">
                      <div className="pcell">
                      <SignedBar value={a.score} max={aMax} label={`${a.name} score ${a.score}`} />
                      <span className="num">{a.score > 0 ? `+${a.score}` : a.score}</span>
                    </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {albumsShown.length > 0 && (
            <table className="ptable ptable--scores">
              <caption>Albums</caption>
              <tbody>
                {albumsShown.map((a) => (
                  <tr key={a.key}>
                    <th scope="row">
                      <span className="ptable__title">{a.name}</span>
                      <span className="ptable__sub">{a.artist}</span>
                    </th>
                    <td className="ptable__bar">
                      <div className="pcell">
                      <SignedBar value={a.score} max={alMax} label={`${a.name} score ${a.score}`} />
                      <span className="num">{a.score > 0 ? `+${a.score}` : a.score}</span>
                    </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {songsShown.length > 0 && (
            <table className="ptable ptable--scores">
              <caption>Songs</caption>
              <tbody>
                {songsShown.map((s) => (
                  <tr key={s.key}>
                    <th scope="row">
                      <span className="ptable__title">{s.title}</span>
                      <span className="ptable__sub">{s.artist}</span>
                      {(s.excluded || s.hidden) && (
                        <span className="ptable__facts">
                          {s.excluded && <span className="fact">never suggested again</span>}
                          {s.hidden && <span className="fact">hidden for 30 days</span>}
                        </span>
                      )}
                    </th>
                    <td className="ptable__bar">
                      <div className="pcell">
                      <SignedBar value={s.score} max={sMax} label={`${s.title} score ${s.score}`} />
                      <span className="num">{s.score > 0 ? `+${s.score}` : s.score}</span>
                    </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <details className="profile-fold profile-technical" open={filtering}>
        <summary>How recommendations work</summary>
      {formulaShown && (
      <section className="card algo" aria-labelledby="pf-formula">
        <div className="card__head">
          <CardIcon section="algorithm" /><h2 id="pf-formula">Recommendation formula</h2>
          <span className="note">“{algorithmLabel(alg)}” · Value is set, Now is in use</span>
        </div>
        {draft.unsaved && (
          <p className="note" role="status">
            Showing unsaved changes to “{algorithmLabel(alg)}”. The Now column changes when they are saved.
          </p>
        )}
        <pre className="formula algo__formula" aria-label={`Formula of ${algorithmLabel(alg)} as scored`}>{formulaText(draft.shown)}</pre>
        <div className="algo__scroll">
          <table className="ptable algo__table">
            <thead>
              <tr>
                <th scope="col">Parameter</th>
                <th scope="col">Value</th>
                <th scope="col">Now</th>
                <th scope="col">Meaning</th>
              </tr>
            </thead>
            <tbody>
              {formulaRows.map((f) => (
                <tr key={f.path}>
                  <th scope="row">{f.label}</th>
                  <td>{getParam(draft.shown.params, f.path)}</td>
                  <td>{engineNow(p, f.path) ?? '—'}</td>
                  <td>{f.meaning}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">Final step</th>
                <td colSpan={3}>
                  <code>{draft.shown.finalFormula}</code>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      )}

      {scoredShown && (
      <section className="card" aria-labelledby="pf-algo">
        <div className="card__head">
          <CardIcon section="algorithm" /><h2 id="pf-algo">How songs are scored</h2>
          <span className="note">{pct(p.algorithm.settings.adventurous)} adventurous{p.algorithm.settings.fresh ? ' · new releases on' : ''}</span>
        </div>
        {weightsShown.length > 0 && (
        <table className="ptable">
          <thead>
            <tr>
              <th scope="col">Factor</th>
              <th scope="col">Base</th>
              <th scope="col">Now</th>
              <th scope="col" className="ptable__bar">
                Share
              </th>
            </tr>
          </thead>
          <tbody>
            {weightsShown.map((w) => {
              const [name, help] = FACTOR_TEXT[w.factor] ?? [w.factor, ''];
              return (
                <tr key={w.factor}>
                  <th scope="row">
                    <span className="ptable__title">{name}</span>
                    <span className="ptable__sub">{help}</span>
                  </th>
                  <td>{w.base}</td>
                  <td>{w.effective}</td>
                  <td className="ptable__bar">
                    <div className="pcell">
                    <Bar value={w.share} label={`${name} ${pct(w.share)} of the score`} />
                    <span className="num">{pct(w.share)}</span>
                  </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        )}
        {!q && (
        <>
        <p className="note">Listening taste is blended in last at {pct(alg.params.tasteWeight)}, once you have played something.</p>
        <dl className="kv">
          {Object.entries(p.algorithm.tiers).map(([k, v]) => (
            <div key={k}>
              <dt>{TIER_LABEL[k] ?? k} share of a list</dt>
              <dd>{pct(v)}</dd>
            </div>
          ))}
          <div>
            <dt>New songs per discovery</dt>
            <dd>{p.algorithm.settings.queue_size}</dd>
          </div>
          <div>
            <dt>Audio matching</dt>
            <dd>{p.algorithm.settings.audio ? 'on' : 'off'}</dd>
          </div>
          {Object.entries(p.algorithm.limits).map(([k, v]) => (
            <div key={k}>
              <dt>{LIMIT_LABEL[k] ?? k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <dl className="kv">
          {Object.entries(p.algorithm.feedback_weights)
            .filter(([k]) => k !== 'seed')
            .map(([k, v]) => (
              <div key={k}>
                <dt>{KIND_LABEL[k] ?? k}: song score / taste</dt>
                <dd>
                  {v > 0 ? `+${v}` : v} / {(p.algorithm.taste_weights[k] ?? 0) > 0 ? `+${p.algorithm.taste_weights[k]}` : (p.algorithm.taste_weights[k] ?? 0)}
                </dd>
              </div>
            ))}
        </dl>
        </>
        )}
      </section>
      )}

      {show('songs') && seedsShown.length > 0 && (
        <section className="card" aria-labelledby="pf-seeds">
          <div className="card__head">
            <CardIcon section="songs" /><h2 id="pf-seeds">Starting songs</h2>
            <span className="note">{seedsShown.length === p.seeds.length ? p.seeds.length : `${seedsShown.length} of ${p.seeds.length}`}</span>
          </div>
          <table className="ptable">
            <tbody>
              {seedsShown.map((s) => (
                <tr key={s.key}>
                  <th scope="row">
                    <span className="ptable__title">{s.title}</span>
                    <span className="ptable__sub">{s.artist}</span>
                  </th>
                  <td className="ptable__facts">
                    {s.bpm !== null && <span className="fact">{s.bpm} BPM</span>}
                    {s.genres.map((g) => (
                      <span className="fact" key={g}>
                        {g}
                      </span>
                    ))}
                    {s.emphasis !== 1 && <span className="fact">weight ×{s.emphasis}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {runShown && (
      <section className="card" aria-labelledby="pf-run">
        <div className="card__head">
          <CardIcon section="algorithm" /><h2 id="pf-run">Last discovery run</h2>
          {run && <span className="note">{fmtWhen(run.at)}</span>}
        </div>
        {!run ? (
          <p className="note">No run yet. Press “Find my next favorite” on Discover.</p>
        ) : (
          <>
            <p className="note">
              {fmtWhen(run.at)}: {run.candidates ?? '?'} candidates gathered, {run.songs} chosen
              {run.asked ? ` of ${run.asked} asked` : ''}
              {run.pool !== null ? `; ${run.pool} kept for live re-ranking while you listen` : ''}.
            </p>
            {run.score && (
              <dl className="kv">
                <div>
                  <dt>Best score</dt>
                  <dd>{run.score.top}</dd>
                </div>
                <div>
                  <dt>Median score</dt>
                  <dd>{run.score.median}</dd>
                </div>
                <div>
                  <dt>Lowest score</dt>
                  <dd>{run.score.low}</dd>
                </div>
                {Object.entries(run.tiers).map(([k, v]) => (
                  <div key={k}>
                    <dt>{TIER_LABEL[k] ?? k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
                {Object.entries(run.evidence).map(([k, v]) => (
                  <div key={`e-${k}`}>
                    <dt>Evidence: {k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            )}
            {run.factors.length > 0 && (
              <table className="ptable">
                <caption>Average factor value across the list (0 to 1), and for how many songs it was known</caption>
                <tbody>
                  {run.factors.map((f) => {
                    const name = FACTOR_TEXT[f.factor]?.[0] ?? f.factor;
                    return (
                      <tr key={f.factor}>
                        <th scope="row">{name}</th>
                        <td>
                          {f.known}/{f.of}
                        </td>
                        <td className="ptable__bar">
                          <div className="pcell">
                          <Bar value={f.mean} label={`${name} average ${f.mean}`} />
                          <span className="num">{f.mean}</span>
                        </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <dl className="kv">
              {run.sources.map((s) => (
                <div key={s.name}>
                  <dt>{ledgerLabel(s.name)}</dt>
                  <dd title={s.detail ?? ''}>
                    {s.state}
                    {s.count !== null ? ` · ${s.count}` : ''}
                  </dd>
                </div>
              ))}
              {Object.entries(run.audio)
                .filter(([, v]) => typeof v === 'number')
                .map(([k, v]) => (
                  <div key={`a-${k}`}>
                    <dt>Sound: {k.replace(/_/g, ' ')}</dt>
                    <dd>{String(v)}</dd>
                  </div>
                ))}
              {Object.entries(run.timings)
                .filter(([k]) => k in TIMING_LABEL)
                .map(([k, v]) => (
                  <div key={`t-${k}`}>
                    <dt>{TIMING_LABEL[k]}</dt>
                    <dd>{(v / 1000).toFixed(1)} s</dd>
                  </div>
                ))}
              {Object.entries(run.transfer).map(([k, v]) => (
                <div key={`x-${k}`}>
                  <dt>Downloaded: {k}</dt>
                  <dd>{fmtBytes(v)}</dd>
                </div>
              ))}
            </dl>
            {(run.audio.skipped || run.audio.stopped) && <p className="note">{run.audio.skipped || run.audio.stopped}</p>}
          </>
        )}
      </section>

      )}

      </details>
      {activityShown && (
      <section className="card" aria-labelledby="pf-recent">
        <div className="card__head">
          <CardIcon section="activity" /><h2 id="pf-recent">Recent activity</h2>
          <span className="note">{recentShown.length === p.recent.length ? `Last ${p.recent.length}` : `${recentShown.length} of ${p.recent.length}`}</span>
        </div>
        {p.recent.length === 0 ? (
          <p className="note">No events yet.</p>
        ) : (
          <ol className="plog">
            {recentShown.map((e, i) => (
              <li key={`${e.ts}-${i}`}>
                <span className="plog__when">{fmtWhen(e.ts)}</span>
                <span className={classNames('fact', `plog__kind--${e.kind}`)}>{KIND_LABEL[e.kind] ?? e.kind}</span>
                <span className="plog__what">
                  {e.title}
                  {e.artist ? ` — ${e.artist}` : ''}
                  {e.radio ? <span className="note"> · radio</span> : null}
                </span>
                {e.listened !== null && <span className="plog__len">{fmtListen(Math.round(e.listened))}</span>}
              </li>
            ))}
          </ol>
        )}
      </section>
      )}

      {rawShown && <details className="profile-fold" open={filtering}><summary>Export listening data</summary>
      {rawShown && (
      <section className="card" aria-labelledby="pf-raw">
        <div className="card__head">
          <CardIcon section="activity" /><h2 id="pf-raw">Raw data</h2>
          {/* PROFILE-UNIFORM-001: Copy is an icon button; the word it would have shown is read out instead. */}
          <span className="note" role="status" aria-live="polite">{copied ?? ''}</span>
          <button className="iconbtn" type="button" onClick={copy} aria-label={copied ?? 'Copy profile JSON'} title="Copy JSON">
            <Glyph name="copy" size={16} />
          </button>
        </div>
        <details>
          <summary>Show the profile exactly as the recommender sees it</summary>
          <pre className="raw">{JSON.stringify(p, null, 2)}</pre>
        </details>
      </section>
      )}
      </details>}
      {(artistsMatches.length>artistsShown.length||albumsMatches.length>albumsShown.length||songsMatches.length>songsShown.length)
        ? <NextPage cursor={depth} load={()=>setDepth(n=>n+1)}>More profile results</NextPage>
        : nextSection&&!q&&<NextPage cursor={nextSection} scrollOnly load={()=>setSections(current=>toggleSection(current,nextSection))}>
            Continue to {SECTION_LABEL[nextSection].name}
          </NextPage>}
    </div>
  );
}
