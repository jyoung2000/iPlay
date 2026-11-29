package com.nowplaying.discovery.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** STUTTER-FREE-001: a song coming over the network banks seconds of audio; a local file needs no more than it ever did. */
class SourceBufferingTest {
  @Test fun aNetworkSongBanksSecondsBeforeItSounds() {
    for (scheme in listOf("http", "https", "HTTPS", "rtsp")) {
      val plan = SourceBuffering.plan(scheme)
      assertTrue(scheme, plan.network)
      assertEquals(scheme, 2 * 48000, plan.startFrames)
      assertEquals(scheme, 12 * 48000, plan.capacityFrames)
    }
  }

  @Test fun aFileOnTheDeviceKeepsTheQuarterSecondThreshold() {
    for (scheme in listOf("file", "content", null, "")) {
      val plan = SourceBuffering.plan(scheme)
      assertFalse(String(charArrayOf()) + scheme, plan.network)
      assertEquals(12000, plan.startFrames)
      assertEquals(4 * 48000, plan.capacityFrames)
    }
  }

  @Test fun everyPlanCanHoldSeveralTimesItsStartingAudio() {
    for (scheme in listOf("https", "file")) {
      val plan = SourceBuffering.plan(scheme)
      assertTrue(scheme, plan.capacityFrames >= 4 * plan.startFrames)
    }
  }
}
