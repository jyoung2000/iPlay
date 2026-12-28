# Input latency: measurements and regression tests (INPUT-FIRST-001)

The product target applies to all jPlay interactions, not only the player. Press feedback belongs on the next available frame (target ≤50 ms). A local result or a truthful pending state should be visible within 100 ms. Each press counts, including rapid successive actions; busy work should yield instead of waiting for a whole library, provider or disk write. Long tasks over 50 ms on the input path need investigation. A spinner, a click event and a successful native action are not interchangeable.

## Tests that run without a device

The normal Vitest and Android suites check work per action, not the test machine’s frame rate. `press-feel` and `button-contract` exercise feedback, cancellation and disabled states. `control-latency` covers readiness, lookahead, artist work and yielding without changing samples. `media-native`, `MediaFramesTest`, `TimelineRowsTest`, `PlayQueueTest` and `NativeStateCodecTest` cover compact publication, rejection and recovery, history, metadata invalidation and persistence. `ready-first` and `first-paint-ready` exercise batched storage and publication. Timing improvements must preserve whole songs, account boundaries, source validation, history, upcoming order, unheard rounds, explicit clears and playlists.

From `discovery-demo` with workspace dependencies, JDK 17 and the SDK installed:

```sh
(cd web && node ../../node_modules/typescript/bin/tsc --noEmit -p . && node ../../node_modules/vitest/vitest.mjs run --root . --dir src --maxWorkers=3)
(cd android && ./gradlew.bat :app:testDebugUnitTest)
```

Use `./gradlew` on POSIX. For other interactive surfaces, the equivalent checks are a real input, the first visible response and an independently verified end result during background work, with cold start, low-memory and slower-device samples reported separately. A passing cached run is not a measurement of live provider startup or audio output.

## Android transport trace

`node tools/transport-budget.mjs run1.json run2.json` checks each trace independently and exits nonzero for a broken action or overrun. This is an offline test; it neither installs an app nor operates a phone. Recorded samples are for checking the analyzer, not proof about a new build.

The reference workload is a foreground, isolated, no-network QA sandbox containing 1,020 synthetic local silent tracks, named `Instrument 0` … `Instrument 1019`, IDs `test0` … `test1019`. Start paused on `test0` with no history, Shuffle and Repeat off. The reference uses real touch dispatch in a visible WebView, 55 ms between down and up and at least 320 ms settling after each change. Record two fresh trials with the same device, fixture and profiler settings. Do not use a listener’s library. Discard a run on a blocked hit target, lock, another foreground app or unrelated audio.

The 17 inputs are `22224444313131200` (0 Shuffle, 1 Previous, 2 Play/Pause, 3 Next, 4 Repeat). Expected: four play toggles, off → once → twice → one → off, three visits to 1 and back to 0, pause, Shuffle on then off. A separate playhead sample should show the expected ID, duration and advancing time. Warm-history, constrained-device and ongoing-analysis runs are additional tests, not interchangeable comparisons.

| Metric | Reference ceiling |
| --- | ---: |
| Median Play/Pause or Repeat UI change | 100 ms |
| Median change of title on Next/Previous | 200 ms |
| Median Play/Pause / skip engine acknowledgment | 150 / 300 ms |
| Median command start / synchronous media work per skip | 50 / 50 ms |
| Shuffle on / off | 400 / 300 ms |
| Any UI change or expected engine acknowledgment | 500 ms |
| Reads returning >5,000 characters per action | 100 |
| Warm Repeat message after establishing the bridge | 1,024 UTF-16 units |

The trace is a JSON array, one object per interaction: `i`, `from`, `changed`, pointer timestamps `down` and `t` (release), and milliseconds after release to `dispatch`, `click`, `paint` (first animation frame observing the changed label/title/mode), `frame` (following frame) and `ack` (matching engine callback; null for modes). `toEngine` is the acknowledged ID and `engine` is the settled `[id, playing, error, waiting]`. `cmds` contains `[op, elapsedMs, startMs]` tuples; `media` contains `[jsonLength, elapsedMs, startMs, method, accepted]` tuples (legacy captures may omit the last two fields). `big` counts large reads during the sample. The first frame is a DOM timing proxy, not proof of physical screen scanout. The checks exclude URLs, library content and credentials.
