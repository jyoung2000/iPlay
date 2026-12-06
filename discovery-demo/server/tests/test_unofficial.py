"""UNOFFICIAL-SONGS-001: the filter that turns YouTube's videos listing into related unreleased songs,
remixes and mashups, and the gather gate that asks for them only when the setting is on."""

from airwave_discovery.candidates import Job, Pipeline
from airwave_discovery import net, providers
from airwave_discovery.unofficial import is_unofficial_channel_upload
from airwave_discovery.store import Store
import httpx
import json
import pytest
from airwave_discovery.config import DEFAULT_ENGINE
from airwave_discovery.unofficial import (
    UNOFFICIAL_ARTIST_BUDGET,
    is_unofficial_candidate,
    unofficial_artist_queries,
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
    assert unofficial_relation({"title": "Song (DJ X Remix)", "artists": ["A"], "duration": 200}, SEED) == "variant"
    assert unofficial_relation({"title": "Song (DJ X Remix)", "artists": ["DJ X"], "duration": 200}, SEED) == "variant"
    assert unofficial_relation(SEED, SEED) is None


def test_keeps_related_uploads_drops_the_rest():
    assert is_unofficial_candidate(vid(platform_id="r1", title="Song (DJ X Remix)", artists=["A"]), [SEED])
    assert is_unofficial_candidate(vid(platform_id="n1", title="Brand New (Unreleased)", artists=["A"]), [SEED])
    # Unmarked, it is most likely the artist's own official release: not unofficial music.
    assert not is_unofficial_candidate(vid(platform_id="n2", title="Brand New", artists=["A"]), [SEED])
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

    def search_youtube(self, q, limit=15, meter=None, token=None):
        self.calls += 1
        if self.boom:
            raise RuntimeError("offline")
        return [dict(u) for u in UPLOADS]

    def search_videos(self, q, limit=15, meter=None, token=None):
        raise AssertionError("unofficial gather must not use YouTube Music videos search")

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
    # Owner, 2026-12-05: remix is one of the terms, so another song's remix by a starting artist is found.
    assert unofficial_relation(_up("Kendrick Lamar - Not Like Us (Remix)", ["Some Channel"], 260), HUMBLE) == "remix"
    assert unofficial_relation(_up("Not Like Us (Remix)", ["Some Channel"], 260), HUMBLE) is None


def test_a_common_word_title_needs_the_artist_named():
    intro = {"key": "i|intro", "title": "Intro", "artists": ["The Band"], "provider": "deezer", "platform_id": "2", "duration": 90}
    assert unofficial_relation(_up("The Other Band - Intro (Remix)", ["The Other Band"], 95), intro) is None
    assert unofficial_relation(_up("The Band - Intro (Remix)", ["The Band"], 95), intro) == "variant"


# UNOFFICIAL-SONGS-001 (rule A): the extra "<artist> unreleased" question, once per distinct lead
# artist across the run and bounded, so the request count stays small.
def test_artist_queries_once_per_artist_and_bounded():
    qs = unofficial_artist_queries([
        {"title": "Song", "artists": ["Playboi Carti"]},
        {"title": "Other", "artists": ["playboi carti"]},
        {"title": "X", "artists": ["Lil Uzi Vert"]},
    ])
    assert [q["query"] for q in qs] == [
        "Playboi Carti unreleased", "Playboi Carti remix", "Playboi Carti mashup", "Playboi Carti leak",
        "Lil Uzi Vert unreleased", "Lil Uzi Vert remix", "Lil Uzi Vert mashup", "Lil Uzi Vert leak",
    ]
    assert qs[0]["seed"]["title"] == "Song"


def test_artist_queries_are_bounded():
    seeds = [{"title": f"S{i}", "artists": [a]} for i, a in enumerate("ABCDEF")]
    assert UNOFFICIAL_ARTIST_BUDGET == 4
    qs = unofficial_artist_queries(seeds)
    # Four artists, four terms each (unreleased, remix, mashup, leak): 16 small searches at most.
    assert {q["artist"] for q in qs} == {"A", "B", "C", "D"}
    assert len(qs) == 16


def test_artist_queries_empty_without_an_artist():
    assert unofficial_artist_queries([{"title": "Song", "artists": []}]) == []
    assert unofficial_artist_queries([]) == []


# UNOFFICIAL-SONGS-001 (rule B): the owner's real rows (measured 2026-12-05), as YouTube's videos
# search returns them. Rows kept today keep the relation they had.
CARTI = {"key": "c|sky", "title": "Sky", "artists": ["Playboi Carti"], "provider": "ytmusic", "platform_id": "c1", "duration": 197}
UZI = {"key": "u|xo", "title": "XO Tour Llif3", "artists": ["Lil Uzi Vert"], "provider": "ytmusic", "platform_id": "u1", "duration": 189}
TRAVIS = {"key": "t|sicko", "title": "SICKO MODE", "artists": ["Travis Scott"], "provider": "ytmusic", "platform_id": "t1", "duration": 312}
DON = {"key": "d|smoke", "title": "Smoke", "artists": ["Don Toliver"], "provider": "ytmusic", "platform_id": "d1", "duration": 200}


def _row(title, channel, duration=180):
    return {"provider": "ytmusic", "kind": "video", "platform_id": title[:11], "title": title, "artists": [channel], "duration": duration}


def test_rule_b_keeps_leaks_and_unreleased_cuts():
    assert unofficial_relation(_row("Playboi Carti - One Day (unreleased)", "VibeCupcake", 170), CARTI) == "leak"
    assert unofficial_relation(_row('Playboi carti - "Slatt Family" (UNRELEASED). Visuals', "UndergroundWrld", 173), CARTI) == "leak"
    assert unofficial_relation(_row("Playboi Carti - Push up (BBY BOI LEAK)", "Brayy", 120), CARTI) == "leak"
    assert unofficial_relation(_row("Lil Uzi Vert - Chosen One (Unreleased)", "Bakin", 85), UZI) == "leak"
    assert unofficial_relation(_row("Lil Uzi Vert - What You Doing (UNRELEASED)", "UNRELEASED FEED", 200), UZI) == "leak"


def test_rule_b_keeps_a_mashup_by_the_x_marker():
    sweet = _row("blaccmass - Sweet Wrap [Travis Scott x Don Toliver]", "MoneyUnderseas", 180)
    assert unofficial_relation(sweet, TRAVIS) == "mashup"
    assert unofficial_relation(sweet, DON) == "mashup"


def test_rule_b_is_not_opened_by_a_title_with_no_marker():
    assert unofficial_relation(_row("blaccmass - MEXIKODRO 2024 (Playboi Carti)", "MoneyUnderseas", 82), CARTI) is None
    assert unofficial_relation(_row("Lil Uzi Vert - Bankteller (produced by blaccmass)", "blaccmass", 160), UZI) is None


def test_the_rows_kept_today_stay_kept():
    assert unofficial_relation(_row("Playboi Carti - Sky ft.Yeat (Mashup)", "Freitas", 259), CARTI) == "variant"
    assert unofficial_relation(_row("Lil Uzi Vert - XO Tour Llif3 ft. 21 Savage (Mashup)", "Freitas", 180), UZI) == "variant"


def test_version_tag_and_og_version_are_markers():
    assert unofficial_relation(_row("Playboi Carti - Hellcat (V4)", "pluggcarti", 221), CARTI) == "leak"
    assert unofficial_relation(_row("playboi carti - molly (not real) (og version)", "ynplugg", 158), CARTI) == "leak"


def test_a_starting_artists_own_official_song_is_not_unofficial():
    # Measured in the app, 2026-12-05: official songs credited to a starting artist joined the queue as
    # "unreleased". Being credited counts as naming the artist; a marker is still required.
    yachty = {"key": "y|free", "title": "free xone", "artists": ["Lil Yachty"], "provider": "soundcloud", "platform_id": "y1", "duration": 100}
    assert unofficial_relation(_up("I LUV IT", ["Camila Cabello", "Playboi Carti"], 214), CARTI) is None
    assert unofficial_relation(_up("Hate Me (feat. ian)", ["Lil Yachty"], 132), yachty) is None
    assert unofficial_relation(_up("Kid Cudi (Unreleased)", ["Playboi Carti"], 150), CARTI) == "leak"


# UNOFFICIAL-YT-001: youtube.com search response parsing and routing.
def _video_renderer(video_id, title, channel, duration="3:21", browse_id="UCchannel", thumbnails=None):
    return {
        "videoRenderer": {
            "videoId": video_id,
            "title": {"runs": [{"text": title}]},
            "ownerText": {"runs": [{"text": channel, "navigationEndpoint": {"browseEndpoint": {"browseId": browse_id}}}]},
            "lengthText": {"simpleText": duration},
            "thumbnail": {"thumbnails": thumbnails if thumbnails is not None else [{"url": "https://i.ytimg.com/one.jpg"}]},
        }
    }


def test_parse_youtube_search_walks_shelves_deduplicates_and_maps_video_rows():
    first = _video_renderer("video000001", "Song (Remix)", "Uploader", "3:21", "UCupload")
    live = _video_renderer("video000002", "Live Cut", "Live Channel", "LIVE", "UClive", [{"url": "https://i.ytimg.com/live.jpg"}, {}, {"url": None}])
    duplicate = _video_renderer("video000001", "Duplicate", "Wrong Channel", "4:00", "UCwrong")
    page = {"contents": [{"shelfRenderer": {"content": {"verticalListRenderer": {"items": [first, live]}}}}, {"other": [duplicate]}]}

    rows = providers.parse_youtube_search(page)

    assert [row["videoId"] for row in rows] == ["video000001", "video000002"]
    assert rows[0] == {
        "videoId": "video000001", "title": "Song (Remix)", "artists": [{"name": "Uploader", "id": "UCupload"}],
        "album": None, "duration_seconds": 201, "year": None,
        "thumbnails": [{"url": "https://i.ytimg.com/one.jpg"}],
        "videoType": "MUSIC_VIDEO_TYPE_UGC", "isExplicit": None,
    }
    assert rows[1]["duration_seconds"] is None
    assert rows[1]["artists"] == [{"name": "Live Channel", "id": "UClive"}]
    assert rows[1]["thumbnails"] == [{"url": "https://i.ytimg.com/live.jpg"}]


def test_search_youtube_posts_web_videos_query_and_returns_youtube_song_urls(tmp_path, monkeypatch):
    page = {"contents": [_video_renderer("video000001", "Song (Remix)", "Uploader", "3:21", "UCupload")]}
    requests_seen = []

    def handler(request):
        requests_seen.append(request)
        return httpx.Response(200, json=page)

    monkeypatch.setattr(net.PACER, "wait", lambda _host: None)
    http = net.Http(httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False))
    http.check_dns = False
    store = Store(tmp_path / "site-search.db", free_floor=0)
    try:
        ytm = providers.YouTubeMusic(http, store)
        tracks = ytm.search_youtube("A Song remix", limit=5)
    finally:
        store.close()
        http.client.close()

    assert len(requests_seen) == 1
    request = requests_seen[0]
    assert request.method == "POST"
    assert str(request.url) == "https://www.youtube.com/youtubei/v1/search?prettyPrint=false"
    assert request.headers["origin"] == "https://www.youtube.com"
    body = json.loads(request.content)
    assert body == {
        "query": "A Song remix", "params": "EgIQAQ%3D%3D",
        "context": {"client": {"clientName": "WEB", "clientVersion": "2.20241126.01.00", "hl": "en", "gl": "US"}},
    }
    assert tracks[0]["provider"] == "ytmusic"
    assert tracks[0]["kind"] == "song"
    assert tracks[0]["url"] == "https://www.youtube.com/watch?v=video000001"
    assert tracks[0]["artists"] == ["Uploader"]


def test_post_json_enforces_meter_cap_and_validates_redirects(monkeypatch):
    monkeypatch.setattr(net.PACER, "wait", lambda _host: None)
    payload = b'{"ok":true}'
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(200, content=iter([payload]))

    http = net.Http(httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False))
    http.check_dns = False
    meter = net.Meter(per_request_cap=1000, daily_remaining=1000)
    try:
        assert http.post_json("https://www.youtube.com/youtubei/v1/search", b"{}", max_bytes=1000, meter=meter) == {"ok": True}
        assert meter.counts["metadata"] == len(payload)
        meter.add("metadata", meter.remaining())
        with pytest.raises(net.BudgetExceeded):
            http.post_json("https://www.youtube.com/youtubei/v1/search", b"{}", max_bytes=1000, meter=meter)
    finally:
        http.client.close()

    redirect_http = net.Http(httpx.Client(transport=httpx.MockTransport(lambda _request: httpx.Response(302, headers={"location": "https://evil.example/"})), follow_redirects=False))
    redirect_http.check_dns = False
    try:
        with pytest.raises(net.BlockedUrl):
            redirect_http.post_json("https://www.youtube.com/youtubei/v1/search", b"{}", max_bytes=1000)
    finally:
        redirect_http.client.close()
    assert len(calls) == 1


def test_unofficial_gather_uses_youtube_search_not_ytmusic_videos():
    cands, ytm = _gather(True)
    assert ytm.calls > 0
    assert "r1" in [candidate["platform_id"] for candidate in cands]


def test_official_upload_guard_rejects_unmarked_but_keeps_official_remix():
    official_video = _up("X - Song [Official Music Video]", ["Uploader"], 180)
    official_remix = _up("X - Song (Official Remix)", ["Uploader"], 180)
    seed = {"key": "x|song", "title": "Song", "artists": ["X"], "provider": "deezer", "platform_id": "seed", "duration": 200}

    assert not is_unofficial_candidate(official_video, [seed])
    assert is_unofficial_candidate(official_remix, [seed])
    assert not is_unofficial_channel_upload(official_video, [seed])
    assert is_unofficial_channel_upload(official_remix, [seed])


# SOURCE-LABEL-001 (owner, 2026-12-06): "add youtube.com as a label so users can know if a song is from youtube music
# or youtube". Same rule as web/src/engine/source-labels.ts.
def test_a_youtube_com_upload_says_youtube_not_youtube_music():
    from airwave_discovery.app import playback_for
    from airwave_discovery.candidates import PROVIDER_LABEL, track_source

    upload = {"provider": "ytmusic", "platform_id": "aaaaaaaaaa1", "url": "https://www.youtube.com/watch?v=aaaaaaaaaa1"}
    song = {**upload, "url": "https://music.youtube.com/watch?v=aaaaaaaaaa1"}
    assert track_source(upload) == "youtube" and PROVIDER_LABEL["youtube"] == "YouTube"
    assert track_source(song) == "ytmusic" and PROVIDER_LABEL["ytmusic"] == "YouTube Music"
    assert track_source({"provider": "deezer", "url": "https://www.youtube.com/watch?v=x"}) == "deezer"
    assert playback_for(upload)["open"] == [{"provider": "youtube", "label": "Open in YouTube", "url": upload["url"]}]
    assert playback_for(song)["open"][0]["label"] == "Open in YouTube Music"
    # The embed works off the id wherever the song was found.
    assert "aaaaaaaaaa1" in playback_for(upload)["embed"]["url"]
