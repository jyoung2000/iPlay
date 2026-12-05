package com.nowplaying.discovery

import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** YT-SIGNIN-STREAM-001: signed in, the fast client and the signed-in one start together and the first file wins. */
class AttemptRaceTest {
  private val pool = Executors.newCachedThreadPool()
  private val file = Streams.Stream("https://example.test/a.webm", emptyMap())
  private val other = Streams.Stream("https://example.test/b.webm", emptyMap())

  private fun lane(name: String, final: Boolean, gate: CountDownLatch? = null, outcome: () -> AttemptOutcome) =
    AttemptRace.Lane(name, final) { gate?.await(5, TimeUnit.SECONDS); outcome() }

  @Test fun anOrdinarySongIsAnsweredByTheFastLaneWithoutWaitingForTheSignedInOne() {
    val never = CountDownLatch(1)
    val stopped = mutableListOf<String>()
    val out = AttemptRace.run(
      listOf(lane("fast", false) { AttemptOutcome.Success(file) }, lane("signed-in", true, never) { AttemptOutcome.Success(other) }),
      pool, stop = { stopped += it.name; never.countDown() },
    )
    assertEquals(StreamResult.Ok(file), decide(out))
    assertEquals(listOf("signed-in"), stopped)
  }

  @Test fun aRestrictedSongIsAnsweredBySignInWithoutWaitingForTheRefusal() {
    val refusal = CountDownLatch(1)
    val stopped = mutableListOf<String>()
    val out = AttemptRace.run(
      listOf(lane("fast", false, refusal) { AttemptOutcome.Age }, lane("signed-in", true) { AttemptOutcome.Success(file) }),
      pool, stop = { stopped += it.name; refusal.countDown() },
    )
    assertEquals(StreamResult.Ok(file), decide(out))
    assertEquals(listOf("fast"), stopped)
  }

  @Test fun theFastLanesRefusalIsNotTheAnswerWhileSignInIsStillAsking() {
    val signedIn = CountDownLatch(1)
    val fastDone = CountDownLatch(1)
    val t = Thread { fastDone.await(5, TimeUnit.SECONDS); Thread.sleep(40); signedIn.countDown() }.apply { start() }
    val out = AttemptRace.run(
      listOf(lane("fast", false) { fastDone.countDown(); AttemptOutcome.Age }, lane("signed-in", true, signedIn) { AttemptOutcome.Success(file) }),
      pool, stop = {},
    )
    t.join()
    assertEquals(listOf(AttemptOutcome.Age, AttemptOutcome.Success(file)), out)
    assertEquals(StreamResult.Ok(file), decide(out))
  }

  @Test fun aRefusalFromTheSignedInLaneIsFinalAndStopsTheOther() {
    val never = CountDownLatch(1)
    val stopped = mutableListOf<String>()
    val out = AttemptRace.run(
      listOf(lane("fast", false, never) { AttemptOutcome.Success(file) }, lane("signed-in", true) { AttemptOutcome.Age }),
      pool, stop = { stopped += it.name; never.countDown() },
    )
    assertEquals(StreamResult.Failed(FailReason.AGE_VERIFICATION), decide(out))
    assertEquals(listOf("fast"), stopped)
  }

  @Test fun aSignInThatFailsForAnotherReasonStillLetsTheFastLaneAnswer() {
    val fast = CountDownLatch(1)
    val t = Thread { Thread.sleep(40); fast.countDown() }.apply { start() }
    val out = AttemptRace.run(
      listOf(lane("fast", false, fast) { AttemptOutcome.Success(file) }, lane("signed-in", true) { AttemptOutcome.Other }),
      pool, stop = {},
    )
    t.join()
    assertEquals(StreamResult.Ok(file), decide(out))
  }

  @Test fun whenEveryLaneFailsEachOutcomeIsReturned() {
    val out = AttemptRace.run(listOf(lane("fast", false) { AttemptOutcome.Other }, lane("signed-in", true) { AttemptOutcome.Other }), pool, stop = {})
    assertEquals(2, out.size)
    assertEquals(StreamResult.Failed(FailReason.OTHER), decide(out))
  }

  @Test fun aLaneThatThrowsCountsAsAFailureNotAHang() {
    val out = AttemptRace.run(listOf(lane("fast", false) { error("boom") }, lane("signed-in", true) { AttemptOutcome.Success(file) }), pool, stop = {})
    assertEquals(StreamResult.Ok(file), decide(out))
  }

  @Test fun aLoserMayBeLeftToFinish() {
    val release = CountDownLatch(1)
    val finished = CountDownLatch(1)
    val stopped = mutableListOf<String>()
    val out = AttemptRace.run(
      listOf(lane("fast", false) { AttemptOutcome.Success(file) }, AttemptRace.Lane("signed-in", true) { release.await(5, TimeUnit.SECONDS); finished.countDown(); AttemptOutcome.Success(other) }),
      pool, stop = { stopped += it.name }, letFinish = { it.name == "signed-in" },
    )
    assertEquals(StreamResult.Ok(file), decide(out))
    assertTrue(stopped.isEmpty())
    release.countDown()
    assertTrue(finished.await(5, TimeUnit.SECONDS))
  }

  @Test fun oneLaneRunsOnTheCallersThread() {
    val here = Thread.currentThread()
    var ran: Thread? = null
    val out = AttemptRace.run(listOf(AttemptRace.Lane("only", true) { ran = Thread.currentThread(); AttemptOutcome.Other }), pool, stop = {})
    assertEquals(here, ran)
    assertEquals(listOf<AttemptOutcome>(AttemptOutcome.Other), out)
  }
}
