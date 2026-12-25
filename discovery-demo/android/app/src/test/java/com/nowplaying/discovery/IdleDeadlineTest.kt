package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test

class IdleDeadlineTest {
  private val hour = 3_600_000L
  private val start = 1_700_000_000_000L

  @Test fun linkedPlaybackKeepsTheQueueAliveWithoutStartingLocalAudio() {
    val clock = IdleDeadline(start, start)
    clock.remotePlayback(start + hour)
    assertFalse(clock.playing)
    assertFalse(clock.due(start + 2 * hour - 1))
    assertTrue(clock.due(start + 2 * hour))
    clock.setAutoClear(false, start + 2 * hour)
    clock.remotePlayback(start + 3 * hour)
    assertEquals(0L, clock.since)
  }

  @Test fun disabledAtStartupIgnoresAnExpiredDeadlineAndAnEntireDrive() {
    val clock = IdleDeadline(start, start + 2 * hour, enabled = false)
    assertEquals(0L, clock.since)
    assertFalse(NativeStateCodec.isNewSession(start, start + 2 * hour, clock.autoClear))
    assertFalse(clock.due(start + 2 * hour))
    clock.touch(start + 2 * hour)
    clock.playback(true, start + 2 * hour)
    clock.playback(false, start + 3 * hour)
    assertFalse(clock.due(start + 5 * hour))
  }

  @Test fun disablingDropsPendingRefreshAndReenablingStartsOneFullHour() {
    val clock = IdleDeadline(start, start)
    assertTrue(clock.due(start + hour))
    clock.setAutoClear(false, start + hour)
    assertFalse(clock.due(start + hour))
    assertEquals(0L, clock.since)
    clock.setAutoClear(true, start + 3 * hour)
    clock.setAutoClear(true, start + 3 * hour + 500)
    assertFalse(clock.due(start + 4 * hour - 1))
    assertTrue(clock.due(start + 4 * hour))
  }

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
