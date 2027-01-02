package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test

class DownbeatTest {
  private val link = "https://music.youtube.com/watch?v=Ab_123456-7"

  @Test fun onlyExactRecordingsCanRequestDownbeat() {
    assertTrue(Downbeat.accepts(link))
    assertTrue(Downbeat.accepts(link.replace("music.", "www.")))
    for (url in listOf("$link&list=xyz", "$link#token", link.dropLast(1), link.replace("https", "http"),
      link.replace("music.", "user@"), link.replace(".com", ".com.evil"), "https://soundcloud.com/a/b")) {
      assertFalse(url, Downbeat.accepts(url))
    }
  }

  @Test fun anonymousDownloadsPreserveOriginalsAndUseDownbeatMp3Quality() {
    assertEquals(listOf("--format" to "bestaudio/best"), Downbeat.options("original"))
    assertEquals(listOf("--format" to "bestaudio/best", "--audio-quality" to "0"), Downbeat.options("mp3"))
    assertFalse(Downbeat.use(link, signedIn = true))
    assertTrue(Downbeat.use(link, signedIn = false))
    assertFalse(Downbeat.use("https://soundcloud.com/a/b", signedIn = false))
  }
}
