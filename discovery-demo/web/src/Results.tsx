import { SongCard } from './card-cache-context';
import { playbackRows } from './engine/queue-context';
import { useRowAction } from './useRowAction';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { warmer } from './engine/warm-shell';
import { shadeStep } from './engine/session';
import { Glyph, type GlyphName } from '@now-playing/aqua-ui/icons';
import { SimilarGlyph } from './icons';
import { Marquee } from './Marquee';
import { TagStrip } from './TagStrip';
import './song-row.css';
import type { ArtistTarget, Characteristics, FeedbackKind, PlaylistSummary, RecItem, Track } from './api';
import type { CacheState, CardCache } from './engine/queue-controls';
import { useQueueControl } from './queue-transport';
import { RowDownloadButton, RowPlayButton, playOnRowClick } from './RowPlay';
import { ImportedArt } from './ImportedArt';
import { Art } from './Art';
import { ROW_COVER } from './row-cover';
import { pickedCount } from './engine/queue-context';
import { matchRecordings } from './engine/identity';
import { SaveMenu } from './SaveMenu';
import { SongStar, inPlaylist } from './SongStar';
import { SongCredits } from './SongCredits';
import { SwipeLi } from './useSwipeRemove';
import { PROVIDER_LABEL, TIER_LABEL, trackSource, trackSourceLabel, bubbleNote, canPlayHere, classNames, describeCharacteristics, fmtDuration, fmtRelease, playbackOfTrack, toneLabel, type GenreBubble } from './util';
import { songTagBubbles } from './engine/display-tags';
import { ConfirmRemove, confirmRemoveWanted } from './ConfirmRemove';
import { SourceMark } from './SourceMark';

/**
 * PLAY-FAST-WIN-001 (owner, 2026-12-06): every render compared each queue row with each starting song through the
 * full title/artist matcher — ~360 ms on a long queue, on every press of Play. The answer for a pair of songs never
 * changes, so it is worked out once. Keyed by both songs' keys and titles; bounded so a long session stays small.
 */
const SAME_RECORDING = new Map<string, boolean>();
export function sameRecording(a: Track, b: Track): boolean {
  const k = `${a.key}\u0000${b.key}\u0000${a.title}\u0000${b.title}`;
  let v = SAME_RECORDING.get(k);
  if (v === undefined) {
    v = matchRecordings(a as never, b as never).verdict === 'same';
    if (SAME_RECORDING.size >= 50_000) SAME_RECORDING.clear();
    SAME_RECORDING.set(k, v);
  }
  return v;
}

/**
 * SOURCE-LABEL-001 (owner, 2026-12-06): "add youtube.com as a label so users can know if a song is from youtube music
 * or youtube". Where a row's song comes from, drawn as Search draws it: the platform's mark and its written name.
 */
export function SourceFact({ track }: { track: Pick<Track, 'provider' | 'url'> }) {
  const label = trackSourceLabel(track);
  return (
    <span className="fact fact--src" data-source={trackSource(track)} title={`From ${label}`}>
      <SourceMark provider={trackSource(track)} size={12} />
      {label}
    </span>
  );
}

/**
 * One genre bubble (TAGS-CANON-001: the Taste Picker's colour for its own genre). GENRE-ALL-001: it
 * says whether it is the main genre or a subgenre, and an estimate is drawn as one (a dashed outline,
 * never colour alone) and says where it came from.
 */
export function GenreBubbleView({ bubble: g }: { bubble: GenreBubble }) {
  const note = bubbleNote(g);
  return (
    <span
      className={classNames('genre', g.guess && 'genre--guess')}
      data-kind={g.sub ? 'sub' : 'main'}
      style={{ '--tone': g.color } as CSSProperties}
      {...(note ? { title: note } : {})}
      {...(g.guess && note ? { 'aria-label': `${g.label}, ${note.charAt(0).toLowerCase()}${note.slice(1)}` } : {})}
    >
      {g.label}
    </span>
  );
}

/**
 * ROW-CHECK-001: whether the song's file is on this device, as a drawn mark on the artwork corner. It was a
 * text character pinned to the row's corner, which landed on the Play button.
 */
const DL_ICON: Record<CacheState, GlyphName> = { ready: 'check', downloading: 'download', queued: 'history', failed: 'warning', blocked: 'error' };

export interface FeedbackFlags {
  like?: boolean;
  dislike?: boolean;
  hide?: boolean;
  save?: boolean;
}

interface Props {
  /** Plays this listening session per song key: discovery rows darken a step per play. */
  plays?: Record<string, number>;
  /** Starting songs: the first rows of the same list, removable and emphasisable. */
  seeds: Track[];
  onRemoveSeed: (key: string) => void;
  onEmphasis: (key: string, emphasis: number) => void;
  items: RecItem[];
  focusKey: string | null;
  playingKey: string | null;
  flags: Record<string, FeedbackFlags>;
  onFocus: (key: string) => void;
  onPlay: (item: RecItem) => void;
  /** Play a starting song (preview or provider player), used by the seed rows. */
  onPlayTrack: (track: Track) => void;
  onFeedback: (item: RecItem, kind: FeedbackKind) => void;
  onDownload?: (track: Track) => void;
  onMp3?: (track: Track) => void | Promise<void>;
  /** Adds only new songs whose analysed audio clears Settings' similarity threshold. */
  onSimilar?: (track: Track) => void;
  similarBusy?: boolean;
  /** Per-song cache state for the card rail; absent in contexts with no local downloader. */
  cacheOf?: (key: string) => CardCache | null;
  /** The listener's saved lists, for the menu that opens when a song is liked. */
  lists?: PlaylistSummary[];
  onLists?: (lists: PlaylistSummary[]) => void;
  /** ALBUM-OPEN-001: open the album a song is on. */
  onOpenAlbum?: ((t: Track) => void) | undefined;
  /** ARTIST-PAGE-001: each artist named on a card opens that artist's page. */
  onOpenArtist?: ((t: ArtistTarget) => void) | undefined;
}

/**
 * One list: starting songs first, then the discovery queue. Order of the queue is the server's
 * diversified order; nothing here re-sorts it.
 * Arrow keys / j k move between rows; Enter plays; the row keeps focus when results refresh.
 */
export function Results({ seeds, onRemoveSeed, onEmphasis, items: liveItems, focusKey, playingKey, flags, onFocus, onPlay, onPlayTrack, onFeedback, onDownload, onMp3, onSimilar, similarBusy, cacheOf, lists, onLists, onOpenAlbum, onOpenArtist, plays }: Props) {
  /** Which row's save menu is showing, by song key. Only one opens at a time. */
  const [saving, setSaving] = useState<string | null>(null);
  /**
   * SAVE-MENU-STAY-001 (owner, 2026-11-23: "adding songs to playlist doesnt work"). The playlist menu lives in its
   * song's row. Liking the song refreshes the queue a few seconds later, and when that refresh dropped or moved the
   * row the menu vanished with it, mid-choice (measured on the emulator: gone 8 s after it opened, untouched).
   * While a menu is open the rows are held exactly as they were when it opened — same songs, same order, each
   * showing its newest state — and the queue catches up the moment the menu closes.
   */
  const held = useRef<RecItem[] | null>(null);
  if (saving === null) held.current = null;
  else if (!held.current) held.current = liveItems;
  const latest = held.current && new Map(liveItems.map(item => [item.track.key, item]));
  const items = held.current && latest ? held.current.map(old => latest.get(old.track.key) ?? old) : liveItems;
  const windowed = items.length > 60 && typeof IntersectionObserver === 'function';
  const viewport = useMemo(() => windowed ? queueViewport() : null, [windowed]);
  const [confirming, setConfirming] = useState<{ title: string; run: () => void } | null>(null);

  // QUEUE-SKIP-WARM-001: Search already warms a row after it stays in view. Discover's much longer Now Playing
  // list did not, so tapping an uncached row paid for full-song lookup AND native yt-dlp resolution after the tap
  // (6.5 s measured on the emulator). Warm at most three visible, non-held rows after 400 ms; a fast scroll costs
  // nothing. The shared warmer caps its work at two lookups at once and 24 songs per ten minutes.
  const warmRows = useRef(new Map<Element, Track>());
  const warmElements = useRef(new Map<string, Element>());
  const warmObserver = useRef<IntersectionObserver | null>(null);
  const cacheNow = useRef(cacheOf);
  cacheNow.current = cacheOf;
  const shouldWarm = (t: Track) =>
    !(String(t.provider) === 'imported' && t.url?.startsWith('imported:')) && cacheNow.current?.(t.key)?.state !== 'ready';
  const warmIfNeeded = (t: Track) => {
    if (shouldWarm(t)) warmer().warm(t);
  };
  useEffect(() => {
    if (typeof IntersectionObserver !== 'function') return;
    const visible = new Set<Element>();
    let settle: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting) visible.add(e.target);
        else visible.delete(e.target);
      }
      clearTimeout(settle);
      settle = setTimeout(() => {
        const here = [...visible]
          .filter((el) => warmRows.current.has(el) && el.isConnected)
          .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
          .map((el) => warmRows.current.get(el)!)
          .filter((t) => !(String(t.provider) === 'imported' && t.url?.startsWith('imported:')) && cacheNow.current?.(t.key)?.state !== 'ready')
          .slice(0, 3);
        for (const t of here) warmer().warm(t);
      }, 400);
    }, { rootMargin: '80px 0px' });
    warmObserver.current = io;
    for (const el of warmRows.current.keys()) io.observe(el);
    return () => {
      clearTimeout(settle);
      io.disconnect();
      warmObserver.current = null;
      visible.clear();
    };
  }, []);
  const watchWarmRow = (el: HTMLLIElement | null, t: Track) => {
    const old = warmElements.current.get(t.key);
    if (old && old !== el) {
      warmObserver.current?.unobserve(old);
      warmRows.current.delete(old);
      warmElements.current.delete(t.key);
    }
    if (el) {
      warmRows.current.set(el, t);
      warmElements.current.set(t.key, el);
      warmObserver.current?.observe(el);
    }
  };

  /**
   * SEED-DUPE-001: a song that is both a starting song and in the queue below is one song, so it
   * gets one row. The queue row is the one kept - it is the playable one, with its rank, cache
   * state and feedback - and it carries the starting-song marker and controls. The same recording
   * from another service counts as the same song, not a second one.
   */
  // Focus, progress and playback changes leave the row membership alone.
  // Reconcile once per list and prefer the original seed for exact matches.
  const { seedRows, markers, head } = useMemo(() => {
    const byKey = new Map(seeds.map(seed => [seed.key, seed]));
    const keys = new Set(items.map(item => item.track.key));
    const markers = new Map<string, Track>();
    if (seeds.length) {
      for (const { track } of items) {
        const seed = byKey.get(track.key) ?? seeds.find(s => sameRecording(s, track));
        if (seed) markers.set(track.key, seed);
      }
    }
    const seedRows = seeds.filter(s => !keys.has(s.key) && !items.some(it => sameRecording(it.track, s)));
    return { seedRows, markers, head: pickedCount(items) };
  }, [items, seeds]);
  const move = (from: number, dir: 1 | -1) => {
    const next = items[from + dir];
    if (!next) return;
    onFocus(next.track.key);
    document.getElementById(rowId(next.track.key))?.focus();
  };

  // Leave unchanged rows and their visibility observers alone on each skip.
  const row = {
    lists, cacheOf, similarBusy, setSaving, setConfirming,
    onRemoveSeed: useRowAction(onRemoveSeed),
    onEmphasis: useRowAction(onEmphasis),
    onFocus: useRowAction(onFocus),
    onPlay: useRowAction(onPlay),
    onPlayTrack: useRowAction(onPlayTrack),
    onFeedback: useRowAction(onFeedback),
    onDownload: useRowAction(onDownload),
    onMp3: useRowAction(onMp3),
    onSimilar: useRowAction(onSimilar),
    onLists: useRowAction(onLists),
    onOpenAlbum: useRowAction(onOpenAlbum),
    onOpenArtist: useRowAction(onOpenArtist),
    move: useRowAction(move),
    warmIfNeeded: useRowAction(warmIfNeeded),
    watchWarmRow: useRowAction(watchWarmRow),
  };
  // React reconciles only the ranges whose playback or feedback changed.
  // Fragments keep the original li structure and every keyboard/scroll anchor.
  const range = (first: number, end: number) => {
    const batches = [];
    for (let start = first; start < end; start += 32) {
      batches.push(<QueueRange key={start} start={start} end={Math.min(start+32,end)}
        row={row} items={items} markers={markers} viewport={viewport}
        flags={flags} plays={plays} playingKey={playingKey} focusKey={focusKey} saving={saving} />);
    }
    return batches;
  };
  return (
    <>
    <ol className="recs" aria-label="Now playing queue">
      {range(0, head)}
      {seedRows.map(s => (
        <StartingRow key={s.key} {...row} s={s} sf={flags[s.key]} playing={playingKey === s.key} saving={saving === s.key} />
      ))}
      {range(head, items.length)}
    </ol>
    {confirming && (
      <ConfirmRemove title={confirming.title} onCancel={() => setConfirming(null)} onConfirm={() => { const run = confirming.run; setConfirming(null); run(); }} />
    )}
    </>
  );
}


export function rowId(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return `rec-${(h >>> 0).toString(36)}`;
}

type RowActions = {
  [K in Exclude<keyof Props, 'items' | 'seeds' | 'flags' | 'focusKey' | 'playingKey' | 'plays'>]: Props[K];
} & {
  move: (index: number, dir: 1 | -1) => void;
  warmIfNeeded: (track: Track) => void;
  watchWarmRow: (el: HTMLLIElement | null, track: Track) => void;
  setSaving: (key: string | null) => void;
  setConfirming: (value: { title: string; run: () => void }) => void;
  playing: boolean;
  saving: boolean;
};

const StartingRow = memo(function StartingRow({
  s, sf = {}, playing, saving, setSaving, cacheOf, lists, onLists, onFeedback, onPlayTrack, onRemoveSeed, onEmphasis,
  onOpenAlbum, onOpenArtist, onSimilar, similarBusy, onDownload, onMp3, warmIfNeeded, watchWarmRow,
}: RowActions & { s: Track; sf: FeedbackFlags | undefined }) {
  const strong = (s.emphasis ?? 1) > 1;
  const pb = playbackOfTrack(s);
  const seedPlayable = canPlayHere(pb);
  const control = useQueueControl(s.key, () => onPlayTrack(s));
  const seedItem = { ...playbackRows([s])[0]!, rank: 0, ...(s.characteristics ? { characteristics: s.characteristics } : {}) };
  // GENRE-ALL-001: the engine sends a starting song's genres worked out; an older answer has only its tags.
  const seedBubbles = songTagBubbles(s.characteristics, s.tags);
  return (
    <SongCard id={s.key} key={s.key} lookup={cacheOf}>{card => (
    <SwipeLi key={`seed:${s.key}`} ref={(el) => watchWarmRow(el, s)} onPointerEnter={() => warmIfNeeded(s)} onFocus={() => warmIfNeeded(s)} onRemove={() => onRemoveSeed(s.key)} onSwipeLeft={onLists ? () => setSaving(s.key) : undefined} className={classNames('rec', 'rec--seed', strong && 'is-strong', playing && 'is-playing')} onClick={seedPlayable ? playOnRowClick(() => onPlayTrack(s)) : undefined}>
      <span className="rec__rank" aria-hidden="true">
        {playing ? <Glyph name="speaker" size={12} /> : <Glyph name="heart" size={12} />}
      </span>
      <button
        className="rec__art"
        type="button"
        onClick={control.press}
        disabled={!seedPlayable}
        aria-label={seedPlayable ? `${control.playing?'Pause':'Play'} ${s.title}` : `${s.title} has no player here`}
        tabIndex={-1}
      >
        {s.artwork ? <Art src={s.artwork} size={ROW_COVER} /> : <ImportedArt song={s} />}
        {seedPlayable && (
          <span className="rec__playover" aria-hidden="true">
            <Glyph name={control.playing ? "pause" : "play"} size={16} />
          </span>
        )}
      </button>
      <div className="rec__text">
        <Marquee className="rec__title" title={s.title}>{s.title}</Marquee>
        <SongCredits track={s} onOpenAlbum={onOpenAlbum} onOpenArtist={onOpenArtist} artistClassName="rec__artist" />
      </div>
      <div className="rec__sub">
        {/* GENRE-LOAD-001: a starting song shows its genres like every other row. */}
        <TagStrip className="rec__facts">
          <SourceFact track={s} />
          {seedBubbles.map((g) => <GenreBubbleView key={g.label} bubble={g} />)}
        </TagStrip>
      </div>
      <span className="rec__tier" />
      <span className="rec__dur" />
      <div className="rec__actions">
        {seedPlayable && (
          <RowPlayButton track={s} cache={card} onPlay={() => onPlayTrack(s)} />
        )}
        {/* STAR-MENU-001 / ROW-UNIFY-001: Play, star (saved-list menu), X, Download, Find similar - the
            order of every song row - then the starting song's own "counts double". */}
        <button
          className={classNames('iconbtn', sf.like && 'is-on')}
          type="button"
          aria-pressed={Boolean(sf.like)}
          aria-expanded={onLists ? saving : undefined}
          onClick={() => {
            if (!onLists) { onFeedback(seedItem, sf.like ? 'unlike' : 'like'); return; }
            if (saving) { setSaving(null); return; }
            if (!sf.like) onFeedback(seedItem, 'like');
            setSaving(s.key);
          }}
          aria-label={`${sf.like ? `Liked: choose lists for ${s.title}` : `Like ${s.title} and choose lists`}${inPlaylist(s.key, lists) ? ' — saved to a playlist' : ''}`}
          title={`${sf.like ? 'Liked' : 'Like'}${inPlaylist(s.key, lists) ? ' — saved to a playlist' : ''}`}
        >
          <SongStar on={Boolean(sf.like)} saved={inPlaylist(s.key, lists)} />
        </button>
        <button className="iconbtn" type="button" aria-label={`Remove ${s.title}`} title="Remove from the queue" onClick={() => onRemoveSeed(s.key)}>
          <Glyph name="close" size={14} />
        </button>
        {onDownload && <RowDownloadButton track={s} cache={card} onDownload={onDownload} onMp3={onMp3} />}
        {onSimilar && (
          <button className="iconbtn rec__similar" type="button" onClick={() => onSimilar(s)} disabled={similarBusy} aria-label={`Find similar sound to ${s.title}`} title="Find similar sound">
            <SimilarGlyph size={16} />
          </button>
        )}
        <button
          className={classNames('iconbtn', strong && 'is-on')}
          type="button"
          aria-pressed={strong}
          title={strong ? 'Emphasised: counts double' : 'Emphasise this song (counts double)'}
          aria-label={strong ? `Stop emphasising ${s.title}` : `Emphasise ${s.title}`}
          onClick={() => onEmphasis(s.key, strong ? 1 : 2)}
        >
          <span className="emph-2x" aria-hidden="true">2×</span>
        </button>
      </div>
      {saving && onLists && (
        <div className="rec__savemenu">
          <SaveMenu songKey={s.key} title={s.title} lists={lists ?? []} onLists={onLists} onClose={() => setSaving(null)}
            onUnstar={sf.like ? () => onFeedback(seedItem, 'unlike') : undefined} />
        </div>
      )}
    </SwipeLi>
    )}</SongCard>
  );
});

type QueueRowProps = RowActions & {
  it: RecItem; i: number; seed: Track | null; f: FeedbackFlags | undefined;
  focused: boolean; tabStop: boolean; plays: number;
};

// Keep the ordered list, its keyboard navigation and every scroll anchor.
// Only nearby rows need image decoders, marquees, menus and cache subscriptions.
function queueViewport() {
  const listeners = new WeakMap<Element, (e: IntersectionObserverEntry) => void>();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) listeners.get(entry.target)?.(entry);
  }, { rootMargin: '1000px 0px' });
  return (el: Element, listen: (e: IntersectionObserverEntry) => void) => {
    listeners.set(el, listen);
    observer.observe(el);
    return () => { listeners.delete(el); observer.unobserve(el); };
  };
}

type RangeProps = Pick<Props,'items'|'flags'|'focusKey'|'playingKey'> & {
  start: number; end: number; row: Omit<RowActions,'playing'|'saving'>;
  markers: Map<string, Track>; viewport: ReturnType<typeof queueViewport> | null;
  plays: Props['plays']; saving: string | null;
};
const QueueRange = memo(function QueueRange({start,end,items,row,markers,viewport,flags,focusKey,playingKey,saving,plays}: RangeProps) {
  const slots = [];
  for (let i=start; i<end; i++) {
    const it = items[i]!, key = it.track.key;
    slots.push(<QueueSlot key={key} viewport={viewport} {...row} it={it} i={i} seed={markers.get(key) ?? null} f={flags[key]}
      focused={focusKey === key} tabStop={focusKey === key || (focusKey == null && i === 0)}
      playing={playingKey === key} saving={saving === key} plays={plays?.[key] ?? 0} />);
  }
  return slots;
}, (a,b) => {
  if (a.start !== b.start || a.end !== b.end || a.viewport !== b.viewport) return false;
  for (const name of Object.keys(a.row) as (keyof RangeProps['row'])[]) {
    if (a.row[name] !== b.row[name]) return false;
  }
  if (a.start === 0 && (a.focusKey == null) !== (b.focusKey == null)) return false;
  for (let i=a.start; i<a.end; i++) {
    const key = a.items[i]!.track.key;
    if (a.items[i] !== b.items[i] || a.markers.get(key) !== b.markers.get(key) ||
        a.flags[key] !== b.flags[key] || a.plays?.[key] !== b.plays?.[key] ||
        (a.playingKey === key) !== (b.playingKey === key) || (a.focusKey === key) !== (b.focusKey === key) ||
        (a.saving === key) !== (b.saving === key)) return false;
  }
  return true;
});

const QueueSlot = memo(function QueueSlot({ viewport, ...props }: QueueRowProps & {
  viewport: ReturnType<typeof queueViewport> | null;
}) {
  const { it, i, playing, saving, tabStop, focused, onFocus, onPlay } = props;
  const track = it.track;
  const [near, setNear] = useState(i < 6);
  const height = useRef<number | undefined>(undefined);
  const transferFocus = useRef(false);
  const show = !viewport || near || playing || focused || tabStop || saving || !!props.seed;
  const id = rowId(track.key);
  useLayoutEffect(() => {
    const el = document.getElementById(id);
    if (!el) return;
    if (show && transferFocus.current) {
      transferFocus.current = false;
      el.focus({ preventScroll: true });
    }
    return viewport?.(el, entry => {
      if (entry.isIntersecting) setNear(true);
      else if (show && !el.contains(document.activeElement) && entry.boundingClientRect.height > 0) {
        height.current = entry.boundingClientRect.height;
        setNear(false);
      }
    });
  }, [viewport, id, show]);
  if (show) return <QueueRow {...props} />;
  return (
    <li id={id} className="rec rec--deferred" tabIndex={-1} style={{ height: height.current }}
      onFocus={() => { transferFocus.current = true; setNear(true); onFocus(track.key); }}
      onClick={canPlayHere(it.playback) ? playOnRowClick(() => onPlay(it)) : undefined}>
      <span>{i + 1}</span>
      <span>{track.title} <small>{track.artist}</small></span>
    </li>
  );
});

const QueueRow = memo(function QueueRow({
  it, i, f = {}, seed, focused, tabStop, playing, saving, plays, setSaving, setConfirming, cacheOf, lists, onLists,
  onFeedback, onPlay, onFocus, onRemoveSeed, onEmphasis, onOpenAlbum, onOpenArtist, onSimilar, similarBusy,
  onDownload, onMp3, move, warmIfNeeded, watchWarmRow,
}: QueueRowProps) {
  const t = it.track;
  const playable = canPlayHere(it.playback);
  const control = useQueueControl(t.key, () => onPlay(it));
  const facts = describeCharacteristics(it.characteristics);
  // One coloured bubble per genre or subgenre, no separators. The Taste Picker colour sits on the family/subgenre bubble.
  const bubbles = songTagBubbles(it.characteristics, t.tags);
  const toneFact = toneLabel(it.characteristics);
  const seedStrong = (seed?.emphasis ?? 1) > 1;
  const removeRow = () => {
    // The queue can display a starting song as a recommendation too. Removing that row
    // must clear both roles, or hiding the recommendation immediately reveals the seed.
    if (seed) onRemoveSeed(seed.key);
    onFeedback(it, 'hide');
  };
  return (
    <SongCard id={t.key} key={t.key} lookup={cacheOf}>{cache => (
    <SwipeLi
      key={t.key}
      onRemove={removeRow}
      onSwipeLeft={onLists ? () => setSaving(t.key) : undefined}
      id={rowId(t.key)}
      ref={(el) => watchWarmRow(el, t)}
      onPointerEnter={() => warmIfNeeded(t)}
      className={classNames('rec', focused && 'is-focus', playing && 'is-playing', f.dislike && 'is-disliked')}
      data-dl={cache?.state}
      data-plays={shadeStep(plays) || undefined}
      style={cache ? ({ '--dl': `${cache.progress}%` } as CSSProperties) : undefined}
      tabIndex={tabStop ? 0 : -1}
      aria-current={playing ? 'true' : undefined}
      onClick={playable ? playOnRowClick(() => onPlay(it)) : undefined}
      onFocus={(e) => {
        warmIfNeeded(t);
        if (e.target === e.currentTarget) onFocus(t.key);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'ArrowDown' || e.key === 'j') {
          e.preventDefault();
          move(i, 1);
        } else if (e.key === 'ArrowUp' || e.key === 'k') {
          e.preventDefault();
          move(i, -1);
        } else if (e.key === 'Enter' && playable) {
          e.preventDefault();
          onPlay(it);
        }
      }}
    >
      {cache && (
        // Never colour alone: the words are here, the drawn mark is on the artwork corner (ROW-CHECK-001).
        // The rail is decorative and sits on the bottom edge.
        <span className="rec__dl" data-dl={cache.state} data-indeterminate={cache.indeterminate || undefined}>
          <span className="rec__dl-rail" aria-hidden="true" />
          <span className="sr">{cache.keptText ? `${cache.text}. ${cache.keptText}.` : `${cache.text}.`}</span>
        </span>
      )}
      <span className="rec__rank" aria-hidden="true">
        {playing ? <Glyph name="speaker" size={12} /> : i + 1}
      </span>
      <button className="rec__art" type="button" onClick={control.press} disabled={!playable} aria-label={playable ? `${control.playing?'Pause':'Play'} ${t.title}` : `${t.title} has no player here`} tabIndex={-1}>
        {t.artwork ? <Art src={t.artwork} size={ROW_COVER} /> : <ImportedArt song={t} />}
        {playable && (
          <span className="rec__playover" aria-hidden="true">
            <Glyph name={control.playing ? "pause" : "play"} size={16} />
          </span>
        )}
        {cache && (
          <span className="rec__dl-mark" data-dl={cache.state} aria-hidden="true">
            <Glyph name={DL_ICON[cache.state]} size={10} />
          </span>
        )}
      </button>
      <div className="rec__text">
        <Marquee className="rec__title" title={t.title}>
          {t.title}
          {(t.versions ?? (t.version ? [t.version] : [])).map((v) => (
            <span key={v} className="vtag">
              {v}
            </span>
          ))}
          {it.new_release && <span className="vtag vtag--new">New</span>}
        </Marquee>
        <SongCredits track={t} onOpenAlbum={onOpenAlbum} onOpenArtist={onOpenArtist} artistClassName="rec__artist" />
      </div>
      <div className="rec__sub">
        {/* SOURCE-LABEL-001: every row says where the song comes from, with the same mark and name as Search,
            so a youtube.com upload reads "YouTube" and a catalogue song "YouTube Music". */}
        <TagStrip className="rec__facts">
            <SourceFact track={t} />
            {/* TAGS-CANON-001: each bubble in the Taste Picker's colour for its own genre. */}
            {bubbles.map((g) => <GenreBubbleView key={g.label} bubble={g} />)}
            {facts.map((f) => (
              <span key={f} className="fact">
                {f}
              </span>
            ))}
        </TagStrip>
      </div>
      <span className="rec__tier" title={`Evidence: ${it.evidence}`}>
        {TIER_LABEL[it.tier]}
      </span>
      <span className="rec__dur">{fmtDuration(t.duration)}</span>
      <div className="rec__actions">
        {playable && (
          <RowPlayButton track={t} cache={cache} onPlay={() => onPlay(it)} />
        )}
        <button
          className={classNames('iconbtn', f.like && 'is-on')}
          type="button"
          aria-pressed={Boolean(f.like)}
          aria-expanded={onLists ? saving : undefined}
          onClick={() => {
            // STAR-MENU-001 (owner, 2026-11-19): the star always opens the saved-list menu. A first
            // press also stars the song; a starred song is unstarred from the menu.
            if (!onLists) { onFeedback(it, f.like ? 'unlike' : 'like'); return; }
            if (saving) { setSaving(null); return; }
            if (!f.like) onFeedback(it, 'like');
            setSaving(t.key);
          }}
          aria-label={`${f.like ? (onLists ? `Liked: choose lists for ${t.title}` : `Remove like from ${t.title}`) : `Like ${t.title} and choose lists`}${inPlaylist(t.key, lists) ? ' — saved to a playlist' : ''}`}
          title={`${f.like ? 'Liked' : 'Like'}${inPlaylist(t.key, lists) ? ' — saved to a playlist' : ''}`}
        >
          <SongStar on={Boolean(f.like)} saved={inPlaylist(t.key, lists)} />
        </button>
        {/* DISLIKE-REMOVE-001 (owner, 2026-11-19): one button. Disliking teaches the algorithm and
            takes the song out of the queue; the X that only hid it is gone. */}
        <button
          className={classNames('iconbtn', f.dislike && 'is-bad')}
          type="button"
          aria-pressed={Boolean(f.dislike)}
          onClick={() => {
            if (f.dislike) { onFeedback(it, 'undislike'); return; }
            const remove = () => { if (seed) onRemoveSeed(seed.key); onFeedback(it, 'dislike'); };
            // REMOVE-CONFIRM-001: removing is for good, so the X asks first (unless told not to).
            if (confirmRemoveWanted()) setConfirming({ title: t.title, run: remove });
            else remove();
          }}
          aria-label={f.dislike ? `Undo dislike of ${t.title}` : `Dislike ${t.title} and remove it from the queue`}
          title={f.dislike ? 'Disliked' : 'Not for me — remove from the queue'}
        >
          <Glyph name="close" size={14} />
        </button>
        {onDownload && <RowDownloadButton track={t} cache={cache} onDownload={onDownload} onMp3={onMp3} />}
        {/* SIMILAR-ICON-001: Find similar sound is an icon in the row, not a line of words. */}
        {onSimilar && (
          <button className="iconbtn rec__similar" type="button" onClick={() => onSimilar(t)} disabled={similarBusy} aria-label={`Find similar sound to ${t.title}`} title="Find similar sound">
            <SimilarGlyph size={16} />
          </button>
        )}
        {/* STAR-MENU-001: the star is only ever the save menu; "counts double" is its own 2× button. */}
        {seed && (
          <>
            <button
              className={classNames('iconbtn', seedStrong && 'is-on')}
              type="button"
              aria-pressed={seedStrong}
              title={seedStrong ? 'Emphasised: counts double' : 'Emphasise this starting song'}
              aria-label={seedStrong ? `Stop emphasising ${t.title}` : `Emphasise ${t.title}`}
              onClick={() => onEmphasis(seed.key, seedStrong ? 1 : 2)}
            >
              <span className="emph-2x" aria-hidden="true">2×</span>
            </button>
            <button
              className="iconbtn"
              type="button"
              title="Stop using this as a starting song"
              aria-label={`Stop ${t.title} being a starting song`}
              onClick={() => onRemoveSeed(seed.key)}
            >
              <Glyph name="close" size={14} />
            </button>
          </>
        )}
      </div>
      {saving && onLists && (
        <div className="rec__savemenu">
          <SaveMenu songKey={t.key} title={t.title} lists={lists ?? []} onLists={onLists} onClose={() => setSaving(null)}
            onUnstar={f.like ? () => onFeedback(it, 'unlike') : undefined} />
        </div>
      )}
    </SwipeLi>
    )}</SongCard>
  );
});
