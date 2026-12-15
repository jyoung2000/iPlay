# jPlay 0.20.100 playback checks

## Reopening Android during music

On a disposable Android 14 x86_64 emulator, I reproduced the 0.20.99 restart screen by repeatedly removing the app's WebView renderer while the media service played. The service was still advancing at 81 seconds. The app had counted all renderer losses toward a permanent limit. This reproduces the symptom in the report. The specific reason the original handset lost its renderer is unknown.

To repeat, play a cached song, press Home, terminate only the jPlay WebView sandbox on a dedicated test device, and reopen the app. Repeat four times. Check the session position, app process, queue and controls. System reclaims now wait until the screen is needed. Rapid repeated crashes have a separate limit and a manual recovery button. The player service owns the session throughout.

## Playback and downloads

- Android 14 upgraded from signed version code 162 to 163. A freshly populated queue previously showed a selected song without an open decoder. Pressing Play stayed at zero. The regression test failed before the fix and passed afterwards. In the signed build one cached first play reported 446 ms from tap to sound while other songs were loading.
- NativeEngineTest and NativePlaybackTest passed all 16 device tests. These include actual decoded PCM, play after a download lands, a seek during open, rapid skips and end-of-song transitions. One test caught 6 ms still held by the limiter at end of playback. The engine now drains it before pausing an unprepared handoff or stopping.
- Android unit tests passed 711 of 711 in a fresh test task. Windows passed 144 Node tests. TypeScript type checking passed. The complete web run passed 4,292 tests with 17 skipped.
- The Windows manual-save test supplies a stream before the downloader exits. Android block tests cover a 16 KiB startup read, seeking, a dropped connection and switching to a compatible completed file. Signed-in transfers keep their separate handling.
- On an uncached row the emulator logged a progressive stream at 15:10:05.279, tap-to-sound at 15:10:05.768 (8.734 seconds after the tap) and the foreground cache completion at 15:10:08.788. This was before the last extractor change. An archive replacement during two other first-run jobs triggered zip import errors. The updated code keeps the update download concurrent and reserves the file replacement for a gap between readers. Both initial jobs then finished on attempt one on a fresh install. Different emulator loads prevent a direct timing comparison.

## Queue and updates

- With 100 starter songs in isolated Windows profiles, the 0.20.99 app initially rendered 100 full cards and 5,704 descendants. The packaged 0.20.100 app initially rendered 6 full cards and 717 descendants. After scrolling to the middle, bottom and top, full cards numbered 17, 11 and 8. Row IDs, order and keyboard navigation held. These counts describe rendering work. Provider and machine load affect elapsed time.
- The Windows app queried GitHub and correctly found no newer setup. On the emulator a temporary lower-version build of the new updater downloaded the published 0.20.99 universal APK, verified it, requested install permission and opened Android's confirmation. After confirmation the installed version was 162. Only the regular version 163 builds ship.
- Both signed APKs and the packaged Windows app match all 68 files from the web build. The signed setup and portable executables have the same application payload. All 100 embedded files matched the tested Windows directory by size and CRC.

No physical handset was attached. Before the updater and final audio changes, four forced renderer losses recovered in one session. Playback positions advanced from 55 to 67, 76, 88 and 97 seconds. On the final APK I verified one recovery with playback advancing from 5.8 to 11.9 seconds in the same process. The Windows emulator itself then exited. Further emulator starts exited with Windows code 0xc0000005, so the four-cycle test on the final package remains incomplete. The device test suites ran before the last extractor synchronization change. These observations do not guarantee a particular playback delay on other devices or networks.
