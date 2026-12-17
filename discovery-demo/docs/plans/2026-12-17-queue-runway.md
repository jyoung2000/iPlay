# jPlay 0.20.104 — queue runway and the car's pick in place

## 0.20.105 local follow-up — two gaps in the shipped 0.20.104-rc.1

- `App.tsx` still prepended `visibleSeeds` **outside** `preloadOrder`. When 100 starting songs were heard, they occupied all 100 download slots before the fresh Discover rows. It now passes seeds and Discover rows into one `preloadOrder`; `runway.test.ts` covers 100 heard seeds followed by 25 fresh songs.
- `BackgroundFill` stopped trying after four no-growth rounds, forever until the queue was cleared. Failed searches now back off at 3/15/30/60 seconds and then every five minutes while the service's own work budget permits. A commit with new song keys resets the short cadence; unchanged scoring phases do not. `background-fill.test.ts` was red against the old cap and is green with the fix.
- **0.20.104-rc.1 does not include either follow-up.** The owner approved a new branch and 0.20.105 Android prerelease, with Windows builds local. Verified: tsc; vitest 4340 passing with one 5-second load timeout passing alone (4/4); 713 Android JVM tests; 144 Windows node tests; Vite build; two signed APKs (vc168, same cert as vc167, identical 69-file web bundle in both) and Windows setup/portable (identical web bundle). Installed universal APK on emulator-5594: `versionName=0.20.105`, loaded queue UI; selected a queue song and native playback position advanced 5,576→12,784 ms with no error, then paused.

## Report

1. "Improve and ensure the findings and recommendations load frequently and has a system or math to ensure the user
   never reaches the end of queue or can always discover, find and preload more songs before the user is close to the
   end of the queue, so they aren't waiting on anything to download, not listening to music."
2. "Queue on Android Auto sometimes deletes songs or gets stuck when selecting and playing a song from queue."

## Causes found (0.20.103, by reading and on the Android x86_64 emulator)

### Queue

- **The preload window was positional.** `QueuePreloader.recomputeTarget` wants the first `preload_count` (100) keys
  of the list it is given, and the list the app gave it was the starting songs plus the result rows in RESULT order,
  heard rows included (`App.tsx` `queueTracks`). Rows a top-up appended past position 100 were never downloaded while
  the app was open; heard rows kept their window slots. Under shuffle the play order (`queueRows`) is not the result
  order at all, so the window did not even follow the first unheard songs.
- **The hidden fill counted rows, not unheard songs.** `BackgroundFill.needsRefill` asked
  `needsMoreCandidates(tracks, 100)` with every row of the queue; the loader answers "enough" once it has seen 100
  distinct rows. With the app hidden, a queue of 100 rows with 90 heard never asked for more — while `openFillNeed`,
  the function that would have filled it, already excluded heard songs. Measured: 50 rows, 45 marked heard, app sent
  Home: no fill started in two minutes, queue still 50 rows (`gates-102/hear-most.js`).
- **The low-water mark was a fixed five** (`LISTENING_LOW_WATER`), a figure from when a run took 30-60 s, with no
  account of skipping. The owner's 60% rule (AA-TOPUP-60-002) fires earlier for any queue of 50 rows or more, so this
  was not what let queues run dry, but it is where the "math" lives.

### Android Auto

- `PlaybackService.onSetMediaItems` built the plan for a tapped row from `player.getMediaItemAt(i)`, the PUBLISHED
  timeline. Under shuffle that timeline is only the song playing and the songs still to come (AA-SHUFFLE-ONCE-001,
  `EnginePlayer.shownOrder`). `CarQueue.planFor` then returned that window and, with no phone page live,
  `EnginePlayer.handleSetMediaItems` did `queue.set(entries)`: the engine's queue was REPLACED by the window and every
  song already played was deleted. A played song tapped from the car's queue list (which shows the whole queue,
  CAR-QUEUE-SYNC-001) was not in the window, so it was put at the FRONT of a queue that had just lost its history. A
  song `MediaHub.findSong` could not match dropped out of `entries`, so `indexOfFirst(...) = -1 -> 0` played the first
  row instead, or an empty list played nothing: "stuck".

## Changes

### QUEUE-RUNWAY-001 (`web/src/engine/runway.ts`)

- `preloadOrder(rows, keyOf, {currentKey, heard})`: the song playing, then the unheard rows in play order, then the
  heard rows. `App.tsx` gives the preloader this order (built from `queueRows`, the play order), so the "Songs to
  preload" count covers the next songs that will actually play. `BackgroundFill` gives the hidden loader the same
  order.
- `runwayLowWater(preloadCount, queueSize)`: the skip-proof lead `ceil((findSeconds 180 + downloadSeconds 20) /
  skipSeconds 10) = 20`, bounded below by the old five, above by half the preload count and by the 40% the 60% rule
  leaves unplayed (so it never asks before that rule would: 55% of a 20-song queue played is still refused). It rides
  with the share rule in `topUpShare` and `queueShareGuard` (once per new first play); the fixed five stays the hard
  floor in `needsListeningDiscovery`.
- `BackgroundFill` takes `heard()`; `needsRefill` judges the unheard rows only, a queue heard to the end asks when the
  loader may fill at all (`QueuePreloader.mayFill`), and `poke()` re-judges on every engine state (a song finished or
  skipped with the app closed). `LocalApi.heardQueueKeys()` exposes the heard set to the service page.

### CAR-PICK-IN-PLACE-001

- `CarQueue.pickInPlace(chosenId, queueIds, requestedIds)`: a request whose songs are all already in the queue, the
  chosen one included, is a pick — returns the chosen song's index; otherwise null (a new list or a found single, as
  before).
- `EnginePlayer.handleSetMediaItems` (no page live): a pick selects in place (`queue.select`), the queue, its played
  songs and its round untouched. A chosen song the phone cannot match changes nothing instead of playing the first
  row. `EnginePlayer.queueEntries()` / `EngineHub.queueEntries()` expose the whole queue with each row's media id.
- `PlaybackService.onSetMediaItems` builds `queueNow` from the engine's whole queue, falling back to the published
  timeline only before the player exists.

## Verification

- `runway.test.ts`: the runway figures (20 at the defaults; 8 for a 20-row queue; the five floor); the preload order;
  the hidden fill asks with 3 of 4 heard (before: read as full), asks for a queue heard to the end only when the loader
  may fill, does not ask with 4 of 4 unheard, and asks after a `poke` once a song is heard.
- `listening-heard.test.ts`, `discovery.integration.test.ts`, `mood-live.test.ts` etc.: the owner's 60% rules unchanged
  (41 tests), including "a replay does not re-ask".
- `CarQueueTest`: a row of the queue tapped under shuffle (request = published window) is a pick at its queue index; a
  played row tapped is a pick, not a front insert; a found single and a new list are not picks.
- Emulator (see the table in the final report): 50-row queue, 45 marked heard, app sent Home.

## Not verified

- No Android Auto head unit: the car pick is proved by the pure-Kotlin plan and by reading `handleSetMediaItems`; the
  Media3 request shape (a single item with the row's media id) is the one the existing AUTO-QUEUE-001 path handled.
- A chosen song with no file and no link still waits on the service page's download (SEARCH-DL-001 path) and gives up
  after `FILE_WAIT_GIVE_UP_MS`; that path is unchanged.
- No physical handset.
