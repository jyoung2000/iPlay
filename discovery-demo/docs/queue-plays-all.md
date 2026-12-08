# The Discover queue plays all of itself — QUEUE-PLAY-ALL-001

Owner, 2026-12-08, verbatim:

> "Can you ensure the discover queue can load and find [songs] based on the user moods before all songs in queue in
> played. A song that hasnt been played for 0 seconds but skipped still counts as a play. Right now I play songs from
> my queue and I feel like all songs aren't being played in queue before running out songs and needing to wait to find
> more songs. Ensure this isn't the case and the queue works on Android and Android auto."

## The rule

1. **Every unplayed song in the queue takes its turn before the queue needs more.** The queue is out of songs only
   when it really is out of songs.
2. **Songs already on the phone go first.** A song still downloading is taken only once no held song is left unplayed,
   and it is streamed from its platform while its file comes down — the same thing in-order playback already did
   (PLAY-IN-ORDER-001).
3. **A song no platform can give is still passed over.** It is not on the phone and cannot be streamed, so it waits.
4. **A song skipped at 0 seconds counts as a play.** It has had its turn in the round, and it counts towards the
   top-up share.
5. **More songs are looked for before the queue runs out**, led by the listening mood (AA-TOPUP-60-002).

## What was wrong

Under shuffle the next song was chosen only from songs whose whole file was already downloaded. With none of those
left unplayed, the round was declared over and the queue asked for more — while unplayed songs sat in it. A queue of
ten songs with four downloaded played those four and then waited.

- `web/src/util.ts`, `stepQueue`: `choosable = playable.filter(ready)`; with nothing fresh in it,
  `if (o.repeat !== 'all' && !o.manual) return null`.
- `android/.../engine/PlayQueue.kt`, `findNext` shuffle branch:
  `order.filter { isPlayable(items[it]) && !playedThisRound(it) }`.

The phone page was the worse of the two. The native engine already had a rescue for a Next press with the page closed
(`advanceFetchable`, AA-NEXT-DRY-001), but the page itself — the app open, which is how the owner listens — had none,
so automatic advance simply stopped.

## How it works now

A second tier, not a looser filter. Rule 2 is why: the held-files tier is tried first and unchanged, so nothing about
normal listening moves while the downloads keep up. The second tier only replaces a stall.

| Where | What changed |
| --- | --- |
| `web/src/util.ts` | `stepQueue` takes `readyLater`; after the held tier finds nothing fresh, the `later` tier takes an unplayed song that tier accepts. |
| `web/src/App.tsx` | `laterReady` (`orderReady` while shuffled) goes into `queueOpts`; the gate after the step accepts it; `upNext` shows the same two tiers, so the row the player cues and blends into is the one Next would play (QUEUE-NEXT-001). |
| `android/.../engine/PlayQueue.kt` | the matching `later` tier in `findNext`, on `canStream` — wired in production as `Streams.streamable(song.source)` (`EnginePlayer.kt:181`). |

Deliberately unchanged:

- `listStart` (SHUFFLE-START-001): a list must not *open* on a song still loading while a held one waits. That rule is
  about where a list starts, not about every later step, which is why the fix does not touch it.
- `followReady`: its shuffle contract is still held-files-only. The tiering sits above it.
- The repeat-all new-round path, and `EnginePlayer.kt:1237` (`onQueueDry` only when `queue.shuffle`). The 60% ask below
  covers the shuffle-off case in practice, and relaxing that line would start Discover top-up when an album played in
  order reaches its end.

## Finding more before the queue runs out

Already in place on both paths, and now pinned by tests rather than changed:

| Path | Who asks | Where |
| --- | --- | --- |
| Phone, app open | `useEffect([playingKey])` → `askQueueTopUp` → `api.queueRecommend` | `web/src/App.tsx` |
| Car / app closed | `ServiceListening` on every engine state change | `web/src/car-main.ts:163`, `web/src/engine/service-listening.ts:124` |
| The gate both hit | `queueShareGuard`: `inPlayer * 100 >= size * 60`, or `remaining <= LISTENING_LOW_WATER` | `web/src/engine/local-api.ts` |

A 0-second skip counts because `play()` adds the song to `playedRef` the moment it starts, before any listening time
(`web/src/App.tsx:804`), and the car path sends the engine's own `played` array.

## Verification

Reproduced first, with the fix absent:

- `web/src/queue-plays-all.test.ts` — "expected [ 'a', 'b', 'c', 'd' ] to have a length of 10 but got 4".
- `android/app/src/test/.../engine/QueuePlaysAllTest.kt` — the same on the Kotlin engine.
- With `laterReady` forced to `undefined` again afterwards, the two app-level cases fail ("plays every song in the
  queue", "Up Next never goes empty while songs remain"), so the tests do catch the bug.

Then green:

- `web/src/queue-plays-all-app.test.tsx` drives the real `App` with only two of six songs downloaded and lets the songs
  play out with no button pressed: all six play, the two held ones first, Up Next names what plays next, and
  `queueRecommend` is asked as the songs go by.
- Focused web run across 14 queue and shuffle files: 124 tests, pass. `tsc --noEmit` clean.
- Android unit suite: 663 tests, 0 failures, 103 suites.

Not yet done: the queue walking past undownloaded songs has not been watched on the owner's phone or over Android Auto.
