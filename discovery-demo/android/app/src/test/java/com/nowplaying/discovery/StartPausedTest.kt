package com.nowplaying.discovery

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * START-PAUSED-001 (owner, 2026-12-06): "Unless actively playing music already the app should start with music
 * paused". The car's playback resumption on connect is the one play nobody pressed; it may carry a session on,
 * never start one.
 */
class StartPausedTest {
  private val now = 1_700_000_000_000L
  private val window = NativeStateCodec.IDLE_LIMIT_MS

  @Test fun aColdStartOpensPaused() {
    assertTrue("audio stopped an hour ago: the car connecting must not start sound", StartPaused.holdPlay(true, now - 3_600_000, now))
  }

  @Test fun aListeningSessionAlreadyUnderWayCarriesOn() {
    assertFalse("audio stopped a moment ago: the resumed play carries the session on", StartPaused.holdPlay(true, now - 10_000, now))
    assertFalse("exactly the session window is still the same session (SESSION-RESET-001)", StartPaused.holdPlay(true, now - window, now))
  }

  @Test fun justBeyondTheWindowIsAColdStart() {
    assertTrue(StartPaused.holdPlay(true, now - window - 1, now))
  }

  @Test fun anUnknownStopTimeIsNotActivePlaying() {
    assertTrue("no record of when audio stopped: open paused", StartPaused.holdPlay(true, 0L, now))
  }

  @Test fun aShowOnlyResumptionHoldsNothing() {
    assertFalse("no play follows an answer that only shows the queue", StartPaused.holdPlay(false, 0L, now))
  }
}
