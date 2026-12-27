/**
 * SOURCE-LABEL-001 (owner, 2026-12-06): "ensure source / platform labels stay in line, add youtube.com as a label so
 * users can know if a song is from youtube music or youtube".
 *
 * One table of names for every platform and every discovery source, shared by the engine (what a run records) and
 * every screen (what the listener reads), so the same song is never called two things in two places.
 *
 * A song found on youtube.com keeps `provider: 'ytmusic'` — the id plays and downloads exactly like a YouTube Music
 * song's, and the resolvers key on that provider — so the place it came from is read from its own link instead:
 * a www.youtube.com / youtu.be address is YouTube, a music.youtube.com address is YouTube Music.
 */

/** The listener-facing name of each platform. */
export const PROVIDER_LABEL: Readonly<Record<string, string>> = {
  ytmusic: 'YouTube Music',
  youtube: 'YouTube',
  deezer: 'Deezer',
  soundcloud: 'SoundCloud',
  bandcamp: 'Bandcamp',
  audius: 'Audius',
  hearthis: 'HearThis',
  archive: 'Internet Archive',
  radio: 'Live radio',
  spotify: 'Spotify',
  apple: 'Apple Music',
};

/** Ids other parts of the engine use for a platform already named above. */
const PROVIDER_ALIAS: Readonly<Record<string, string>> = { 'internet-archive': 'archive', 'youtube-music': 'ytmusic', itunes: 'apple', 'apple-music': 'apple' };

/** Hosts that mean the song came from YouTube itself rather than YouTube Music. */
const YOUTUBE_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be']);

function hostOf(url: unknown): string {
  if (typeof url !== 'string' || !url) return '';
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/** Whether a link points at youtube.com (not music.youtube.com). */
export function isYouTubeLink(url: unknown): boolean {
  return YOUTUBE_HOSTS.has(hostOf(url));
}

/**
 * The platform a song is shown as coming from: its provider, except that a YouTube-provider song whose own link is
 * a youtube.com address is YouTube, not YouTube Music.
 */
export function trackSource(t: { provider?: unknown; url?: unknown } | null | undefined): string {
  const p = String(t?.provider ?? '');
  const id = PROVIDER_ALIAS[p] ?? p;
  if (id === 'ytmusic' && isYouTubeLink(t?.url)) return 'youtube';
  return id;
}

/** The name of a platform id ('ytmusic', 'youtube', 'internet-archive', …), or the id itself when unknown. */
export function providerLabel(p: string): string {
  return PROVIDER_LABEL[PROVIDER_ALIAS[p] ?? p] ?? p;
}

/** The name of the platform a song came from. */
export function trackSourceLabel(t: { provider?: unknown; url?: unknown } | null | undefined): string {
  return providerLabel(trackSource(t));
}

/**
 * An "Open in …" link named from its own address. Queues and saved lists keep the links a song was given when it was
 * found, so a youtube.com upload saved before SOURCE-LABEL-001 still carries "YouTube Music"; the screen renames it.
 */
export function relabelOpenLink<L extends { provider: string; label: string; url: string }>(l: L): L {
  const shown = trackSource({ provider: l.provider, url: l.url });
  if (shown === (PROVIDER_ALIAS[l.provider] ?? l.provider) && typeof l.label === 'string' && l.label.trim()) return l;
  return { ...l, provider: shown, label: `Open in ${providerLabel(shown)}` };
}

/**
 * The name of each discovery source, as `<platform> · <what it is>`. The platform part is the one in PROVIDER_LABEL.
 * The ids are stored in saved provenance, so they never change; only their names do.
 */
export const SOURCE_LABELS: Readonly<Record<string, string>> = {
  'apple-search': 'Apple Music · search',
  'spotify-search': 'Spotify · search',
  'ytmusic-related': 'YouTube Music · You might also like',
  'ytmusic-radio': 'YouTube Music · radio',
  'ytmusic-similar-artists': 'YouTube Music · similar artists',
  'deezer-artist-radio': 'Deezer · artist radio',
  'deezer-related-artists': 'Deezer · related artists',
  'deezer-artist-top': 'Deezer · artist top tracks',
  'deezer-recent': 'Deezer · recent releases',
  // DISCOVER-LEAN-001: the Underground↔Mainstream and Older↔Newer dials' own lanes.
  'deezer-underground': 'Deezer · less-followed related artists',
  'deezer-deep-cuts': 'Deezer · least-played songs by your artists',
  'deezer-era': 'Deezer · albums from the period you asked for',
  'deezer-genre-chart': 'Deezer · genre chart (exploration)',
  'soundcloud-recommended': 'SoundCloud · recommended',
  // UNOFFICIAL-YT-001: asked of youtube.com itself (searchYouTube), so these are YouTube, not YouTube Music.
  'ytmusic-unofficial': 'YouTube · unreleased, remixes and mashups',
  'custom-unofficial': 'YouTube · unreleased, remixes and mashups',
  // The producers' channels are read through YouTube Music's browse (channelUploads), and their rows carry
  // music.youtube.com links, so that is where they say they came from.
  'ytmusic-mashup-channel': 'YouTube Music · mashup producers',
  'soundcloud-artist': 'SoundCloud · artist uploads',
  'deezer-album': 'Deezer · same album',
  'deezer-collaborators': 'Deezer · collaborators',
  'deezer-genre-ids': 'Deezer · genre list',
  // Discovery from the taste map and starred artists, all read from Deezer.
  'taste-artist': 'Deezer · your taste map (artists)',
  'taste-genre': 'Deezer · your taste map (genres)',
  'taste-wide': 'Deezer · your taste map (wider)',
  // Song look-ups and detail reads, not sources of songs, named so the ledger reads plainly.
  'seed-deezer': 'Deezer · starting song details',
  'seed-deezer-match': 'Deezer · starting song match',
  'seed-ytm-match': 'YouTube Music · starting song match',
  match: 'Deezer · song match',
  detail: 'Deezer · song details',
  mb: 'MusicBrainz · genres',
  mba: 'MusicBrainz · album genres',
  'star-sc': 'SoundCloud · starred artist uploads',
  // The criteria form (custom-discovery).
  'custom-artist-page': 'Artist page',
  'custom-top': 'Deezer · artist top tracks',
  'custom-yt': 'YouTube Music · artist search',
  'custom-sc': 'SoundCloud · artist uploads',
  'custom-rel': 'Deezer · related artists',
};

/** Leading words of an engine source id that name its platform when the id has no entry of its own. */
const PREFIX_PLATFORM: readonly [string, string][] = [
  ['ytmusic', 'ytmusic'], ['youtube', 'youtube'], ['deezer', 'deezer'], ['dz', 'deezer'], ['soundcloud', 'soundcloud'], ['sc', 'soundcloud'],
  ['apple', 'apple'], ['spotify', 'spotify'], ['bandcamp', 'bandcamp'], ['audius', 'audius'], ['hearthis', 'hearthis'],
  ['internet-archive', 'archive'], ['archive', 'archive'],
];

/**
 * The name of one entry in a run's source ledger. Ledger keys are `<source id>:<what it was asked about>`
 * ("ytmusic-unofficial:sky", "custom-deezer", "similar-soundcloud"); the reader sees the source's name, then the
 * subject. A source with no name of its own still says its platform.
 */
export function ledgerLabel(key: string): string {
  const cut = key.indexOf(':');
  const id = cut >= 0 ? key.slice(0, cut) : key;
  const about = cut >= 0 ? key.slice(cut + 1).trim() : '';
  let name = SOURCE_LABELS[id];
  if (!name) {
    const bare = id.replace(/^(custom|similar)-/, '');
    // `custom-<platform>` / `similar-<platform>` are that platform's own search.
    if (bare !== id && PROVIDER_LABEL[PROVIDER_ALIAS[bare] ?? bare]) name = `${providerLabel(bare)} · search`;
    else if (PROVIDER_LABEL[PROVIDER_ALIAS[bare] ?? bare]) name = providerLabel(bare);
    else {
      const hit = PREFIX_PLATFORM.find(([pre]) => bare === pre || bare.startsWith(`${pre}-`));
      name = hit ? `${providerLabel(hit[1])} · ${bare.slice(hit[0].length + 1).replace(/-/g, ' ')}` : id;
    }
  }
  return about ? `${name} · ${about}` : name;
}
