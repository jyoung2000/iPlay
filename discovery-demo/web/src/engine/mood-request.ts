import type { Characteristics, Track } from '../api';

// The engine considers each list independently. Bound them before either JSON
// encoding pass so the full synced library never crosses the Android bridge.
export const MOOD_ROW_LIMIT = 500;

interface MoodRow {
  track: Track;
  characteristics?: Characteristics | null;
}

export interface MoodRequest {
  upcoming: (MoodRow & { score?: number | null })[];
  score?: MoodRow[];
  scoreOnly?: boolean;
  shown?: string[];
  current?: MoodRow & { heard?: number };
  signal?: { track: Track; kind: 'like' | 'dislike' | 'similar' | 'complete' | 'skip' };
}

// Keep tag, tempo and vector inputs read by LocalApi.mood, including the
// provider fields carried by native tracks. Artwork and playback URLs can
// exceed the bridge limit even for a single window of imported songs.
function features({ track, characteristics: c }: MoodRow) {
  const t = track as Track & {
    dz_id?: unknown; dz_preview_id?: unknown; catalogue_match?: unknown;
    genre?: unknown; extra?: { genre?: unknown };
  };
  return {
    track: {
      key: t.key, artist: t.artist, artists: t.artists, tags: t.tags, bpm: t.bpm,
      provider: t.provider, platform_id: t.platform_id, dz_id: t.dz_id, dz_preview_id: t.dz_preview_id,
      genre: t.genre ?? t.extra?.genre, catalogue_match: Boolean(t.catalogue_match),
    },
    characteristics: c && {
      family: c.family, subgenre: c.subgenre, families: c.families,
      genres: c.genres, styles: c.styles, bpm: c.bpm,
    },
  };
}

export function moodRequest(body: MoodRequest) {
  return {
    upcoming: body.upcoming.slice(0, MOOD_ROW_LIMIT).map(row => ({
      ...features(row), score: typeof row.score === 'number' ? row.score : null,
    })),
    score: body.score?.slice(0, MOOD_ROW_LIMIT).map(features),
    shown: body.shown?.slice(0, MOOD_ROW_LIMIT),
    current: body.current && { ...features(body.current), heard: body.current.heard },
    scoreOnly: body.scoreOnly,
    signal: body.signal,
  };
}
