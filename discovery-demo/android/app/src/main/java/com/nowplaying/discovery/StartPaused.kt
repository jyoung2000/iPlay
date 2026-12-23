package com.nowplaying.discovery

/**
 * START-PAUSED-001 (owner, 2026-12-06): "Unless actively playing music already the app should start with music
 * paused". The one automatic play the app receives is the car's (or a Bluetooth head unit's) playback resumption
 * when it connects; whether it may really start sound is decided here, by the same one-hour session window as
 * SESSION-RESET-001: a save whose audio stopped within the window is a listening session already under way and
 * carries on; anything older — or a save whose stop time is unknown — opens at its song, paused.
 */
object StartPaused {
  /** True when the play behind a resumption answer must be held (the queue opens paused). */
  fun holdPlay(isForPlayback: Boolean, savedAtMs: Long, nowMs: Long): Boolean =
    isForPlayback && (savedAtMs <= 0 || savedAtMs > nowMs || NativeStateCodec.isNewSession(savedAtMs, nowMs))
}
