"""UNOFFICIAL-SONGS-001: the "Include unreleased songs, remixes and mashups" discovery source.

The reference for this feature. When the listener turns the setting on, discovery also asks YouTube's
*videos* listing for uploads related to their starting songs - fan remixes, mashups and unreleased
tracks that the songs catalogue does not hold. The work is strictly bounded (a few seeds, two
questions each, a small page) and only happens when the setting is on; off adds no request at all.

A candidate is kept only when it is recognisably one of the listener's songs: a different recording
(a remix, mashup, sped-up or live-free edit) that shares the starting song's artist or its title
words. The original recording itself is never kept - that is the starting song again - and the
recording identity keeps a remix separate from the original, so nothing is ever silently swapped for
the version the listener asked to hear.
"""

from __future__ import annotations

import re
import unicodedata

from .identity import match_recordings, parse_title, split_artists

# At most this many starting songs are asked about in one run.
UNOFFICIAL_SEED_BUDGET = 6
# Rows requested from YouTube per question.
UNOFFICIAL_PER_QUERY = 8
# Questions per starting song.
UNOFFICIAL_QUERIES_PER_SEED = 2
# UNOFFICIAL-SONGS-001: at most this many distinct lead artists get their own "unreleased" question.
# The per-song questions never ask for an artist's unreleased material, so it is asked once per
# artist and bounded, keeping the run's request count small.
UNOFFICIAL_ARTIST_BUDGET = 4
# Owner, 2026-12-05: "also add remix, mashup, leak to the list of terms" (beside "unreleased").
UNOFFICIAL_ARTIST_TERMS = ("unreleased", "remix", "mashup", "leak")

# Titles that name a container, a spoken word recording or a scam, not a song. A remix or a mashup
# is wanted and is never listed here.
NOT_MUSIC = re.compile(
    r"\b(full album|full ep|playlist|mixtape|compilation|megamix|non[- ]?stop|dj set|live stream|"
    r"livestream|concert|interview|reaction|podcast|behind the scenes|tutorial|type beat|sample pack|"
    r"free download|ringtone)\b",
    re.I,
)

# UNOFFICIAL-SONGS-001: the words that mark an upload as a leak, an edit or a blend rather than a
# plain upload of some other song. A bare "remix" is deliberately NOT one: "Kendrick Lamar - Not
# Like Us (Remix)" is a different song and must stay out even though it names the artist. Matched
# against the upload's title and channel as words, so case and punctuation cannot hide a marker.
# Owner, 2026-12-05: remix joins the list (a remix of another song by a starting artist is wanted).
_MARKER_WORDS = re.compile(r"\b(unreleased|leak(?:ed|s)?|snippet|og version|mashup|remix(?:ed|es)?|rmx)\b", re.I)
_REMIX_WORDS = re.compile(r"\b(remix(?:ed|es)?|rmx)\b", re.I)
_LEAK_WORDS = re.compile(r"\b(unreleased|leak(?:ed|s)?|snippet|og version)\b", re.I)
# Match the TypeScript official upload exclusion, except when the title/channel carries a marker.
_OFFICIAL_UPLOAD = re.compile(r"\bofficial\s+(music\s+)?(video|audio|visuali[sz]er|lyric\s+video|hd\s+video)\b|\(official\)|\[official\]", re.I)
# A version tag such as V2, V3, V4 - how a leak producer labels the cut that follows the first.
_VERSION_TAG = re.compile(r"\bv[2-9]\d*\b", re.I)
# An "A x B" two-song blend: a lone x or multiplication sign between two words, or a "vs".
_BLEND = re.compile(r"(?:\s[x\u00d7]\s)|(?:\bvs\b)", re.I)

# Words that carry no identity on their own, so a title made only of them needs its artist named.
GENERIC_TITLE_WORDS = {
    "intro", "outro", "interlude", "skit", "untitled", "pt", "part", "version",
    "edit", "mix", "audio", "video", "full", "album", "ep", "official",
}


def _words(text) -> list[str]:
    """The letters and digits of a title, so punctuation and case cannot decide a match."""
    flat = unicodedata.normalize("NFKD", str(text or "").lower())
    flat = "".join(c for c in flat if not unicodedata.combining(c))
    return [w for w in re.split(r"[^a-z0-9]+", flat) if w]


def title_words(title: str, version: str) -> list[str]:
    """The words that name the song in an upload's title. Unlike `parse_title`'s core this does not
    have to be the whole title: a fan upload is titled "Kendrick Lamar - HUMBLE. (WELLS Remix) TikTok
    Edit Remix", whose first " - " part is the artist's name, not the song."""
    core = parse_title(str(title or ""), version or "").core
    return [w for w in _words(core) if len(w) > 1]


_BRACKETS = re.compile(r"[([][^)\]]*[)\]]")
_DASH = re.compile(r"\s*[-\u2013\u2014]\s.*$")


def _plain_title(title: str) -> str:
    """The seed's title without its decorations, so the question names the song, not its mix."""
    t = _BRACKETS.sub(" ", str(title or ""))
    t = _DASH.sub("", t)
    return re.sub(r"\s+", " ", t).strip()


def unofficial_queries(seed: dict) -> list[str]:
    """The questions asked of YouTube's videos listing for one starting song. Bounded and free of the
    seed's own decorations; the filter, not the question, decides what counts."""
    artists = [str(a).strip() for a in (seed.get("artists") or []) if str(a).strip()]
    plain = _plain_title(str(seed.get("title") or "")) or str(seed.get("title") or "").strip()
    base = re.sub(r"\s+", " ", " ".join(x for x in [artists[0] if artists else "", plain] if x)).strip()
    if not base:
        return []
    wanted = [f"{base} remix", f"{base} mashup", f"{artists[0] if artists else plain} unreleased"]
    return list(dict.fromkeys(wanted))[:UNOFFICIAL_QUERIES_PER_SEED]


def unofficial_artist_queries(seeds: list[dict]) -> list[dict]:
    """UNOFFICIAL-SONGS-001: the extra questions asked of YouTube's videos listing - one "<artist>
    unreleased" per distinct lead artist across the run, at most UNOFFICIAL_ARTIST_BUDGET of them. Two
    seeds by the same artist collapse to a single ask (the dedupe is by the artist's words, so "Playboi
    Carti" and "playboi carti" do not ask twice), and the seed is carried so the caller can pin the
    ask to a starting song."""
    seen: set[str] = set()
    out: list[dict] = []
    for seed in seeds:
        artists = seed.get("artists") or []
        artist = str(artists[0]).strip() if artists else ""
        if not artist:
            continue
        key = " ".join(_words(artist))
        if not key or key in seen:
            continue
        seen.add(key)
        for term in UNOFFICIAL_ARTIST_TERMS:
            out.append({"artist": artist, "seed": seed, "query": f"{artist} {term}"})
        if len(seen) >= UNOFFICIAL_ARTIST_BUDGET:
            break
    return out


def _seed_artist_set(seed: dict) -> set[str]:
    """Every name that credits the seed: its artists and the featured artists its own title names."""
    names = set(split_artists(seed.get("artists") or []))
    names |= set(parse_title(seed.get("title", ""), seed.get("version") or "").featured)
    return names


def _upload_hay(track: dict) -> tuple[list[str], str]:
    """An upload's title and channel as words, plus the same joined into a padded phrase string. A fan
    upload is titled after the song and credited to the uploader's channel, so both are searched."""
    w = _words(track.get("title")) + _words(" ".join(str(a) for a in (track.get("artists") or [])))
    return w, " " + " ".join(w) + " "


def _names_artist(text: str, seed_artists: set[str]) -> bool:
    """Whether the upload names one of the seed's artists as a phrase: "The Other Band" must not answer
    for "The Band"."""
    for a in seed_artists:
        w = " ".join(_words(a))
        if w and f" {w} " in text:
            return True
    return False


def _marker_of(text: str) -> str | None:
    """The unofficial marker an upload carries, if any: "mashup" for a blend, "leak" for a leak or a
    version tag."""
    if _MARKER_WORDS.search(text):
        if re.search(r"\bmashup\b", text, re.I):
            return "mashup"
        return "remix" if _REMIX_WORDS.search(text) and not _LEAK_WORDS.search(text) else "leak"
    if _VERSION_TAG.search(text):
        return "leak"
    if _BLEND.search(text):
        return "mashup"
    return None


def _official_title_has_marker(track: dict) -> bool:
    """Check for an actual marker without reading artist/title separator as an A x B blend."""
    title = str(track.get("title") or "")
    separator_match = re.search(r"\s[-\u2013\u2014]\s", title)
    marker_title = title[separator_match.end():] if separator_match else title
    marker_text = " ".join([marker_title, *(str(a) for a in (track.get("artists") or []))])
    return _marker_of(" " + " ".join(_words(marker_text)) + " ") is not None


def unofficial_relation(track: dict, seed: dict) -> str | None:
    """How a video relates to one starting song, or None when it does not. "seed" marks the original
    recording again (drop it); "variant" a different rendition of the same song (a remix, mashup or
    edit); "leak" an upload that
    names a starting artist and carries a leak-style marker; "mashup" the same but blended.

    A fan upload is titled after the song and credited to the uploader's channel, not to the artist, so
    the song is recognised by its words appearing anywhere in the upload's title or channel. A title of
    nothing but common words ("Intro", "Pt. 2") is only accepted when the starting artist is named too,
    so a stranger's "Intro (Remix)" cannot join the queue.

    Rule B ("leak"/"mashup"): an upload that names a starting artist as a phrase AND carries an
    unofficial marker is kept even when no starting song's title appears in it. This is what makes a
    starred-artist seed and "Playboi Carti - One Day (unreleased)" uploaded by a stranger findable. It
    is checked after the shared-artist and title-word paths so everything already kept keeps its
    relation.
    """
    if match_recordings(seed, track).verdict != "different":
        # "same" is the starting song itself (another catalogue's copy); "uncertain" is too close to
        # tell apart from it, so neither is a find.
        return None
    seed_artists = _seed_artist_set(seed)
    # An upload credited to a starting artist is usually their own official release (YouTube's videos
    # listing credits the artist's channel): measured 2026-12-05, "I LUV IT" (Camila Cabello, Playboi
    # Carti) and Lil Yachty's "Hate Me" joined the queue labelled unreleased. Being credited counts as
    # naming the artist, so their upload needs a marker like anyone else's.
    credited = any(a in seed_artists for a in split_artists(track.get("artists") or []))
    hay, hay_text = _upload_hay(track)
    names = credited or _names_artist(hay_text, seed_artists)
    wanted = title_words(seed.get("title", ""), seed.get("version") or "")
    if wanted and all(w in hay for w in wanted):
        # Titled after the song: a remix, mashup or edit of it. Common-word titles need the artist too.
        if all(w in GENERIC_TITLE_WORDS for w in wanted) and not names:
            return None
        return "variant"
    # Rule B: named after a starting artist and marked as a leak, an edit or a blend.
    if names:
        marker = _marker_of(hay_text)
        if marker:
            return marker
    return None


def is_unofficial_candidate(track: dict, seeds: list[dict]) -> bool:
    """Whether a YouTube video is a music upload related enough to one of the starting songs to join
    the queue. Drops the original again, unrelated uploads, live recordings (a different performance),
    and obvious non-music."""
    title = str(track.get("title") or "").strip()
    artists = [str(a) for a in (track.get("artists") or []) if str(a)]
    if not title or not artists:
        return False
    if NOT_MUSIC.search(title):
        return False
    if _OFFICIAL_UPLOAD.search(title) and not _official_title_has_marker(track):
        return False
    # A live or otherwise non-studio rendition is a different performance, never the recording the
    # listener asked for. parse_title reuses the same version vocabulary.
    if "live" in parse_title(title, track.get("version") or "").versions:
        return False
    dur = track.get("duration")
    if isinstance(dur, (int, float)) and dur > 0 and not (45 <= dur <= 20 * 60):
        return False
    return any(unofficial_relation(track, seed) is not None for seed in seeds)


def is_unofficial_channel_upload(track: dict, seeds: list[dict]) -> bool:
    """Whether a mashup-channel upload relates to a seed, with the same official-title guard."""
    title = str(track.get("title") or "").strip()
    artists = [str(a) for a in (track.get("artists") or []) if str(a)]
    if not title or not artists or NOT_MUSIC.search(title):
        return False
    if _OFFICIAL_UPLOAD.search(title) and not _official_title_has_marker(track):
        return False
    if "live" in parse_title(title, track.get("version") or "").versions:
        return False
    dur = track.get("duration")
    if isinstance(dur, (int, float)) and dur > 0 and not (45 <= dur <= 20 * 60):
        return False
    hay, hay_text = _upload_hay(track)
    for seed in seeds:
        if match_recordings(seed, track).verdict == "different":
            if _names_artist(hay_text, _seed_artist_set(seed)):
                return True
            wanted = title_words(seed.get("title", ""), seed.get("version") or "")
            if wanted and all(word in hay for word in wanted):
                return True
    return False
