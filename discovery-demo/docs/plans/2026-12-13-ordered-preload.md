# jPlay 0.20.93 verification

## What changed

Automatic preload follows the visible Now Playing rows, including starting songs that have no matching row. The shuffled playback sequence and the selected song do not change cache rank. Android's service keeps the original catalogue order. The same ordering applies to the configured first N tracks or the whole queue.

Source matching runs in parallel. The scheduler rechecks visible order before each background download starts. The transfers can overlap and finish in any order. A slow match holds later admissions for up to four seconds, then ready rows can start. A lookup still stuck at 20 seconds enters the retry path so it cannot monopolize the only slot. Failed songs retain the existing backoff, fairness and storage limits. An explicit Play press has priority.

The mixer reads finished files and waits for the queue to start missing downloads. The player, warm-up and preloader can share a successful source lookup. A download has 400 ms to supply a verified stream URL before the independent lookup starts, down from eight seconds. A late valid answer can still win. This timeout does not predict the time to first audio.

Android can open a progressive Google media stream in 64 KiB blocks, using one connection for sequential reading. A completed cache file can supply later blocks when its size and first block agree. Other encodings require opening the finished file with its own decoder. If a stream read fails, the Android player keeps the current track and position while checking for that file.

## Checks

| Check | Result |
| --- | --- |
| Shared web TypeScript and production bundle | Passed |
| Vitest, full web suite | 4,234 passed, 17 skipped |
| Windows Node suite | 143 passed |
| Android debug JVM suite | 701 passed |
| Packaged Windows app | Local import, audio signal, HTTP 206 range, missing file, seek, next and previous, history order both ways, renderer recovery |
| Distribution | Both APK signatures match 0.20.92. The Windows signatures validate locally with the same self-signed certificate. Both EXEs contain the same archive. Its 100 files match the tested Windows payload by CRC. All 68 shared web files match both APKs and the packaged Windows app. |

The queue tests include three out-of-order resolver responses, a user edit during cache configuration, removal mid-lookup, stalled lookups with one and multiple slots, and a 590-song list. The Android block tests check sequential reads, random seeks, interruptions, wrong offsets, complete cache handoff and mismatched file rejection.

## Playback observations

Windows measurements used the unpacked packaged app in a separate profile with muted output. Six local test songs were imported. The sequence 1, 2, 3, 2, 3 was preserved in listening history. The player's start events took 49, 22, 42, 24 and 23 ms. A separate live search for Kevin MacLeod's Wallpaper measured 1,070, 193 and 385 ms to the audio element's playing event. Those three runs used the held file. The empty radio session returned the same HTTP 400 as in 0.20.92. The music checks passed.

The Android 14 x86_64 emulator ran the signed universal APK. The 0.20.93 install over 0.20.92 succeeded. For each timing run the dedicated test profile was cleared, the app was started, and the same search was entered after seven seconds. The first Wallpaper result was tapped after allowing 15 seconds for search and warm-up, then dismissing the keyboard and waiting one second. These are app-reported tap-to-playback times, measured without a physical speaker.

| Version | Playback path | Time from tap |
| --- | --- | --- |
| 0.20.92 | Completed download | 5,317 ms |
| 0.20.93 | Stream while downloading | 1,058 ms |
| 0.20.93, separate offline recovery test | Stream while downloading | 1,182 ms |

In the offline test, the emulator was put into airplane mode after the download completed. A seek forced a new read. The player resumed the finished file at 160,172 ms. The local open took 42 ms and the media session advanced from 160,309 to 163,311 ms in airplane mode.

The timings are individual observations. Warm-up time, availability, provider, device and network all matter. A cold request can still take seconds. The ARM64 APK was verified statically. No physical phone, Android Auto connection or Windows installation wizard was tested for this update.
