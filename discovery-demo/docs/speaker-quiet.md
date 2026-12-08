# The phone's own speaker plays 95% quieter (SPEAKER-QUIET-001)

Owner, 2026-12-08: *"Ensure the app on Android plays volume at 95% less volume when no Bluetooth or headphones are
plugged in and not on android auto"*.

## The rule

| Where the sound goes | Level |
| --- | --- |
| The phone's own speaker, nothing attached, no car | **95% less** — `SpeakerQuiet.GAIN`, i.e. 5% of the level asked for |
| Wired headphones or a headset | the level asked for |
| Bluetooth (a car's stereo, a speaker, headphones, a hands-free link) | the level asked for |
| Android Auto | the level asked for, even if the phone's speaker happens to be the way out |

The level the listener chose is never changed, only what reaches the mixer: the page's slider and the car's Volume
button keep reading 100%..200%. A silent level (0) stays silent; a broken number reads as 100%; 200% becomes 10%.

"95% less" is taken literally as a 95% *reduction*. If the owner meant 95% of normal, `SpeakerQuiet.REDUCTION` is the
one number to change (0.95 → 0.05).

## How it is decided

- **`SpeakerQuiet.kt`** — the arithmetic, pure and JVM-testable: `requested()`, `applies()`, `effective()`.
- **`AudioRoute.kt`** — `speakerOnly(AudioManager)` is true only when no non-built-in output is attached: wired
  headset/headphones, Bluetooth A2DP and SCO, BLE headset/speaker, USB device/accessory/headset, HDMI / ARC / eARC,
  AUX and line out, dock, hearing aid. An output is listed only while it is really attached, so a paired-but-away
  Bluetooth car keeps the reduction. `Watcher` registers an `AudioDeviceCallback` on the main handler and reports now
  and on every device added or removed.
- **`EngineHub`** — holds `speakerOnly` and `carListening`, and applies `effectiveVolume()` wherever the player's
  level is set: the car's Volume button, the page's settings, and once when a player attaches (so a cold start with
  nothing saved is reduced too). `volume()` still answers the level asked for, which is what the car's label reads.
- **`PlaybackService`** — starts the watcher in `onCreate` (so the level follows the way out even with the phone page
  never opened), stops it in `onDestroy`, and marks the car present when Android Auto's own controller connects
  (`com.google.android.projection.gearhead`) and gone in `onDisconnected`.

## One place covers everything on Android

The app has a single audible path on Android: `EnginePlayer` → `AudioEngine.setVolume` → `MixBus.setMasterGain`
(`dsp/MixBus.kt`), which ramps, so plugging a headset in mid-song is not a click. The WebView's own `<audio>` decks
are browser-only (`native = engineAvailable()`), and a *native* radio session sends its level down the same
`engine {op:"settings", volume}` path (`RadioPlayer.tsx`), so songs, previews and radio are all covered by the one
gain. Nothing changes on the desktop or browser builds.

## Tests

`app/src/test/java/com/nowplaying/discovery/SpeakerQuietTest.kt` — the 95% reduction, headphones and Bluetooth
untouched, the car untouched (including when the speaker is the way out), silence stays silent, the 0..2 clamp, a
broken number reading as 100%, and the constant itself.

What the tests cannot show: how loud it actually sounds. That needs the owner's phone and a headset to hand.

## Deliberate limits

- Android Auto is judged by its own controller connecting, not by `UiModeManager` car mode, which any car-dock app can
  set.
- A car connected for hands-free calls only (`TYPE_BLUETOOTH_SCO`, no A2DP) counts as Bluetooth, so it is *not*
  reduced — the owner's words were "no Bluetooth … plugged in".
- The reduction is not a setting yet: it is on whenever the phone's own speaker is the way out.
