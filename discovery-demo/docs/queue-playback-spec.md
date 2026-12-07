# jPlay queue and playback spec — one queue, instant sound, starred-artist preloading

Owner's request (2026-12-06), verbatim, that this spec answers:

> "Preload should also preload music from users favorited artist in the current algorithm."
> "how can we play music faster or how can we play music while it downloads. Sometimes it takes way to long to play
> music on the artist page or on search and sometimes finding songs on android auto doesn't work and doesn't add
> anything to queue. This is the biggest issue, waiting for users favorite track to play is awkward."
> "playing a song from the artist page or from search shouldn't make a new queue but the song played should be added to
> the top of the now playing queue. The app should have a unified queue between search and artist pages so playing songs
> from either isn't starting a fresh or random queue unassociated from the preloaded songs."

**Inputs.** `design-queue-playback-astra.md` (engineering-first) and `design-queue-playback-fable.md` (architecture-first,
authored in this session by `gpt-6-astra-900k` in the slot the twin convention gives `claude-fable-5` — that model was
unreachable from this runtime; both reconnaissance passes ran on `deepseek-v4.1-flash` because the runtime exposes no
model pin). Every file:line below was re-verified against the tree before being written here.

**Status:** design only. Nothing here is built or tested yet; no rule below has a passing test.

---

## Where both agreed — this is the spec

**One queue.** There is a single now-playing queue: what the listener hears, what the skip buttons walk, what the
preloader loads, what the car sees, and what a tap edits. A song played from search, an artist page or an album page
**joins that queue at the top** — directly after the song playing, or first when nothing plays — and plays from there.
Today that is the `+` button's action alone (`queueNext` → `insertAfter`, `App.tsx:1187-1196`,
`engine/queue-context.ts:74-80`); a plain tap instead replaces the queue via `playingContext = '@search'`
(`App.tsx:1977-1978, 854-856`).

**Preload the listener's stars.** The active algorithm's starred artists already drive discovery
(`favArtistsStore`, ARTIST-FAV-001; `local-api.ts:1938-1945, 2765-2770`) but never reach the preload feed
(`cacheTracks` = `preparationTracks(playing, upNext, activeItems, seeds+queue, saved-on-saved-tab)`,
`App.tsx:1264-1268`; → `queue-preload.ts:125-130, 273`; `preloadPlan` at `engine/queue-controls.ts:70-72`). Their top
songs come from the existing `api.artistSongs` call (`api.ts:754-755`). The lane is bounded, switchable, and
deferrable — starred artists are taste, not consent to spend data.

**Give the press its own budget.** Today a tap runs the patient background chain: `findFullSong` across ~9 providers × 4
phrasings (`full-song-chain.ts:105, 199`), each HTTP call at `(timeoutMs ?? 30_000) + 5_000` with 2 retries
(`native-http.ts:111`, `net.ts:234-300`), the cheap preview **last** (`full-song-chain.ts:290`), then the whole file
before sound (`local-audio.ts:35-36, 205-230`). A press gets a short deadline and a cheap first lane; the strict
recording/version/duration checks are untouched.

**The car asks, it does not write.** `appendFound` refuses the queue while the phone page is live
(`EnginePlayer.kt:652-659`) and `onAddMediaItems` answers an empty list (`PlaybackService.kt:1420-1427`) — the owner's
"songs found, nothing added". The engine asks the live page to add; a page-less session appends itself.

**Measure before claiming.** Press-to-first-sound on the owner's phone, p50 and p95, before and after. No number is
claimed until it is measured; the in-repo precedent figures are 4,624 ms / 622 ms (`docs/release-0.20.35.md:18`) and
~5-6 s per retry (`docs/release-0.20.36.md:6`) — release notes, not a press-to-sound measurement.

## Where they differed — ruling

| # | Difference | Ruling |
| - | --- | --- |
| D1 | Delete `SEARCH_CONTEXT` outright (Fable) or keep it for saved lists (Astra) | **Keep saved lists as their own queue scope** (PLAYLIST-QUEUE-001), **on condition** that every queue row carries provenance (`added` / `seed` / list id) so "why is this row here" is answerable without a scope. |
| D2 | Starred-artist lane before the rest of the queue (Astra) or after it (Fable) | **Before the rest of the queue**, capped at **2 songs per artist, ≤12 artists, ≤24 songs**, because the owner's complaint is the tap; uncapped, the lane would starve the queue it complements. |
| D3 | A preview may be a press's sound (both) — must it be disclosed? | **Yes, disclosed** ("playing the preview while the full song downloads"), pinned by a test, per PLAYER-TRUTH-001. |
| D4 | The engine appends and the page adopts (Astra) or only the page writes (Fable) | **Only the page writes while it is live**; the engine keeps its own append for a page-less session and for a press it already owes (`owedNextFrom`). One writer. |
| D5 | Per-case latency targets (Astra) or a distribution (Fable) | Both: **p50 ≤ 1 s / p95 ≤ 3 s** as the frame, with the per-case rows below as the p95 detail. |

## Rules

| ID | Rule |
| --- | --- |
| **ONE-QUEUE-001** | A song played from search, an artist page or an album page joins the single now-playing queue at the top (after the song playing, or first) and plays there. Those screens no longer set a queue scope of their own. |
| **ONE-QUEUE-002** | "Play songs by &lt;artist&gt;" and an album's Play all enqueue that list after the current song (bounded), then play its first row; the block is leaveable with Next. |
| **ONE-QUEUE-003** | A saved list keeps its own order as the queue (PLAYLIST-QUEUE-001) — a deliberate exception, pinned by its tests. |
| **ONE-QUEUE-004** | Every queue row records its provenance (`added`, `seed`, saved-list id) so the queue can explain itself without screen scopes. |
| **PRELOAD-FAV-001** | The preload feed includes the active algorithm's starred artists' top songs via `api.artistSongs`: 2 per artist, ≤12 artists, ≤24 songs, round-robin. |
| **PRELOAD-FAV-002** | The lane is ordered after the song playing and the visible Up Next and before the rest of the queue; the GB cap and a paused metered allowance still win. |
| **PRELOAD-FAV-003** | Per-artist answers are cached keyed by artist (7 days, `fullSong`-style), so an algorithm switch re-selects the lane without re-downloading it. |
| **PRELOAD-FAV-004** | The lane is a setting: on/off (default on) and songs-per-artist (1-4, default 2), beside "Songs to preload". |
| **FAST-SOUND-001** | A press makes sound as soon as any provider answers with a stream or preview; the full recording replaces it when it lands. |
| **FAST-SOUND-002** | A press's own provider search runs under a press budget (per-provider ~6 s, no retries, first confident match); a background pass may continue the patient search. Strictness unchanged. |
| **FAST-SOUND-003** | The cheap preview lookup runs first for a press (it is the last leg today). |
| **FAST-SOUND-004** | Warming extends to intent: the row under the pointer, and the first ≤3 visible rows of an open artist page or search list; cancelled when they leave view. |
| **FAST-SOUND-005** | A preview standing in for a press is labelled as such while it sounds (PLAYER-TRUTH-001). |
| **CAR-ADD-001** | Songs the car found reach the one queue while the phone page is live: the engine asks the page to add; only a page-less session appends itself. |
| **CAR-ADD-002** | An explicit car "add to queue" answers with the row actually added (or a truthful failure), never an empty list. |
| **QUEUE-PLUS-001** | `+` remains "add without playing, to this target" (per `addTargetOf`, `queue-context.ts:56-62`); a tap is "add at the top and play". The labels state the difference. |

## Tests each rule will name

| Rule | Test |
| --- | --- |
| ONE-QUEUE-001/004 | new `queue-one.test.tsx` (a search tap and an artist tap each grow the queue by exactly 1, keep `activeItems`' preloaded rows, and leave the scope alone); rewrite `search-add.test.tsx`, `engine/search-queue.test.ts` |
| ONE-QUEUE-002 | `queue-one.test.tsx` (Play all appends the list's first N after the current song) |
| ONE-QUEUE-003 | existing `playlist-queue.integration.test.ts`, `saved-list-queue.test.tsx` must keep passing untouched |
| preload feed | `engine/queue-context.test.ts` (order: current → Up Next → fav lane → queue), `engine/open-fill.test.ts` |
| PRELOAD-FAV-001..004 | new `engine/preload-fav.test.ts` (cap, round-robin, cache-key by artist, allowance deferral, the settings roundtrip) |
| FAST-SOUND-001..005 | `engine/full-song-chain.test.ts` (press budget, preview first), `next-dry-fetchable.test.tsx`, a new `press-sound.test.tsx`, and the disclosure assertion |
| CAR-ADD-001/002 | `CarSearchTest` (extended: search still does not mutate), new instrumented queue-add test, plus head-unit/DHU evidence |
| all | the six search-context fixtures (`shuffle-round`, `shuffle-start`, `shuffle-once`, `shuffle-redeal`, `shuffle-browse-stable`, `next-dry-fetchable`) move to a queue-context way of placing a row |

## Acceptance

| # | Criterion |
| - | --- |
| A1 | Press → first sound on a held file ≤400 ms (median of 5) |
| A2 | Press → first sound on a starred artist's row ≤1.5 s with the lane, ≤3 s without |
| A3 | Press → first sound on a cold search hit with a preview ≤3 s |
| A4 | A search/artist tap changes the queue scope not at all and grows the queue by exactly 1 |
| A5 | After A4 the 100 preloaded rows are still in `activeItems` |
| A6 | The fav lane requests ≤24 songs, ≤2 per artist, and the queue's own next song still outranks them |
| A7 | Car, page live: Find similar grows the queue and the next press plays one of the new songs |
| A8 | A paused allowance ⇒ the fav lane defers and requests nothing |
| A9 | p50 ≤ 1 s, p95 ≤ 3 s press-to-first-sound on the owner's phone, each published with its before-number |

## Deviations from both inputs, with reasons

1. **`FAST-SOUND-005` is new.** Neither input required the disclosure as a rule; PLAYER-TRUTH-001 already promises that
   what sounds is what is shown, so a standing-in preview must say so.
2. **`QUEUE-PLUS-001` is new.** Both inputs moved a tap to "add at the top"; neither said what happens to `+`, and an
   unexplained duplicate control is exactly the kind of inconsistency the owner reports as a bug.
3. **`ONE-QUEUE-004` is new.** It is the condition that makes the saved-list exception safe (D1).
4. **The `ArtistView` "Play songs by" path is kept, not replaced.** The owner asked about *a* song; deleting the
   artist's Play all would remove a control he uses. Bounded append (ONE-QUEUE-002) preserves it.
5. **No speed number is asserted.** Every latency figure above is a target with a measurement method attached; none is
   claimed as achieved, and no test may pass by asserting a stopwatch against an unmeasured baseline.

## Phasing

P0 PRELOAD-FAV (2 files + a settings row, ships alone) → P1 ONE-QUEUE (+ the six fixtures) → P2 FAST-SOUND →
P3 CAR-ADD (with device evidence).

## Open questions for the owner

1. The starred-artist lane on by default at 2 songs per artist / 24 total — or Wi-Fi-only by default?
2. After a tap, should the rest of that artist's page follow into the queue (so Next keeps the artist), or only the
   tapped song?
3. Is a saved list still its own ordered queue now that search and artist taps no longer start a walk?
4. Should the car's found songs play immediately (the next press) or only join the queue for later?
