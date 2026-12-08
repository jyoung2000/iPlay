# The Underground↔Mainstream slider reads the song, not just the artist — POP-SLIDER-001

Owner, 2026-12-08:

> "Also ensure the 3 sliders, users listening mood, and users favorite artist all accurately affect the find my next
> favorites button"

An audit of all five inputs found four of them wired and working, and one broken: **Underground↔Mainstream**.

## What was wrong

The slider reads how widely played a song is. Its best signal is the song's **own** listen figure — Deezer's track
rank, or a SoundCloud play count — which the providers hand over in an `extra` bag:

```ts
// deezer.ts:95
extra: { album_id: String(alb.id ?? ''), popularity: x.rank ?? null },
// soundcloud.ts:174
extra: { license: e.license ?? null, plays: Number(e.playback_count) > 0 ? Number(e.playback_count) : null },
```

But `makeTrack` **flattens** that bag onto the track:

```ts
// track.ts:89
if (p.extra) Object.assign(t, p.extra);
```

so the value lands at `track.popularity`, and `track.extra` exists on no song the app builds. Both readers went looking
under `extra`:

| Reader | Read | Found |
| --- | --- | --- |
| `popSignal` (local-api.ts) | `t.extra.popularity`, `t.extra.plays` | nothing, always |
| `characteristicsOf` (local-api.ts) | `c.extra.popularity` | nothing, always |

So the song's own listen figure never reached the scorer. The slider fell through to its last resort — the **artist's**
cached follower count — which is one reading for every song by that artist. Songs by the same artist could not be told
apart at all, and an artist with no cached follower count gave no reading whatever.

Measured, four equally-related songs whose Deezer ranks span 1000 → 1,000,000 (a 1000x spread):

- before: full Underground and full Mainstream returned the **same order**, and every song got the **same**
  `listeners` factor.
- after: Underground returns `Quiet One, Quiet Two, …` and Mainstream returns `Loud Two, Loud One, …` — reversed, with
  the high-rank song at `listeners` > 0.9 and the low-rank one pinned to `POP_FLOOR`.

The same flattening silently disabled a third signal: an Apple Music song's `primaryGenreName`, which should become the
song's genre tag when the service sends no tag list.

## The fix

One reader that accepts either shape, used by all three sites:

```ts
// local-api.ts
export function extraField(t: unknown, key: string): unknown
```

A real top-level value wins; `null` or missing falls through to a nested `extra` bag; `0` counts as a reading. So a song
built by `makeTrack` (flattened), restored from disk, or constructed in a test all read alike, and `track.ts` keeps
flattening — nothing that reads `album_id`, `video_type`, `license` or `found_by` at the top level is disturbed.

Used in:

- `popSignal` — `popularity` (Deezer rank) and `plays` (SoundCloud).
- `characteristicsOf` — `popularity`, and `genre` for the Apple tag.

How the reading is applied did not change (`engine.ts`): a neutral slider writes no factor at all, an unknown reading
leaves the song alone, and at full lean the automatic scene-size band is relaxed away (POP-SLIDER-002).

## The other four inputs

Audited the same way, each varied alone between two runs of the real engine with everything else fixed:

| Input | Verdict |
| --- | --- |
| Familiar↔Adventurous (`adventurous`) | Wired and correct — moves tier quotas, the reserved new-artist share and the novelty weight; reported back on the result. |
| Underground↔Mainstream (`popularity`) | **Was broken, fixed here.** |
| Older↔Newer (`newness`) | Wired and correct — full Older leads with old records, full Newer reverses it; neutral writes no factor. |
| Listening mood | Wired and correct — a mood held to chosen genres changes what the services are asked for; two moods bring back different songs; turning mood-led discovery off removes the asks. |
| Starred artists | Wired and correct — which artist is starred decides which songs come back; one star is enough with no starting song and no history (NEXT-FAV-COLD-001). |

## Verification

- `web/src/engine/pop-slider-signal.test.ts` — 8 cases on the signal itself, written first and RED
  ("expected null to be 1000" from `characteristicsOf` on a Deezer rank of 1000).
- `web/src/engine/five-inputs-audit.test.ts` — the whole audit, 17 cases driving the real engine end to end, including
  the same-size-artists reversal above.
- `web/src/engine/engine-pop.test.ts` — the existing popularity tests, unchanged and still green.
