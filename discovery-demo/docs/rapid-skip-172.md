# Cold playback and link selection in jPlay 0.20.172

The source library contained 29 distinct real Opus files, verified by file hash. The test server ran the release Docker image with disposable data. A loopback relay passed authenticated range requests to the library and disabled HTTP caching. Each client started without downloaded songs. The server already had the audio. These measurements exclude third-party search, provider startup and downloading a missing source to the server.

Each run advanced 16 times from index 0, six songs beyond the first ten. The last selection started on index 16 in every completed run.

| Client | Final selection to playback | Continuity check |
| --- | --- | --- |
| Windows Electron | 324 ms | 0 empty samples out of 293 |
| Docker web in Chromium | 365 ms | 0 empty samples out of 286 |
| Galaxy S23 Ultra, phone player | 498 and 529 ms | Longest output gaps 60 and 72 ms |
| Galaxy S23 Ultra, Media3 controller | 1,717 and 565 ms | Longest output gaps 59 and 56 ms |
| Android Auto, Desktop Head Unit and API 34 emulator | 495, 432 and 360 ms | Zero new AudioTrack underruns, longest gaps 31, 28 and 36 ms |

Windows and web used the production Player component with a controlled queue and ten upcoming rows. A test harness issued Next every 35 ms, added 120 ms to subsequent media requests and sampled the active decks every 5 ms. It verified the final playhead advanced. These are component measurements. They do not measure a Windows installer or the physical speaker output.

Android used ColdLibrarySkipTest with an isolated QA application ID (-PjplayIsolatedQa=true), coldLibrary=1 and adb reverse on port 14772. The phone and Media3 controller runs decoded nonzero samples to a clocked sink. The first Media3 run overlapped packaging. Both runs are reported. The head unit used dhu=1, real AudioTrack output and 16 media_next commands 55 ms apart after DHU_READY. Its timing starts when the last selection reaches the engine. A first instrumentation attempt collided with the application's default Media3 session ID. The test now uses its own ID. All Android runs assert the sounding ID and preload order 16 through 26. A physical vehicle was outside this test.

The network comparison uses reported link estimates in Mbps. It does not run an internet speed test. Android uses the validated unmetered network's downstream estimate. Windows reads the active unrestricted internet adapter. Docker reports the monitored host link, never a container's virtual interface. A client more than 20% faster, or one with a known unmetered rate when the monitored server is waiting, can use one backup lane after 1.5 seconds. Ties and unknown speeds keep Docker's normal grace period. A stale plan expires after 75 seconds. Foreground requests and explicit saves bypass the wait. Google OAuth calls stay serialized per grant in Docker.
