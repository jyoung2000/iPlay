package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * An explicit YouTube age-verification failure is carried as a typed reason; the generic bot
 * challenge, and every other failure, stay plain failures. Pure: no yt-dlp is run here.
 */
class StreamReasonTest {
  @Test fun youtubeBackoffSharesOnlyFinalChallengeAndQuotaFailuresAcrossYouTubeHosts() {
    var now = 1L
    val pause = YouTubeBackoff { now }
    val yt = "https://www.youtube.com/watch?v=fixture0001"
    val music = "https://music.youtube.com/watch?v=fixture0002"
    pause.observe(yt, "WARNING: [youtube] not a bot\nERROR: [youtube] unavailable")
    assertFalse(pause.active(music))
    pause.observe(yt, "ERROR: [youtube] Sign in to confirm you're not a bot.")
    assertTrue(pause.active(music))
    assertFalse(pause.active("https://soundcloud.com/a/b"))
    now += 300001
    assertFalse(pause.active(yt))
    pause.observe(music, "ERROR: [youtube] HTTP Error 429: Too Many Requests")
    assertTrue(pause.active(yt))
  }

  @Test fun reopeningRespectsOnlyRemainingProviderPause() {
    val url = "https://music.youtube.com/watch?v=fixture0001"
    var now = 1L
    val pause = YouTubeBackoff { now }
    var saved = 0L
    pause.restore(300001) { saved = it }
    assertFalse(pause.active(url))
    pause.observe(url, "ERROR: [youtube] Too many requests")
    assertEquals(300000L, saved)
    val restarted = YouTubeBackoff { now }
    restarted.restore(saved - 299000) { }
    assertTrue(restarted.active(url))
    now += 1000
    assertFalse(restarted.active(url))
  }

  private val stream = Streams.Stream("https://rr7---sn-x.googlevideo.com/videoplayback", emptyMap())
  private val url = "https://music.youtube.com/watch?v=KavaUJxnNVU"

  @Test fun ageSignalMatchesTheAgeGateOnly() {
    assertTrue(isAgeRestricted("ERROR: [youtube] x: Sign in to confirm your age. This video may be inappropriate for some users."))
    assertTrue(isAgeRestricted("This video may be INAPPROPRIATE for some users"))
    assertTrue(isAgeRestricted("Sign in to Confirm Your Age"))
  }

  @Test fun botChallengeAndOrdinaryFailuresAreNotAge() {
    assertFalse(isAgeRestricted("ERROR: [youtube] x: Sign in to confirm you're not a bot. Use --cookies-from-browser"))
    assertFalse(isAgeRestricted("Sign in to confirm you're not a bot. confirm your age"))
    assertFalse(isAgeRestricted("ERROR: [youtube] x: Video unavailable"))
    assertFalse(isAgeRestricted("HTTP Error 403: Forbidden"))
    assertFalse(isAgeRestricted(""))
    assertFalse(isAgeRestricted(null))
  }

  @Test fun cacheKeepsAgeOverALaterOtherFailure() {
    val cache = StreamCache(failureTtlMs = 1_000)
    cache.putFailure(url, at = 0, reason = FailReason.AGE_VERIFICATION)
    cache.putFailure(url, at = 500, reason = FailReason.OTHER)
    assertEquals(FailReason.AGE_VERIFICATION, cache.failureReason(url, at = 600))
  }

  @Test fun ageIsNotKeptPastItsWindowAndOtherThenReplacesIt() {
    val cache = StreamCache(failureTtlMs = 1_000)
    cache.putFailure(url, at = 0, reason = FailReason.AGE_VERIFICATION)
    assertNull(cache.failureReason(url, at = 1_000))
    cache.putFailure(url, at = 1_000, reason = FailReason.OTHER)
    assertEquals(FailReason.OTHER, cache.failureReason(url, at = 1_001))
  }

  @Test fun otherUpgradesToAge() {
    val cache = StreamCache(failureTtlMs = 1_000)
    cache.putFailure(url, at = 0, reason = FailReason.OTHER)
    cache.putFailure(url, at = 100, reason = FailReason.AGE_VERIFICATION)
    assertEquals(FailReason.AGE_VERIFICATION, cache.failureReason(url, at = 200))
  }

  @Test fun aSuccessfulPutClearsTheFailure() {
    val cache = StreamCache(failureTtlMs = 1_000)
    cache.putFailure(url, at = 0, reason = FailReason.AGE_VERIFICATION)
    cache.put(url, stream, at = 10, expiresAt = null)
    assertNull(cache.failureReason(url, at = 20))
    assertEquals(stream, cache.get(url, at = 20))
  }

  @Test fun failuresStillBlockWarmingUntilTheirWindowEnds() {
    val cache = StreamCache(failureTtlMs = 1_000)
    cache.putFailure(url, at = 0, reason = FailReason.AGE_VERIFICATION)
    assertFalse(cache.shouldWarm(url, at = 999))
    assertTrue(cache.shouldWarm(url, at = 1_000))
  }

  @Test fun anEarlierAgeAttemptDoesNotStopALaterSuccess() {
    val result = decide(listOf(AttemptOutcome.Age, AttemptOutcome.Success(stream)))
    assertEquals(StreamResult.Ok(stream), result)
  }

  @Test fun everyAttemptFailingWithAtLeastOneAgeIsAge() {
    assertEquals(StreamResult.Failed(FailReason.AGE_VERIFICATION), decide(listOf(AttemptOutcome.Age, AttemptOutcome.Other)))
    assertEquals(StreamResult.Failed(FailReason.AGE_VERIFICATION), decide(listOf(AttemptOutcome.Other, AttemptOutcome.Age)))
  }

  @Test fun onlyYouTubesOwnTerminalAgeErrorIsAge() {
    val ageLine = "ERROR: [youtube] KavaUJxnNVU: Sign in to confirm your age. This video may be inappropriate for some users."
    assertTrue(isYouTubeAgeFailure(url, ageLine))
    assertTrue(isYouTubeAgeFailure("https://youtu.be/KavaUJxnNVU", ageLine))
    assertTrue(isYouTubeAgeFailure("https://m.youtube.com/watch?v=KavaUJxnNVU", ageLine))
    assertTrue(isYouTubeAgeFailure("https://www.youtube.com/watch?v=KavaUJxnNVU", ageLine))
    assertFalse(isYouTubeAgeFailure("https://soundcloud.com/artist/track", "ERROR: [soundcloud] 1: Sign in to confirm your age"))
    assertFalse(isYouTubeAgeFailure(url, "WARNING: [youtube] x: Sign in to confirm your age\nERROR: [youtube] x: HTTP Error 403: Forbidden"))
    assertFalse(isYouTubeAgeFailure(url, "WARNING: [youtube] x: Sign in to confirm your age"))
    assertFalse(isYouTubeAgeFailure(url, null))
    assertFalse(isYouTubeAgeFailure(url, "Sign in to confirm your age"))
    assertFalse(isYouTubeAgeFailure(url, "ERROR: [youtube] x: Sign in to confirm your age\rERROR: [youtube] x: HTTP Error 403: Forbidden"))
    assertFalse(isYouTubeAgeFailure(url, "  ERROR: [youtube] x: Sign in to confirm your age"))
    assertTrue(isYouTubeAgeFailure(url, "ERROR: [soundcloud] 1: Sign in\nERROR: [youtube] x: Sign in to confirm your age"))
  }

  @Test fun aClaimCannotEraseAnAgeReasonInsideItsWindow() {
    val cache = StreamCache(failureTtlMs = 1_000)
    cache.putFailure(url, at = 0, reason = FailReason.AGE_VERIFICATION)
    cache.claim(url, at = 10)
    assertEquals(FailReason.AGE_VERIFICATION, cache.failureReason(url, at = 20))
  }

  @Test fun aWarmRacingAnAgeFailureLeavesTheAgeReasonInPlace() {
    val cache = StreamCache(failureTtlMs = 1_000)
    assertTrue(cache.tryClaim(url, at = 0))
    cache.putFailure(url, at = 5, reason = FailReason.AGE_VERIFICATION)
    assertFalse(cache.tryClaim(url, at = 6))
    cache.putFailure(url, at = 7, reason = FailReason.OTHER)
    assertEquals(FailReason.AGE_VERIFICATION, cache.failureReason(url, at = 8))
  }

  @Test fun everyAttemptFailingWithoutAgeIsOther() {
    assertEquals(StreamResult.Failed(FailReason.OTHER), decide(listOf(AttemptOutcome.Other, AttemptOutcome.Other)))
    assertEquals(StreamResult.Failed(FailReason.OTHER), decide(emptyList()))
  }
}
