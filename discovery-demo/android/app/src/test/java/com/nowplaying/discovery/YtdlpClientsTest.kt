package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Test

class YtdlpClientsTest {
  @Test fun youTubeLinksTryTheFastClientFirstThenYtDlpsOwnDefaults() {
    for (url in listOf(
      "https://music.youtube.com/watch?v=Rgrt_8mXrK8",
      "https://www.youtube.com/watch?v=Rgrt_8mXrK8",
      "https://youtu.be/Rgrt_8mXrK8",
    )) assertEquals(url, listOf(YtdlpClients.FAST, null), YtdlpClients.attempts(url))
  }

  @Test fun otherSitesRunOnceWithTheDefaults() {
    for (url in listOf(
      "https://soundcloud.com/artist/song",
      "https://artist.bandcamp.com/track/song",
      "https://archive.org/download/item/song.mp3",
      "https://music.youtube.com.evil.example/watch?v=x",
      "not a url",
    )) assertEquals(url, listOf<String?>(null), YtdlpClients.attempts(url))
  }

  @Test fun theFastClientIsVisionOs() {
    assertEquals("youtube:player_client=visionos", YtdlpClients.FAST)
  }

  @Test fun aSlowlyProgressingFullSongHasNoTotalDeadlineOnlyAnIdleMeteredYoutubeAttemptDoes() {
    val at = 1_000_000L
    assertEquals(false, YtdlpClients.stalled(true, true, at, at + 74_999))
    assertEquals(true, YtdlpClients.stalled(true, true, at, at + 75_000))
    assertEquals(false, YtdlpClients.stalled(true, true, at + 74_000, at + 100_000)) // progress resets the clock
    assertEquals(false, YtdlpClients.stalled(true, true, at, at + 1_000_000, complete = true)) // conversion/full download is not stalled
    assertEquals(false, YtdlpClients.stalled(false, true, at, at + 1_000_000)) // Wi-Fi retains defaults
    assertEquals(false, YtdlpClients.stalled(true, false, at, at + 1_000_000)) // signed-in or other provider
  }

  @Test fun meteredDataBoundsOnlyIdleSocketsAndNetworkRetriesNeverSongLengthOrQuality() {
    assertEquals(listOf("--socket-timeout" to "15", "--retries" to "2"), YtdlpClients.meteredOptions(true))
    assertEquals(emptyList<Pair<String, String>>(), YtdlpClients.meteredOptions(false))
    assertEquals(emptyList<Pair<String, String>>(), YtdlpClients.meteredOptions(true, signedIn = true)) // don't break a JS challenge
    // Neither option limits total download duration, song length, bitrate or format.
    assertEquals(2, YtdlpClients.meteredOptions(true).size)
  }
}
