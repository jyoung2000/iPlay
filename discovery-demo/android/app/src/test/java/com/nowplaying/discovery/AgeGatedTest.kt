package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** YT-SIGNIN-FAST-001: known age-gated videos skip the fast client once a sign-in can open them. */
class AgeGatedTest {
  @Test fun readsTheVideoIdOfEveryYouTubeLinkShape() {
    assertEquals("Tq92D6wQ1mg", AgeGatedSet.videoId("https://www.youtube.com/watch?v=Tq92D6wQ1mg"))
    assertEquals("Tq92D6wQ1mg", AgeGatedSet.videoId("https://music.youtube.com/watch?list=x&v=Tq92D6wQ1mg"))
    assertEquals("Tq92D6wQ1mg", AgeGatedSet.videoId("https://youtu.be/Tq92D6wQ1mg?t=3"))
    assertEquals("Tq92D6wQ1mg", AgeGatedSet.videoId("https://www.youtube.com/shorts/Tq92D6wQ1mg"))
    assertNull(AgeGatedSet.videoId("https://soundcloud.com/a/b"))
    assertNull(AgeGatedSet.videoId("https://www.youtube.com/watch?v=short"))
  }

  @Test fun remembersBoundedAndSurvivesARestart() {
    val s = AgeGatedSet(max = 2)
    assertTrue(s.add("aaaaaaaaaaa")); assertFalse(s.add("aaaaaaaaaaa"))
    s.add("bbbbbbbbbbb"); s.add("ccccccccccc")
    assertFalse(s.has("aaaaaaaaaaa")); assertTrue(s.has("ccccccccccc"))
    val again = AgeGatedSet(max = 2).apply { load(s.text() + "\nnot an id") }
    assertTrue(again.has("bbbbbbbbbbb")); assertTrue(again.has("ccccccccccc"))
  }

  @Test fun signedInAKnownGatedVideoGoesStraightToTheSignedInAttempt() {
    val url = "https://music.youtube.com/watch?v=Tq92D6wQ1mg"
    assertEquals(listOf(YtdlpClients.FAST, null), YtdlpClients.attempts(url))
    assertEquals(listOf<String?>(null), YtdlpClients.attempts(url, gatedAndSignedIn = true))
    assertEquals(listOf<String?>(null), YtdlpClients.attempts("https://soundcloud.com/a/b"))
  }

  @Test fun signedInRunsKeepYtDlpsCacheAnonymousOnesDoNot() {
    val signed = Streams.options(null, "/c/cookies.txt", "quickjs:/q", "/cache/yt-dlp")
    assertTrue(signed.contains("--cache-dir" to "/cache/yt-dlp")); assertFalse(signed.contains("--no-cache-dir" to null))
    val anon = Streams.options(YtdlpClients.FAST, null, "quickjs:/q", "/cache/yt-dlp")
    assertTrue(anon.contains("--no-cache-dir" to null)); assertFalse(anon.any { it.first == "--cache-dir" })
  }
}
