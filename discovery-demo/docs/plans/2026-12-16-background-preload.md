# jPlay 0.20.102 background preload checks

## Report

After a Now Playing refresh with the 100-song preload target, the owner left jPlay for about 20 minutes and returned to 36 ready songs.

## Causes found

- The refresh handoff had two halves. The activity cleared the queue and then sent a second request for the replacement search. When Android hid or dismissed the activity between the two, the replacement search never started.
- The download queue scheduled its retries, timeouts and maintenance beat with document timers. Chromium freezes those while the WebView is hidden, so a hidden page stopped making progress even though the foreground service was still running.
- A song counted toward the 100 as soon as it had a stream link. When that source failed, the row kept its slot and nothing later in the list was prepared in its place.
- A service recreated by Android after a process kill did not know a fill had been in progress.

## Changes

- `/api/queue/clear` with `refill: true` starts the replacement search inside the catalogue service and returns its job id. The phone page uses that id when present; the old two-step path remains for other callers.
- `phoneTimer` in `engine/native-http.ts` drives every preload timer, the library poll and the new retry alarms through the phone's clock (`AirwaveNative.delay`) when a bridge exists, splitting long delays to stay within the native limit. Document timers are the fallback.
- `QueuePreloader.unavailable(key)` marks a row whose sources failed twice. `recomputeTarget` extends the wanted set past the plan by one later row per unavailable one, so the ready count keeps climbing while alternate-source retries continue. Discovery and the ready-song counter skip unavailable rows.
- `engine/background-fill.ts` (`BackgroundFill`) owns the list while the page is hidden: it pins the committed Discover order as the preload background list, and when fewer than 100 distinct available songs exist and no transfer is in flight it asks for more candidates (`/api/recommend`, trigger `open`) up to four rounds with 3 s, 15 s, 30 s and 60 s gaps. It never runs for an empty queue, a full cache, a lower preload count chosen by the listener, or a cancelled search.
- The service page applies the listener's parallel, preload and cache limits from settings before handing the queue any tracks, so a service recreated without a UI respects them.
- `MusicWorkService` is sticky for queue work (`START_REDELIVER_INTENT`) and carries its original start time, so a redelivered intent keeps the original 45-minute budget; after a redelivery with no engine state it restores the saved queue and gives the catalogue 60 s to reconnect before draining.
- On return to the foreground the phone page adopts a background result that is a strict superset of the rows it last showed; a cleared queue or a newer search is never overwritten.
- Saved: the list bubbles sit under the Saved heading and above the Play and download controls.

## Verification

- Web: tsc clean; full vitest run 4,309 passed, 1 failed, 17 skipped of 4,327 in 491 files. The failure is `playlist-delta.integration.test.ts` "a library far larger than one reply" timing out at 5 s under full-suite load; it passes alone and is untouched by this change. The five files touched here pass together (99 tests). Vite build complete. Windows Node tests 144 of 144.
- Android: `testDebugUnitTest` 711 of 711, 0 skipped.
- Emulator (Android x86_64, release build of this tree, versionCode 165): refreshed the queue, swiped jPlay out of Recents at 03:03:17 and opened Settings, screen asleep. Logcat for the app pid shows 122 download starts and 100 distinct completions between 03:02:30 and 03:11:34; 19 sources failed on both attempts and were replaced by later rows. The foreground service stopped itself once the work drained. Astra's 45 s monitor saw `task=0` (not in Recents) throughout and no `Background execution limited` or crash lines.
- Unit tests cover a frozen-timer run to 100 with the UI dismissed at song 36, and a start with 36 ready files and 64 unavailable tracks that fills from later candidates to 100.

## Not verified

- A real process kill followed by Android redelivering the service intent (the restore path) was exercised only by unit tests.
- No physical handset or Android Auto head unit was attached.
- Battery, doze and OEM background restrictions on real devices can still stop the service; the 45-minute budget per continuous session is unchanged.
