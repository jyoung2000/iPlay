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

# Titles that name a container, a spoken word recording or a scam, not a song. A remix or a mashup
# is wanted and is never listed here.
NOT_MUSIC = re.compile(
    r"\b(full album|full ep|playlist|mixtape|compilation|megamix|non[- ]?stop|dj set|live stream|"
    r"livestream|concert|interview|reaction|podcast|behind the scenes|tutorial|type beat|sample pack|"
    r"free download|ringtone)\b",
    re.I,
)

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


def unofficial_relation(track: dict, seed: dict) -> str | None:
    """How a video relates to one starting song, or None when it does not. "seed" marks the original
    recording again (drop it); "variant" a different rendition of the same song (a remix, mashup or
    edit); "artist" other music by the same lead artist (an unreleased track).

    A fan upload is titled after the song and credited to the uploader's channel, not to the artist, so
    the song is recognised by its words appearing anywhere in the upload's title or channel. A title of
    nothing but common words ("Intro", "Pt. 2") is only accepted when the starting artist is named too,
    so a stranger's "Intro (Remix)" cannot join the queue. Measured 2026-12-05: the previous exact-core
    comparison kept 0 of 16 real rows for a "HUMBLE." seed; this keeps 8.
    """
    if match_recordings(seed, track).verdict != "different":
        # "same" is the starting song itself (another catalogue's copy); "uncertain" is too close to
        # tell apart from it, so neither is a find.
        return None
    seed_artists = set(split_artists(seed.get("artists") or []))
    seed_artists |= set(parse_title(seed.get("title", ""), seed.get("version") or "").featured)
    shares_artist = any(a in seed_artists for a in split_artists(track.get("artists") or []))
    if shares_artist:
        return "artist"
    wanted = title_words(seed.get("title", ""), seed.get("version") or "")
    if not wanted:
        return None
    hay = _words(track.get("title")) + _words(" ".join(str(a) for a in (track.get("artists") or [])))
    hay_text = " " + " ".join(hay) + " "
    # The artist's name is looked for as a phrase: "The Other Band" must not answer for "The Band".
    names_artist = any(_w and f" {_w} " in hay_text for _w in (" ".join(_words(a)) for a in seed_artists))
    if not all(w in hay for w in wanted):
        return None
    if all(w in GENERIC_TITLE_WORDS for w in wanted) and not names_artist:
        return None
    return "variant"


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
    # A live or otherwise non-studio rendition is a different performance, never the recording the
    # listener asked for. parse_title reuses the same version vocabulary.
    if "live" in parse_title(title, track.get("version") or "").versions:
        return False
    dur = track.get("duration")
    if isinstance(dur, (int, float)) and dur > 0 and not (45 <= dur <= 20 * 60):
        return False
    return any(unofficial_relation(track, seed) is not None for seed in seeds)
