package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Test

class DownloadCoalescingTest {
  @Test fun manualOriginalDuringCacheUsesOneFetchButKeepsAPermanentOutput() {
    val active = listOf(DownloadRequest("https://music.youtube.com/watch?v=abc", "original", cache = true))
    assertEquals(DownloadDecision.REUSE_AND_KEEP, decideDownload(active, active[0].url, "original", cache = false))
  }

  @Test fun aDifferentFormatMustNotReportTheCacheJobAsItsManualOutput() {
    val active = listOf(DownloadRequest("https://music.youtube.com/watch?v=abc", "original", cache = true))
    assertEquals(DownloadDecision.NEW_JOB, decideDownload(active, active[0].url, "mp3", cache = false))
  }

  @Test fun compatibleCacheAndManualRequestsShareTheExistingJob() {
    val active = listOf(DownloadRequest("https://music.youtube.com/watch?v=abc", "original", cache = false))
    assertEquals(DownloadDecision.REUSE, decideDownload(active, active[0].url, "original", cache = false))
    assertEquals(DownloadDecision.NEW_JOB, decideDownload(active, active[0].url, "original", cache = true))
  }
}
