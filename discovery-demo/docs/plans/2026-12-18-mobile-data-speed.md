# 2026-12-18 — jPlay faster on LTE/data (MOBILE-SPEED-001)

Owner: "make the app faster on lte / data". jPlay 0.20.108 local candidate (Android vc171). Full songs only; no preview substitution, no cut-off, and the queue/preload/allowance rules remain.

## Before changing code: shaped LTE baseline (emulator-5594)

Android emulator network console: 6 Mbps up / 15 Mbps down, 60–120 ms latency; Wi-Fi disabled, cellular enabled. `GET /api/status` returned `allowance.unmetered=false` with almost the entire 100 MB reserve; lack of allowance was not the bottleneck. `gates-102/lte-proof.sh` asked the local API to discover; job `f79e693711d0`:

- 50 rows available at 186 seconds. `result.timings`: gather 73.4 s, metadata 88.2 s, total 180.3 s, 184 candidates. Several failed providers waited 30–39 s (`SocketTimeoutException`/`IOException`), and successful Spotify/Apple lookups sometimes took 22–28 s. 3/50 chosen rows named Spotify search; 7 Apple; most Deezer.
- A background YouTube attempt spent 213.7 s before failing with YouTube's "Sign in to confirm you're not a bot". A later run with just yt-dlp socket timeout/retries 15s/2 still spent 164.7 s on one attempt — internal extractor requests, not one stalled socket, dominated.
- The initial `lte-proof.sh` used `POST /api/recommend` without the UI following the job. Its **first-download timing is invalid** as a user-visible metric. The job timings above are real; the UI first-wave result must be measured through the button.

## Changes

- `Http.get`: on a connection Android reports metered, metadata requests default to an 18 s timeout + one retry. An explicit caller timeout/retry wins. Audio/full-song responses and Wi-Fi/unknown networks use their prior policy. `Http.metered()` and response metadata keep the connection flag current. `LocalApi` checks the network even for an interactive Find; before it checked only hidden/listening runs. The metadata rule is a tradeoff: a provider needing >18 s may be omitted; other sources still run and a late/failed response never becomes a fake song.
- Find's provisional wave asks cheap catalogues before larger YouTube Music answers on metered data, not just in background top-ups. All sources still run; `Pipeline.gather` merges in original task order, so the final ranking does not change due to network race. The deterministic `metered-first-wave.test.ts` holds both video tasks and proves four cheap answers can trigger the provisional wave first.
- Android `Downloads.request`: on metered data, yt-dlp receives `--socket-timeout 15 --retries 2`. An **anonymous** YouTube attempt with no *new downloaded audio percentage* for 75 seconds is stopped by a watchdog and the next client (or next queue song) is tried. The clock starts after the extractor lock is acquired, resets with real progress, and is disabled at 100%/during conversion; signed-in runs, non-YouTube sources and unmetered networks retain the old policy. This is never a whole-song length or download-duration cap. `YtdlpClientsTest` tests the policy edges; the emulator log shows `metered attempt stalled` followed by the fallback within ~75 ms.

## After (same shaped network; different queue/cache state)

- API job `fbec90e59037`: gather 58.2 s, metadata 69.5 s (together ~34 s less provider-stage time), total 180.9 s (unchanged), 184 candidates, 50 selected. **Do not describe this as a measured full-batch speedup.** Additional passes/network/cache variance dominate.
- UI Clear while metered: first provisional rows at 31 s, 51 rows by 73 s. This is a different seed/cache state than the baseline, not a controlled A/B; useful as a functional smoke, not a multiplier claim.
- Two real anonymous YouTube downloads with no progress were aborted at 75.09/75.06 s instead of waiting 165–213 s, then fell through to the next client/song. This reduces wasted LTE waiting, but it does not bypass YouTube's bot checks.
- Successful whole-song transfer on shaped **metered Wi-Fi** (so the same policy runs, without the emulator's problematic cellular route): Archive.org's `Cold Funk by Kevin MacLeod` completed in 51.2 s, 11,533,190 cached bytes, `attempt 1/1 complete`; another YouTube song completed in 30.4 s with 2,536,541 bytes. Full sources, no preview.
- On the emulator cellular route, even Archive.org failed after 273 s and YouTube was bot-throttled. The source/network restriction is not resolved by client deadlines; no honest claim of faster playback under that failure mode.

## Gates and remaining

- Web tsc clean; full vitest 4,345 passed + one load-sensitive playlist-delta timeout passed alone (4/4); `net.test.ts`/`metered-first-wave.test.ts`/queue integration passed.
- Android JVM 111 suites / 718 tests / 0 failures, including `YtdlpClientsTest` 5/5. Windows node 144/144.
- Universal and ARM64 APKs, and Windows setup and portable builds, produced from the final tree in `Documents/Airwave/jPlay 0.20.108 local/` with `sha256.txt`. The 69 web-dist files match both APKs and Windows; both APKs use the 0.20.107 signing certificate, Windows setup/portable Authenticode status Valid. Installed universal APK on emulator-5594 (vc171); packaged Windows portable launched with title jPlay and 19 buttons.
- After the final APK install on shaped metered Wi-Fi, multiple background full-song downloads completed in ~11–37 s. An explicit known YouTube bot-check URL failed both clients in ~17 s; not a successful-playback claim for that URL.
- The emulator's Wi-Fi metered override was removed (`AndroidWifi;none`), mobile data re-enabled, network speed/delay restored to full/none, and `/api/status` returned `unmetered=true` afterward.
- **Not published.** Keep local until owner approves a new prerelease. Network/provider throttling remains; do not claim the full queue or every song is faster under all LTE conditions.
