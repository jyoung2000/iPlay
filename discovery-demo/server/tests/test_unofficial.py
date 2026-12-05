"""UNOFFICIAL-SONGS-001: the filter that turns YouTube's videos listing into related unreleased songs,
remixes and mashups, and the gather gate that asks for them only when the setting is on."""

from airwave_discovery.candidates import Job, Pipeline
from airwave_discovery.config import DEFAULT_ENGINE
from airwave_discovery.unofficial import (
    is_unofficial_candidate,
    unofficial_queries,
    unofficial_relation,
)

SEED = {"key": "a|song", "title": "Song", "artists": ["A"], "provider": "deezer", "platform_id": "1", "duration": 200}


def vid(**over):
    return {"provider": "ytmusic", "kind": "video", "duration": 200, **over}


def test_queries_bounded_and_named():
    qs = unofficial_queries(SEED)
    assert 0 < len(qs) <= 2
    assert all("A" in q and "Song" in q for q in qs)


def test_queries_strip_decorations():
    assert unofficial_queries({"title": "Song (Live at Wembley)", "artists": ["A"]})[0] == "A Song remix"


def test_queries_empty_without_a_song():
    assert unofficial_queries({"title": "", "artists": []}) == []


def test_relation_keeps_a_remix_and_drops_the_seed():
    assert unofficial_relation({"title": "Song (DJ X Remix)", "artists": ["A"], "duration": 200}, SEED) == "artist"
    assert unofficial_relation({"title": "Song (DJ X Remix)", "artists": ["DJ X"], "duration": 200}, SEED) == "variant"
    assert unofficial_relation(SEED, SEED) is None


def test_keeps_related_uploads_drops_the_rest():
    assert is_unofficial_candidate(vid(platform_id="r1", title="Song (DJ X Remix)", artists=["A"]), [SEED])
    assert is_unofficial_candidate(vid(platform_id="n1", title="Brand New", artists=["A"]), [SEED])
    assert is_unofficial_candidate(vid(platform_id="m1", title="Song (Mashup)", artists=["DJ Q"], duration=180), [SEED])
    assert not is_unofficial_candidate(vid(platform_id="s1", title="Song", artists=["A"]), [SEED])
    assert not is_unofficial_candidate(vid(platform_id="x1", title="Other Track", artists=["Z"], duration=180), [SEED])
    assert not is_unofficial_candidate(vid(platform_id="l1", title="Song (Live)", artists=["A"], duration=260), [SEED])


def test_drops_nonmusic_and_implausible_lengths():
    for title in ["Song [Full Album]", "Song mixtape 2026", "Song interview", "Song reaction video", "Song podcast"]:
        assert not is_unofficial_candidate(vid(title=title, artists=["A"]), [SEED])
    assert not is_unofficial_candidate(vid(title="Song (Remix)", artists=["A"], duration=20), [SEED])
    assert not is_unofficial_candidate(vid(title="Song (Remix)", artists=["A"], duration=3600), [SEED])
    assert not is_unofficial_candidate(vid(title="Song (Remix)", artists=[]), [SEED])


UPLOADS = [
    {"provider": "ytmusic", "platform_id": "r1", "key": "a|song|remix", "title": "Song (DJ X Remix)", "artists": ["A"], "url": "u-r1", "duration": 200, "kind": "video"},
    {"provider": "ytmusic", "platform_id": "s1", "key": "a|song", "title": "Song", "artists": ["A"], "url": "u-s1", "duration": 200, "kind": "video"},
    {"provider": "ytmusic", "platform_id": "x1", "key": "z|other", "title": "Other Track", "artists": ["Z"], "url": "u-x1", "duration": 180, "kind": "video"},
]


class _Ytm:
    def __init__(self, boom=False):
        self.calls = 0
        self.boom = boom

    def search_videos(self, q, limit=15, meter=None, token=None):
        self.calls += 1
        if self.boom:
            raise RuntimeError("offline")
        return [dict(u) for u in UPLOADS]

    def related(self, vid, meter=None, token=None):
        return {"songs": [], "artists": []}

    def radio(self, vid, limit, meter=None, token=None):
        return []


def _gather(include_unofficial, boom=False):
    ytm = _Ytm(boom)
    p = Pipeline(None, None, None, ytm, None, None)  # type: ignore[arg-type]
    seeds = [dict(SEED)]
    profiles = {"a|song": {"ytm_vid": None, "dz": None, "dz_uncertain": []}}
    job = Job("t")
    cands, _ = p.gather(job, seeds, profiles, DEFAULT_ENGINE, True, include_unofficial=include_unofficial)
    return cands, ytm


def test_off_asks_youtube_videos_nothing():
    cands, ytm = _gather(False)
    assert ytm.calls == 0
    assert cands == []


def test_on_asks_and_keeps_only_related_uploads():
    cands, ytm = _gather(True)
    assert ytm.calls > 0
    assert ytm.calls <= 2  # one seed, two questions
    ids = [c["platform_id"] for c in cands]
    assert "r1" in ids
    assert "s1" not in ids  # the original again
    assert "x1" not in ids  # unrelated
    remix = next(c for c in cands if c["platform_id"] == "r1")
    assert remix["kind"] == "song"
    assert remix["unofficial"] is True
    assert remix["key"] != SEED["key"]  # a separate recording, never collapsed into the original


def test_a_videos_search_failure_is_no_finds():
    cands, _ = _gather(True, boom=True)
    assert cands == []


# Measured 2026-12-05 against real videos-search rows for a "HUMBLE." / Kendrick Lamar seed: a fan upload
# is titled "Kendrick Lamar - HUMBLE. (WELLS Remix) TikTok Edit Remix" and credited to the uploader's
# channel ("Chill Melodies"), so an exact-core comparison kept 0 of 16 rows and the setting found nothing.
HUMBLE = {"key": "h|humble", "title": "HUMBLE.", "artists": ["Kendrick Lamar"], "provider": "ytmusic",
          "platform_id": "H4RELGc9su8", "duration": 177}


def _up(title, artists, duration=180):
    return {"provider": "ytmusic", "kind": "video", "platform_id": title[:11], "title": title,
            "artists": artists, "duration": duration}


def test_a_fan_remix_titled_after_the_song_is_kept():
    assert unofficial_relation(_up("Kendrick Lamar - HUMBLE. (WELLS Remix) TikTok Edit Remix", ["Chill Melodies"], 181), HUMBLE) == "variant"
    assert unofficial_relation(_up("Kendrick Lamar - Humble | DJ Discretion Remix", ["DJ Discretion"], 186), HUMBLE) == "variant"


def test_a_mashup_of_the_song_and_another_act_is_kept():
    assert unofficial_relation(_up("Linkin Park vs. Kendrick Lamar - HUMBLE FROM YOU. (mashup)", ["Ma2shups"], 172), HUMBLE) == "variant"


def test_an_upload_of_another_song_that_merely_names_the_artist_is_dropped():
    assert unofficial_relation(_up("Kendrick Lamar - Not Like Us (Remix)", ["Some Channel"], 260), HUMBLE) is None


def test_a_common_word_title_needs_the_artist_named():
    intro = {"key": "i|intro", "title": "Intro", "artists": ["The Band"], "provider": "deezer", "platform_id": "2", "duration": 90}
    assert unofficial_relation(_up("The Other Band - Intro (Remix)", ["The Other Band"], 95), intro) is None
    assert unofficial_relation(_up("The Band - Intro (Remix)", ["The Band"], 95), intro) == "artist"
