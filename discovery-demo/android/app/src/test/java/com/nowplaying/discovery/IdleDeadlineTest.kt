package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test

class IdleDeadlineTest {
  private val hour = 3_600_000L
  private val start = 1_700_000_000_000L

  @Test fun aReloadKeepsTheOriginalDeadlineAndTheRefreshRunsOnce() {
    val first = IdleDeadline(start, start)
    val resumed = IdleDeadline(first.since, start + hour - 1)
    assertFalse(resumed.due(start + hour - 1))
    assertTrue(resumed.due(start + hour))
    resumed.touch(start + hour)
    assertTrue(resumed.due(start + hour))
    resumed.refreshed()
    assertFalse(IdleDeadline(resumed.since, start + hour * 3).due(start + hour * 3))
    resumed.touch(start + hour * 3)
    assertTrue(resumed.due(start + hour * 4))
  }

  @Test fun aLongDriveDoesNotRefreshAndAPauseStartsTheClockOnce() {
    val clock = IdleDeadline(start, start)
    clock.playback(true, start)
    assertFalse(clock.due(start + 3 * hour))
    clock.playback(false, start + 3 * hour)
    clock.playback(false, start + 3 * hour + 500)
    assertFalse(clock.due(start + 4 * hour - 1))
    assertTrue(clock.due(start + 4 * hour))
  }

  @Test fun interactionAndResumingProtectAnActiveQueue() {
    val clock = IdleDeadline(start, start)
    clock.touch(start + hour - 200)
    assertFalse(clock.due(start + hour))
    clock.playback(true, start + hour)
    clock.refreshed()
    assertTrue(clock.playing)
    assertFalse(clock.due(start + 5 * hour))
  }
}
