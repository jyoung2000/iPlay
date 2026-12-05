package com.nowplaying.discovery

import com.nowplaying.discovery.YtCookieCheck.Verdict
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** YT-COOKIES-TEST-001: yt-dlp's words -> one verdict. The texts are yt-dlp 2026.10.26's own (measured 2026-12-05). */
class YtCookieCheckTest {
  private val rotated = """
    [youtube] Tq92D6wQ1mg: Downloading webpage
    WARNING: [youtube] The provided YouTube account cookies are no longer valid. They have likely been rotated in the browser as a security measure.
    ERROR: [youtube] Tq92D6wQ1mg: Sign in to confirm your age. This video may be inappropriate for some users.
  """.trimIndent()

  @Test fun rotatedCookiesSayExportFromAPrivateWindow() {
    val r = YtCookieCheck.result(false, rotated)
    assertEquals(Verdict.ROTATED, r.verdict)
    assertTrue(r.message.contains("private (incognito) window"))
    assertFalse(r.ok)
  }

  @Test fun aValidSignInStillRefusedMeansTheAccountIsNotAgeConfirmed() {
    assertEquals(Verdict.AGE_UNVERIFIED, YtCookieCheck.classify(false, "ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users."))
  }

  @Test fun theOtherOutcomes() {
    assertEquals(Verdict.WORKS, YtCookieCheck.classify(true, "Tq92D6wQ1mg\n"))
    assertEquals(Verdict.BOT, YtCookieCheck.classify(false, "ERROR: [youtube] x: Sign in to confirm you’re not a bot."))
    assertEquals(Verdict.GONE, YtCookieCheck.classify(false, "ERROR: [youtube] x: Video unavailable"))
    assertEquals(Verdict.NETWORK, YtCookieCheck.classify(false, "ERROR: [youtube] x: Unable to download webpage: <urlopen error [Errno 7] No address associated with hostname>"))
    val other = YtCookieCheck.result(false, "WARNING: a\nERROR: [youtube] x: Something new")
    assertEquals(Verdict.OTHER, other.verdict)
    assertTrue(other.message.endsWith("YouTube said: [youtube] x: Something new"))
  }

  @Test fun theTestUsesTheDefaultClientsAndDownloadsNothing() {
    val o = YtCookieCheck.options("/run/c.txt")
    assertTrue(o.contains("--cookies" to "/run/c.txt"))
    assertTrue(o.contains("--skip-download" to null))
    assertFalse(o.any { it.first == "--extractor-args" || it.first == "--no-warnings" })
    assertTrue(YtCookieCheck.options("/run/c.txt", "quickjs:/lib/libqjs.so").contains("--js-runtimes" to "quickjs:/lib/libqjs.so"))
  }

  // Measured 2026-12-05: signed in and past the age gate, but no JavaScript runtime -> only storyboard images.
  @Test fun signedInWithoutAudioIsItsOwnVerdict() {
    assertEquals(Verdict.NO_AUDIO, YtCookieCheck.classify(false, "WARNING: Only images are available for download.\nERROR: [youtube] Tq92D6wQ1mg: Requested format is not available."))
  }
}
