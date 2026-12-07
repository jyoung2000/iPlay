# Back and Forward walk one play history (FORWARD-HISTORY-001)

Owner, 2026-12-06: *"the forward button does not go back forward to the same song if the user pressed the
back button, ensure the forward button is consistent like the back button."*

## The rule

Back and Forward walk **one** trail — the songs that actually played, in the order they played.

- **Back** returns to the song that played before the one now playing, skipping songs the queue can no
  longer play or no longer holds.
- **Forward** returns to the song the listener walked away from, and again for each further press,
  until the end of the trail. From there the round carries on as before.
- Walking the trail does **not** erase it. Only a *new* pick (a song chosen from a row, a search, a saved
  list, or a Next press once the trail is walked out) starts a new branch: it drops whatever was ahead
  of the listener's place, exactly as a browser's history does.
- The song Forward will play is the queue's own next song: it is the first **Up Next** row, what the
  player cues and blends into, and what a song's natural end plays (QUEUE-NEXT-001). Up Next and the
  button can never name different songs.
- The trail is a *navigation* history, not the round. Under shuffle, a Next press at the end of the
  trail still draws from the round (SHUFFLE-STAY-001), and the round's own order is untouched.

## Where it lives

| Product | Code | Test |
| --- | --- | --- |
| Shared web engine (Windows app, the phone's foreground page) | `web/src/util.ts` `historyStep`; `App.tsx` `historyPosRef`/`pushHistory`/`forwardTrail`/`goPrev` | `web/src/history-forward.test.tsx`, `web/src/util.test.ts` |
| Android engine (lock screen, Android Auto, native queue) | `engine/PlayQueue.kt` `trailAt`, `trailBack`, `trailForward`, `played(i, at)`, `advance`, `previous`, `roundTimeline` | `engine/PlayQueueForwardHistoryTest.kt`, `engine/PlayQueuePreviousHistoryTest.kt` |

The trail position is not saved: a restored queue puts the listener at the newest entry for the song it
holds (`Control.trail`), so an older save without a trail keeps its old behaviour — Back falls back to
the list's own order.

## What it does not change

- Back still walks the trail, never the round's drawn order (CAR-PREV-HISTORY-001).
- Automatic advance at a song's end still waits for a held song (SEAMLESS-NEXT-001).
- A queue restored from a save, or a song the trail does not track, behaves as before.
