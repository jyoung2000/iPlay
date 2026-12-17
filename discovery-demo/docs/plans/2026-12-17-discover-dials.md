# jPlay 0.20.103 Discover dial checks

## Report

"The 3 sliders don't work and it feels like the sliders aren't taking into account when discovering / recommending music and when using the Find new music button; also ensure the slider persist."

## What was measured first (0.20.102 on the Android x86_64 emulator)

- Dragging and tapping the three dials by real touch (`adb input swipe/tap`) moved them, the level line under them changed, and `GET /api/settings` through the engine bridge returned the new values within a second. After a WebView reload and after `am force-stop` + relaunch the three dials came back at the moved positions. Persistence was already correct; the `PUT /api/settings` path reads, merges and writes under one lock.
- A Find new music run at full Underground (popularity 0) with five starred pop artists: of 50 chosen rows, 46 had a Deezer listen rank; the median was 10^5.82 (about 660k), the lowest quartile 10^5.73, and NO artist in the whole 153-row pool sat under rank ~400k. The `listeners` factor had been applied (46 rows carried it), but every mainstream row was pinned at the same 0.25 floor, so their order did not change, and nothing underground had been gathered for the factor to lift. Every lane the search ran (artist radio, top songs, related acts, collaborators, catalogue searches) lists a scene's biggest names by construction.
- Only 5 of those 50 rows carried an `age` factor and only 5 had a release date, although Deezer's detail read ran for 33 of them. Rows shown by the first wave kept the first wave's blank copy for good: `appendFillPhase` refreshed a kept row only when the later phase chose it again.
- Deezer's artist radio and top-song listings carry no release date at all; the date arrives only through the album read.

## Changes (DISCOVER-LEAN-001)

- `pipeline.gather` takes `lean: { popularity, newness }` (from `E.popularityOf/newnessOf` of the saved settings) and, outside a deadband of ±0.1 on the slider, adds lanes:
  - `deezer-underground`: Deezer's related list for the starting artist with each act's follower count (`relatedArtists` now returns `fans`), sorted ascending; at a slider of 0.25 or below the walk takes a second hop through the related lists of the three least-followed acts. Three acts under a follower ceiling (300k at the deadband, 40k at full Underground, log-interpolated) are opened for three top songs each, relation `underground_artist_top`; the least-followed stand in when nobody fits.
  - `deezer-deep-cuts`: the starting artist's own listing to a hundred songs, keeping those under a quarter of its biggest song's rank and under 200k, relation `deep_cut`. A separate source because one source's rows share one per-source cap taken a row at a time across the seeds, and five seeds' nine related-act rows filled it before any deep cut was reached.
  - `deezer-era`: album listings (every album dated) for the starting artist and two related acts, opening the earliest albums for Older or the latest outside the new-release window for Newer, two per artist past 0.75 lean; three songs per album with the album's date, relation `era_album`.
  - A Mainstream lean keeps the genre charts even when `skipCharts` (small scene) is set.
- `underground_artist_top` feeds the artist factor like `related_artist_top`; the three new relations are direct connections for the listening-focus filter (`discoveryFilter`) and the starred-artist preference, so an untagged deep cut is not dropped as an unrelated search hit.
- `appendFillPhase` takes `refresh`: the phase's scoring of every candidate; a kept row the phase did not choose again takes its reading (release date, genres, factors). `merge` passes `serialise(scored)` for the metadata and final phases.
- Unknown data past the deadband is half a match: a song with no listen rank (or no release year) is multiplied by `1 - |lean| * 0.5` (`unknownLeanFit`), shown as `listeners_unknown` / `age_unknown`. Measured before this: at full Underground the list was led by songs with no rank at all, because unknown read as a full match while every judged mainstream row was pulled to the floor.
- `leanFloor(base, lean)`: past half lean the `listeners` and `age` floors fall linearly from 0.25 to 0.1 at the end of the dial. Up to half lean nothing changes. Both ranking changes apply to the v2 scorer only; the Python-parity golden scorer is byte-stable.
- The neutral middle makes exactly the requests it made before (asserted by `lean-discovery.test.ts`).

## Verification

- `lean-discovery.test.ts` (fake HTTP): deadband silence; full Underground opens Tiny and Small, not Mid or Big; a strong lean walks the second hop and finds Hidden Act; the mildest lean stays on hop one; deep cuts are the low-rank songs, not the second hit; the lane credits its artists to the artist factor; Older opens the earliest album, skips singles and the latest; Newer opens the latest outside the new-release window; past 0.75 two albums per artist. `lean-focus.test.ts`: untagged deep-cut / less-followed / era rows pass the focus filter, an untagged search hit does not (fails without the allow-list change). `discovery.test.ts`: a kept row not chosen again takes the `refresh` copy; a batch copy wins over it. `engine-pop.test.ts`: `leanFloor` shape; half lean still bottoms at 0.25. `engine-age.test.ts` and `five-inputs-audit.test.ts` updated for the new full-lean floor (one 1971 fixture's real 0.167 pull was being masked by the old floor).
- Live probe (`AIRWAVE_LIVE=1`, not committed): for Backstreet Boys the lane returns Jessica Folcker, Joey McIntyre and Vanessa Amorosi plus three deep cuts at ranks 65,770 / 103,363 / 112,787 against hits at 900k.
- Emulator, same five starred artists, queue cleared before each run, settings written through the bridge and read back:

  | Dials | rows with a rank | median log10 rank | lowest quartile | rows with a year | median year |
  |---|---|---|---|---|---|
  | Underground + Older (0, 0) | 46 of 50 | 5.57 | 5.08 | 27 | 2012 |
  | Neutral (0.5, 0.5) | 44 of 50 | 5.82 | 5.62 | 36 | 2022 |
  | Mainstream + Newer (1, 1) | 46 of 50 | 5.85 | 5.73 | 33 | 2023 |

  Underground + Older placed 15 rows from the new lanes (11 less-followed acts, median rank 10^4.96; 2 deep cuts incl. a 10^3.08; 2 period albums, 1994 and 2007); the neutral run placed none. On 0.20.102 the same Underground run read 5.82 / 5.73 — indistinguishable from Mainstream.
- Windows node tests, Android JVM tests and the full vitest run: see the release commit message.

## Not verified

- No physical handset; no Android Auto head unit.
- A row kept from the first wave still occupies its artist's slots (QUEUE-FILL-KEEP-001), so a starting artist's deep cuts reach the bench rather than the list when its hits were shown first. The deep cuts are in the pool for the next re-rank and top-up.
- Deezer's related lists for the biggest pop acts can be exhausted of small artists even at two hops; the lane then opens the least-followed acts it has, which may still be well-known.
