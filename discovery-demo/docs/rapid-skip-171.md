# Rapid skip verification for 0.20.171

The test library contained 29 distinct Opus files from an authorized local library. A disposable Docker instance served them through authenticated range requests. Clients started with no downloaded tracks. An isolated loopback relay disabled HTTP caching. The source library was already available on the server. This did not measure finding or downloading songs from a third-party provider.

All runs started at index 0 and ended at index 16, six steps past the initial ten-song window.

| Client | Inputs | Final selection to playback | Continuity observation |
| --- | --- | --- | --- |
| Windows Electron | 16 Next clicks, 35 ms apart | 280 ms | 0 empty samples of 295 |
| Docker web in Chromium | 16 Next clicks, 35 ms apart | 276 ms | 0 empty samples of 291 |
| Galaxy S23 Ultra engine | 16 Next calls, 35 ms apart | 534 ms | Longest write interval 75 ms |
| Galaxy S23 Ultra Media3 controller | 16 Next calls, 35 ms apart | 509 ms | Longest write interval 50 ms |
| Android Auto Desktop Head Unit, API 34 emulator | 16 media_next commands, 55 ms apart | 726, 899, 546 ms | No new AudioTrack underruns. Longest write intervals 31, 41, 34 ms |

## Method and limits

Windows and web used the production Player component in isolated Electron and Chromium test windows with a test queue supplying source locations and ten upcoming rows. Each range request in the table was delayed by an additional 120 ms. Samples taken every 5 ms checked for a non-paused deck with current media data. The final deck had to advance on song 16. These measurements do not establish speaker-level continuity or verify a packaged Windows installer.

Android used ColdLibrarySkipTest, an opt-in instrumented test. Serve byte-range requests for /phone/0.opus through /phone/28.opus and /car/0.opus through /car/28.opus. Forward device port 14772 to this server with adb reverse. Use an isolated test installation and pass the instrumentation argument coldLibrary=1. The standard runs decode real audio into a clocked output and check nonzero samples. For the carController test with dhu=1, use the Android Auto Desktop Head Unit connected to the emulator. After DHU_READY send 16 keycode media_next commands. This path uses AudioTrack and requires zero additional underruns. Timing starts when the final selection reaches the player on the head-unit run. The other Android runs start timing after issuing the last request. All verify the selected and sounding keys plus preload keys 16 through 26. No physical vehicle was tested.

The previous track can continue while a new decoder starts. A cold selection still requires time to fetch and decode audio. The tests cannot guarantee uninterrupted sound if that track ends, a source fails, or network access is lost.
