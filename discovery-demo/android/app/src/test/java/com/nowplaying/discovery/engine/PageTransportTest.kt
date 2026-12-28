package com.nowplaying.discovery.engine

import org.junit.Assert.assertEquals
import org.junit.Test

class PageTransportTest {
  private var time = 0L
  private var order = 0
  private val timers = sortedMapOf<Pair<Long, Int>, () -> Unit>(compareBy<Pair<Long, Int>> { it.first }.thenBy { it.second })
  private val sent = mutableListOf<Boolean>()
  private val native = mutableListOf<Boolean>()
  private var live = true
  private var cued = false
  private val transport = PageTransport(
    later = { delay, run -> timers[time + delay to order++] = run },
    pageLive = { live }, send = { sent.add(it) }, fallback = { native.add(it) },
    cuedNext = { cued }, now = { time },
  )
  private fun advance(ms: Long) {
    val end = time + ms
    while (timers.isNotEmpty() && timers.firstKey().first <= end) {
      val key = timers.firstKey(); time = key.first; timers.remove(key)!!.invoke()
    }
    time = end
  }

  @Test fun aSleepingPageCannotDelayACuedNextOrRepeatItWithALateReply() {
    cued = true
    transport.press(true)
    val press = transport.activePress!!
    advance(200)
    assertEquals(listOf(true), native)
    assertEquals(false, transport.accepts(press))
    transport.press(false)
    advance(200)
    assertEquals(listOf(true), native)
    transport.answered()
    advance(1500)
    assertEquals(listOf(true), native)
  }

  @Test fun rapidPressesAreSentInOrderAfterEachAcceptedLoad() {
    transport.press(true); transport.press(true); transport.press(false)
    assertEquals(listOf(true), sent)
    transport.answered(); advance(0)
    assertEquals(listOf(true, true), sent)
    transport.answered(); advance(0)
    assertEquals(listOf(true, true, false), sent)
    transport.answered(); advance(5000)
    assertEquals(emptyList<Boolean>(), native)
  }

  // AA-SHUFFLE-NO-REPEAT-001 (phone, 2026-12-04): a slow page's answer to a press the queue already answered itself
  // played the song the queue had just left. Only the press still waiting may be answered; a tap (no token) always may.
  @Test fun onlyThePressStillWaitingMayBeAnswered() {
    transport.press(true)
    val first = transport.activePress
    assertEquals(true, first != null && transport.accepts(first))
    advance(1300) // the page did not answer: the queue moved on by itself
    assertEquals(listOf(true), native)
    assertEquals(false, transport.accepts(first))
    transport.press(true)
    val second = transport.activePress
    assertEquals(true, second != first && transport.accepts(second))
    assertEquals(false, transport.accepts(first))
    assertEquals(true, transport.accepts(null))
  }

  @Test fun aRefusedAnswerFallsBackAtOnceAndOnlyOnce() {
    transport.press(true)
    val p = transport.activePress!!
    assertEquals(true, transport.isForward(p))
    transport.refuse(p)
    assertEquals(listOf(true), native)
    assertEquals(false, transport.accepts(p))
    advance(5000) // its deadline passes: no second fallback
    assertEquals(listOf(true), native)
    transport.press(false)
    assertEquals(false, transport.isForward(transport.activePress!!))
  }

  @Test fun unansweredPressesEachFallBackExactlyOnce() {
    transport.press(true); transport.press(false); transport.press(true)
    advance(1200)
    assertEquals(listOf(true, false, true), native)
    assertEquals(listOf(true, false, true), sent)
    advance(5000)
    assertEquals(3, native.size)
  }

  @Test fun rapidNextDeadlinesRunFromThePressEvenWhenThePageIsHung() {
    cued = true
    repeat(15) { transport.press(true); advance(10) }
    assertEquals(0, native.size)
    cued = false // the first fallback consumes the cue
    advance(170)
    assertEquals(List(15) { true }, native)
    assertEquals(null, transport.activePress)
    advance(5000)
    assertEquals(15, native.size)
  }

  @Test fun anAcceptedPressDoesNotGiveItsWaitingNeighborAnotherFullTimeout() {
    transport.press(true)
    advance(50)
    transport.press(false)
    advance(1000)
    transport.answered()
    advance(199)
    assertEquals(listOf(true, false), sent)
    assertEquals(emptyList<Boolean>(), native)
    val late = transport.activePress!!
    advance(1)
    assertEquals(listOf(false), native)
    assertEquals(false, transport.accepts(late))
  }

  @Test fun oldTimeoutCannotConsumeTheFollowingPress() {
    transport.press(true); advance(1000); transport.answered(); advance(0)
    transport.press(false); advance(200)
    assertEquals(emptyList<Boolean>(), native)
    advance(1000)
    assertEquals(listOf(false), native)
  }

  @Test fun aPageThatSleepsIsNotSentTheRestOfThePresses() {
    transport.press(true); transport.press(false); live = false
    advance(2000)
    assertEquals(listOf(true), sent)
    assertEquals(listOf(true, false), native)
  }

  @Test fun clearInvalidatesTimersAndDropsQueuedPresses() {
    transport.press(true); transport.press(false); transport.clear(); advance(5000)
    assertEquals(emptyList<Boolean>(), native)
    assertEquals(listOf(true), sent)
  }
  @Test fun uncuedMixedBurstDoesNotWaitForTheSinglePressTimeout() {
    val presses = List(18) { it % 4 != 3 }
    presses.forEach { transport.press(it); advance(10) }
    advance(170)
    assertEquals(presses, native)
    assertEquals(presses, sent)
    transport.press(false)
    advance(250)
    assertEquals(presses, native)
    transport.answered()
    advance(2000)
    assertEquals(presses, native)
  }
}
