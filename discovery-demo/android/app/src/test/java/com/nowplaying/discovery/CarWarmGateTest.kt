package com.nowplaying.discovery

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** CAR-WARM-001: the car connecting warms the restored queue once, retrying only until the restore lands. */
class CarWarmGateTest {
  @Test fun aCarConnectionStartsTheAttemptsAndAWarmEndsThem() {
    val g = CarWarmGate()
    assertTrue(g.carConnected())
    g.warmed()
    assertFalse("warmed once, a reconnect warms nothing again", g.carConnected())
    assertFalse(g.shouldRetry())
  }

  @Test fun theAttemptsRetryWhileTheRestoreHasNotLandedAndThenStop() {
    val g = CarWarmGate(maxTries = 3)
    assertTrue(g.carConnected())
    assertTrue("first retry waits for the posted restore", g.shouldRetry())
    assertTrue(g.shouldRetry())
    assertFalse("a queue that never restores stops the attempts", g.shouldRetry())
  }

  @Test fun aReconnectionRestartsTheAttempts() {
    val g = CarWarmGate(maxTries = 2)
    assertTrue(g.carConnected())
    assertFalse(g.shouldRetry().let { g.shouldRetry() })
    assertTrue("the next drive tries again", g.carConnected())
    assertTrue(g.shouldRetry())
  }
}
