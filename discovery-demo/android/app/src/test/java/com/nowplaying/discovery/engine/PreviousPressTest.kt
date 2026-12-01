package com.nowplaying.discovery.engine

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PreviousPressTest {
  @Test fun thresholdIsStrictlyGreaterThanThreeSeconds() {
    assertFalse(PreviousPress().restart("a", 3000))
    assertTrue(PreviousPress().restart("a", 3001))
  }
  @Test fun aSecondPressBeforeTheRenderThreadSeeksGoesBackInstead() {
    val previous = PreviousPress()
    assertTrue(previous.restart("a", 5000))
    assertFalse(previous.restart("a", 5000))
  }
  @Test fun observingTheRestartAllowsAnotherRestartLaterInTheSong() {
    val previous = PreviousPress()
    assertTrue(previous.restart("a", 5000))
    previous.observe("a", 0)
    assertTrue(previous.restart("a", 5000))
  }
  @Test fun aNewSongDoesNotInheritTheOldRestart() {
    val previous = PreviousPress()
    assertTrue(previous.restart("a", 5000))
    previous.clear()
    assertTrue(previous.restart("a", 5000))
  }
}
