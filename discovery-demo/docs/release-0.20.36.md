# jPlay 0.20.36 — an age-restricted song falls back fast instead of freezing

Android version code: 99. Local signed Android build on top of 0.20.35. No new commit, push, tag or public release is part of this delivery; the source snapshot includes the working-tree changes after our 0.20.35 delivery.

## The bug the owner hit
Playing "What A Fucking Joke" by Iron Veil (a YouTube source, `ytmusic:VHK7qgiUwcw`, 262 s) on the phone: the song downloaded but never played when the download finished, and an age-restricted source froze the player while it kept retrying the same refused URL (~5–6 s per attempt, repeating). The engine's MediaSession sat at `ERROR(7)`, position 0.

## Changed
- **A terminal YouTube age refusal is a provider-level circuit breaker, not a per-link retry.** `youtubeAgeRefusal(url, error)` (new, `engine/source-failure.ts`) recognises a strict real YouTube URL with an age/cannot-verify error. Once a song's source is refused this way, the recovery pass asks the other full-song providers with `avoid_youtube`, so YouTube mirrors are skipped entirely rather than tried one after another while the listener waits.
- **`resolveQueueSource(track, retry, exclude, avoidYouTube)`** and the Python `full-song` resolver's optional `avoid_youtube` option: skip the song's own/cached YouTube Music and video candidates and try the other existing full-song providers under unchanged strict recording/version/duration checks. A normal lookup (no flag) is byte-for-byte the old behaviour; a provider-specific miss is never written to the negative cache, so it cannot poison an ordinary later lookup.
- **A completed download revives a failed selection.** When a stream attempt fails and the download then lands, the engine re-arms its file wait (`songFailed`/`stopLanded`) and the page re-loads the now-present full file with the listener's play intent (`Player.tsx`), so the song starts without a second Play press.
- **The failure stays on screen.** A failed source used to hide its own note once the engine paused it, leaving a bare `0:00` with a Pause button and no explanation. The warning note now renders even while paused ("No other full recording could be found. Press Play to retry.", or the YouTube-age message), with `role="status"` for assistive tech. Ordinary, non-error statuses remain hidden as before.

## Verified
- Web: full `src` suite green (0 failures; the two new focused files `age-fallback.test.ts` and the native-engine regressions included), plus a regression asserting the failure note survives the engine pausing on it. TypeScript `tsc --noEmit` clean.
- Android: `testDebugUnitTest assembleDebug assembleRelease` succeeded; 78 JVM classes / 507 tests / 0 failures.
- Served surface: the real `Player.tsx` rendered with product styles at 1440×900, 393×851 and 360×800 through a controlled native bridge (labelled fixture, not native audio); no horizontal overflow, controls in viewport, 44 px seek targets. See `ui-qa/REPORT.md`.

## Limits
The controlled bridge proves layout and component logic, not native decoding or audible playback. End-to-end single-tap behaviour on the phone is verified separately (below); no sign-in, cookie, alternate-client, DRM, preview or different-recording substitution was added.
