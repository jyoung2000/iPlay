package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test

class RendererRecoveryTest {
  @Test fun independentLossesDoNotExhaustAProcessLifetimeCounter() {
    var now = 0L
    val budget = RendererRestarts { now }
    repeat(10) {
      assertEquals(500L, budget.nextDelay())
      now += 31_000
    }
  }

  @Test fun systemReclaimsDoNotSpendTheCrashAllowance() {
    val budget = RendererRestarts { 0L }
    repeat(8) { assertNotNull(budget.nextDelay(crashed = false)) }
    assertEquals(listOf(500L, 1000L, 2000L, null), List(4) { budget.nextDelay() })
    budget.reset()
    assertEquals(500L, budget.nextDelay())
  }
}
