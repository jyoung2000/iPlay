package com.nowplaying.discovery.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * STUTTER-FREE-001: a song that keeps running dry must come back once and stay up, not stammer. Each
 * dry run doubles what has to be banked before it plays again, and catching up restores the quick
 * opening threshold.
 */
class RefillPolicyTest {
  private val net = SourceBuffering.plan("https")
  private val local = SourceBuffering.plan("file")

  @Test fun aFreshSongOnlyWaitsForItsOpeningThreshold() {
    val p = RefillPolicy(net)
    assertEquals(2 * 48000, p.need)
    assertFalse(p.satisfied(2 * 48000 - 1))
    assertTrue(p.satisfied(2 * 48000))
  }

  @Test fun everyDryRunAsksForTwiceAsMuchUpToWhatTheRingHolds() {
    val p = RefillPolicy(net)
    p.ranDry(); assertEquals(4 * 48000, p.need)
    p.ranDry(); assertEquals(8 * 48000, p.need)
    // The fourth doubling would be 16 s in a 12 s ring, so it stops at three quarters of the ring.
    p.ranDry(); assertEquals(9 * 48000, p.need)
    p.ranDry(); assertEquals(9 * 48000, p.need)
    assertTrue(p.need < net.capacityFrames)
  }

  @Test fun catchingUpRestoresTheQuickThreshold() {
    val p = RefillPolicy(net)
    p.ranDry(); p.ranDry()
    assertEquals(8 * 48000, p.need)
    p.filled(2 * 48000) // still thin: the link has not caught up
    assertEquals(8 * 48000, p.need)
    p.filled(9 * 48000) // the ring is full
    assertEquals(2 * 48000, p.need)
  }

  @Test fun seekingJudgesTheLinkAfresh() {
    val p = RefillPolicy(net)
    p.ranDry(); p.ranDry(); p.ranDry()
    p.reset()
    assertEquals(2 * 48000, p.need)
  }

  @Test fun aFileOnTheDeviceEscalatesWithinItsOwnSmallRing() {
    val p = RefillPolicy(local)
    assertEquals(12000, p.need)
    p.ranDry(); assertEquals(24000, p.need)
    p.ranDry(); assertEquals(48000, p.need)
    p.ranDry(); assertEquals(96000, p.need)
    // Three doublings is the limit, so a local file never waits longer than 2 s.
    p.ranDry(); assertEquals(96000, p.need)
    assertTrue(p.need < local.capacityFrames)
  }
}
