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

## The switch (SPEAKER-QUIET-002)

Owner, 2026-12-08: *"Add a toggle button for the 95% volume reduction when playing from speakers"*.

- **Where:** Settings → Volume card, right under the app volume slider: a checkbox, **Quieter on the phone's own
  speaker**, with a help line that says what it does. Same `chk discovery-settings__toggle` control as every other
  Settings switch; Settings search finds it by its name and its help words with no index change.
- **Only in the Android app.** The reduction happens in the native engine, so on Windows or in a browser a switch
  would do nothing; it is drawn only where `engineAvailable()` is true.
- **On by default**, the owner's rule. Off plays the phone's own speaker at the volume above, like headphones.
  Headphones, Bluetooth and Android Auto are not affected either way.
- **Remembered twice:** on the page (`localStorage['airwave.speakerQuiet']`, `speaker-quiet-store.ts`), and by the
  engine with the rest of the sound (`NativeStateCodec.SETTINGS_KEYS`, a real boolean only), so a car that starts the
  app with no phone page open obeys it too. Anything but a real `false` reads as on.
- **Wire:** `Player.tsx` sends `{op:"settings", speakerQuiet}` on start and on every change;
  `EngineHub.mergeSettings` keeps it and `applySettings` re-applies the master gain at once, mid-song, with no
  restart. Settings → Reset turns it back on.

## How it is decided

- **`SpeakerQuiet.kt`** — the arithmetic, pure and JVM-testable: `requested()`, `applies()`, `effective()`.
- **`CarProjection.kt`** — the Android Auto signal, from the Car App Library's own connection state
  (`CarConnection.type`): the car counts only for `CONNECTION_TYPE_PROJECTION`. A gearhead MediaSession controller
  browsing on the phone is *not* projection, and there may be several of them, so the session-level flag the service
  used before was both wrong and racy. `Watcher` reports now and on every change on the main handler, and `stop`
  removes the observer and marks the watcher inactive. The library's connection object is built on the main thread,
  on the first `start()`: its own constructor sets up a content listener with a `Handler`, so building it off the
  main thread throws ("Can't create handler inside thread … that has not called Looper.prepare()", seen in an
  instrumented test on a device).
- **`AudioRoute.kt`** — `speakerOnly(AudioManager)` is true only when no non-built-in output is attached: wired
  headset/headphones, Bluetooth A2DP and SCO, BLE headset/speaker and BLE broadcast (type 30), USB
  device/accessory/headset, HDMI / ARC / eARC, AUX and line out, dock, hearing aid. An output is listed only while it
  is really attached, so a paired-but-away Bluetooth car keeps the reduction. `Watcher` registers an
  `AudioDeviceCallback` on the main handler and reports now and on every device added or removed; a read that throws
  counts as speaker-only (`FAILURE_SPEAKER_ONLY`), and a device change posted after `stop()` is dropped rather than
  applied to a released service.
- **`EngineHub`** — holds `speakerOnly`, `carListening` and the switch (`speakerQuietOn()`, SPEAKER-QUIET-002), and applies `effectiveVolume()` wherever the player's
  level is set: the car's Volume button, the page's settings, and once when a player attaches (so a cold start with
  nothing saved is reduced too). `volume()` still answers the level asked for, which is what the car's label reads.
- **`PlaybackService`** — starts the route watcher and the car-projection watcher in `onCreate` (so the level follows
  the way out even with the phone page never opened), and stops both in `onDestroy`. The car flag follows
  `CarProjection`, not a gearhead MediaSession controller connecting.

## One place covers everything on Android

The app has a single audible path on Android: `EnginePlayer` → `AudioEngine.setVolume` → `MixBus.setMasterGain`
(`dsp/MixBus.kt`), which ramps, so plugging a headset in mid-song is not a click. The WebView's own `<audio>` decks
are browser-only (`native = engineAvailable()`), and a *native* radio session sends its level down the same
`engine {op:"settings", volume}` path (`RadioPlayer.tsx`), so songs, previews and radio are all covered by the one
gain. Nothing changes on the desktop or browser builds.

## Tests

On the JVM:

- `app/src/test/java/com/nowplaying/discovery/SpeakerQuietTest.kt` — the 95% reduction, headphones and Bluetooth
  untouched, the car untouched (including when the speaker is the way out), silence stays silent, the 0..2 clamp, a
  broken number reading as 100%, and the constant itself.
- `.../AudioRouteTest.kt` — every away output type (including BLE broadcast, type 30), the phone's own speaker and
  earpiece not away, and a read that throws still reducing.
- `.../CarProjectionTest.kt` — only projection counts; Android Automotive OS (native), not-connected and unknown types do not.

On a device (an Android 14 emulator, which is a phone with nothing attached):

`app/src/androidTest/java/com/nowplaying/discovery/SpeakerQuietSoundTest.kt` plays a known 1 kHz tone through the
service's own `EngineHub` → `EnginePlayer` → `MixBus` path into an in-memory output and measures it, the same way
`NativeSoundTest` measures the EQ.

| Check | Measured |
| --- | --- |
| The real audio service says the phone is speaking for itself, and `AudioRoute.Watcher` reports it (twice, across stop/start) | true |
| Gain handed to the engine on the phone's own speaker, against 100% asked for | exactly `0.05` |
| Gain handed to the engine with the car flag set | exactly `1.0` |
| The tone as rendered: phone speaker vs headphone/Bluetooth | `0.01029` vs `0.18677` → ratio **0.0551** (−25.2 dB) |
| The tone as rendered: Android Auto vs headphone/Bluetooth | `0.18677` vs `0.18677` → ratio **1.0** |
| The listener's level while the reduction applies | 1.0, unchanged |
| `CarProjection` on a plain phone (no head unit): answers, and says nothing is projecting | true / no car |

The rendered ratio is 0.055 rather than exactly 0.050 for a reason worth knowing: the master path ends in the
limiter/compressor (`MixBus` → `DynamicsCompressorNode`), whose makeup gain is level-dependent. At a very low gain
the compressor barely engages, so a little more comes through than a plain multiplication would give — about 0.8 dB,
inaudible, and still "95% quieter". The exact `0.05` is asserted where it is exact: the gain the engine is handed.

What no test here can show, and no emulator can either: how it sounds on the owner's own phone through its own
speaker and headset. That needs the phone in hand.

## Deliberate limits

- Android Auto is judged by the Car App Library's projection connection (`CarConnection.CONNECTION_TYPE_PROJECTION`),
  not by `UiModeManager` car mode (which any car-dock app can set) and not by a `com.google.android.projection.gearhead`
  MediaSession controller connecting — that controller can browse the phone without a head unit, and a session-level
  flag is racy with more than one.
- A car connected for hands-free calls only (`TYPE_BLUETOOTH_SCO`, no A2DP) counts as Bluetooth, so it is *not*
  reduced — the owner's words were "no Bluetooth … plugged in".
- The reduction is not a setting yet: it is on whenever the phone's own speaker is the way out.
