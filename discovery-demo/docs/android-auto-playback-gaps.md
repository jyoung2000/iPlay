# Android Auto playback gaps

These checks use an Android 14 emulator, the isolated debug app and generated noise. They measure decoder and audio-output behavior. A physical car, a live provider and the listener's actual network are outside the test.

## Slow Opus starts

The mobile preload retains one 16 KiB block. Android's Ogg extractor used to build a seek index by scanning the recording before decoding the first sample. It now probes the same bounded head and tail as a fully prepared start. An explicit seek can still build the complete index.

Generate a 170-second test file with FFmpeg and put it at `files/warm.opus` inside the isolated app.

```sh
ffmpeg -f lavfi -i "anoisesrc=color=pink:sample_rate=48000:duration=170:seed=235" -c:a libopus -b:a 128k -vbr off warm.opus
```

Run `PreparedSkipTest.carOpusStartsWithoutFetchingTheWholeRecording` with `-e warmOpus 1 -e rangeDelayMs 200`. This simulates 200 ms per 16 KiB read and 45 ms per connection. From the one-block prefix, time to first nonzero PCM went from 36,155 ms to 3,589 ms. Bytes read through the first sample fell from 2,911,860 to 284,474 for a 2,742,074-byte file. Run the rest of `PreparedSkipTest` with `-e warmOpus 1` for fully buffered starts, blocked reads, seek and skip checks.

## Car playback

- `carKeepsPreparingConfirmedCopiesAfterLocalFilesDisappear` alternates stale local download flags with server-only rows. The local file is absent and the exact paired recording has a different URL. Six Next presses and six natural transitions must reach all thirteen songs in order, with one decoder open per song. The test adds a 220 ms cost to each open to expose a missed preload.
- `emptyCarResumeDoesNotTakePlaybackBeforeTheFirstSelection` checks that Play on an empty background player stays idle. Media3 can send this command even when the car's resume request failed. Grabbing audio focus in that state paused the active test session.
- For `ColdLibrarySkipTest.carController`, use the [range server and ADB forwarding setup](rapid-skip-171.md) on port 14772. Pass `-e coldLibrary 1 -e dhu 1` with the Android Auto Desktop Head Unit connected. After `DHU_READY`, send `keycode media_next` sixteen times 55 ms apart. The expected sounding index is 16, with 17 through 26 next.
- For hands-off playback, serve distinct seven-second stereo Opus fixtures at 448 kb/s on the same routes and add `-e carNatural 1`. Leave the head unit connected without sending any commands. Check all twelve decoder-end transitions, AudioTrack underruns and the longest output write interval.

On the Desktop Head Unit, twelve automatic transitions finished in order with no new underruns and a longest output write interval of 31 ms. Two separate runs of sixteen rapid Next commands reached the expected selection in 185 ms and 209 ms from the final selection reaching the engine, with no new underruns. These intervals measure writes and player state on the emulator. They do not measure silence at the speakers.
