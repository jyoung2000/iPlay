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

  @Test fun everyAttemptFailingWithoutAgeIsOther() {
    assertEquals(StreamResult.Failed(FailReason.OTHER), decide(listOf(AttemptOutcome.Other, AttemptOutcome.Other)))
    assertEquals(StreamResult.Failed(FailReason.OTHER), decide(emptyList()))
  }
}
