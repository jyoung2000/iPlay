# 2026-12-13 Faster song switching in the Now Playing queue (QUEUE-SKIP-WARM-001)

Owner request: "get rid of the lag when switching / skipping songs".

## Measured cause (0.20.95 debug APK, Android 14 x86_64 emulator, logcat + CDP)

| Path | Time to sound |
|---|---|
| Next to a prepared track | 0.49-1.49 s |
| Tap a queue row already held on the phone | 0.59-0.88 s |
| Tap a queue row with no held file | 6.55 s |

The 6.55 s row (`Fashion Killa`) spent about 1.6 s on the page source lookup, 3.42 s in yt-dlp, 0.70 s opening the stream and the rest buffering. Search rows and the first Up next song were already warmed ahead of a tap by `PlayWarmer`; Now Playing queue rows never were, so both the lookup and the whole yt-dlp run happened after the press.

## Change

- `web/src/Results.tsx`: an IntersectionObserver warms up to three non-ready visible rows after they stay in view 400 ms (hover or focus warms a row at once). Held and imported rows are skipped. A fast scroll warms nothing.
- `web/src/Player.tsx` and `web/src/engine/warm-play.ts` (`warmUpcoming`): the next three unheld Up next songs are warmed while the current one plays, not only the first.
- All work goes through the shared warmer (two lookups at a time, 24 songs per ten minutes). Full-song playback, play-through, stream-while-downloading, shuffle and history are untouched.

## Verification

- Tests written red then green: `web/src/queue-skip-warm.test.tsx` (3), `web/src/engine/warm-play.test.ts` (+1). `tsc` clean, vitest 4249 passed / 17 skipped, Windows node tests pass, Android unit tests and debug APK build.
- Emulator, final bundle: uncached row `3005` logged `AirwaveStream: warming ahead of a tap` and `resolve ok` before the press, then 1.727 s to sound; `XO Tour Llif3` 3.70 s (its 4.5 s resolve had not finished before the tap); Next to a prepared track 0.610 s.

## Limits

Different songs were measured before and after, so this is not a controlled A/B on one recording. The first play of a song with no held file still pays network streaming and buffering. Not run on a phone, in Android Auto or in the packaged Windows app.
