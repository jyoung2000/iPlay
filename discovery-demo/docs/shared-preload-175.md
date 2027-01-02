# Linked queue and prepared playback

Implementation and fixture checks on 2027-01-01, based on jPlay 0.20.175 plus the pending linked playback changes in this worktree.

## What the devices share

The server computes one playback order in `docker-container/queue-cursor.cjs`. Sync, background loading and transfer offers use the same cursor. A sync reply can carry `preloadWindow` independently of whether the source list changed.

| Field | Meaning |
| --- | --- |
| `queueRev`, `orderVersion` | The committed queue and order that the projection describes |
| `current` | Resumable recording key, or null |
| `keys` | Upcoming recording keys in playback order, excluding the current one |
| `target` | Number of slots including the current recording, if present |
| `ready` | Number of those slots with a confirmed server copy |

Linked Discover reserves the current recording and the next **50 distinct unheard recordings** when available. Larger configured targets apply up to the server limit and eligible queue length. Explicit picks and playlists retain their ordering rules. A missing file keeps its slot. Queue-level Play, Next and background work use the committed window when it matches the local selection. A new selection or pending edit takes precedence while it syncs. A short window can still request fresh Discover candidates.

An older server can omit the projection. Clients then use their local queue and preload settings. Local volume, guest state and files stay device-specific.

## What counts as prepared

A client reports how many of the target slots it can start locally. A server match can be streamed when reachable. It cannot by itself make the Play button blue. Storage pressure, metering, disabled preloading and incomplete transfers can leave devices at different counts until they catch up.

- Android and Android Auto retain validated Opus starts and guard against obsolete opens and decoder callbacks. The native in-memory window is bounded at 51 starts. Disk work can cover a larger configured target. Pausing still permits preparation where enabled.
- Windows checks the file and serves ranges through the opened handle. A changed file invalidates the previous readiness result. A saved index entry alone cannot establish a usable start.
- The web player fetches at most two complete files at once and probes each through the browser's media decoder. It keeps session-local object URLs within the smaller of the cache preference and 192 MiB, with a 24 MiB per-file ceiling. It retains up to 16 recent selections for Back when space permits. Larger files remain streamable. A session change, eviction or failed probe removes the corresponding local readiness.
- A playback failure retries the selected recording where possible. Ordered linked Discover keeps the missing row selected until the listener moves on or the recording becomes available.

## Verification

| Check | Observed result |
| --- | --- |
| Web typecheck, production build and full Vitest run | Passed, 5,187 tests passed and 17 skipped |
| Selected Docker server and Windows Node suites | 117 server tests and 96 Windows tests passed |
| Android isolated debug build and APK signature checks | App and instrumentation APKs built and both verified with APK Signature Scheme v2 |
| Android JVM and API 34 emulator | 870 JVM tests and 19 instrumented playback tests passed |
| Three independent client stores and a server database | Same queue and 55-slot target, including 14 server hits at first and zero in the new window after moving the playhead |
| Two-client loopback sync | Same window across a restart, including an unchanged-source reply and a subsequent reset |

Run `node discovery-demo/tools/prepared-check.mjs` at the repository root with the project Playwright, Chromium and Electron dependencies installed. The probe uses generated tones, production player components and isolated local files. It stalls remote requests after all 55 rows become blue. It checks 57 selections in order, including 52 rapid Next presses, Back and the last three rows. It measures the expected tone after the limiter, before a muted output. It does not require an account or contact a music provider.

| Delivered-worktree probe | First press | Final Next press | Back | New downloads |
| --- | ---: | ---: | ---: | ---: |
| Chromium with web player | 27 ms | 36 ms | 36 ms | 0 |
| Windows Electron | 46 ms | 46 ms | 24 ms | 0 |

Android used the isolated QA package and a generated Opus fixture. The 16-press warm burst reached decoded frames in 84 ms with a stalled earlier decoder. The separate 60-press cold burst took 208 ms using a responsive fixture outside the warm window. The background test advanced through 50 keyed Docker matches.

These measurements cover decoded audio in fixtures. They do not measure speaker latency or establish uninterrupted playback of live provider recordings. Physical phone, car head unit, deployed Docker service and production-account playback remain unverified.
