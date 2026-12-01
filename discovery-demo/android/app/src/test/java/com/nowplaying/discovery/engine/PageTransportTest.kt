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
  private val transport = PageTransport(
    later = { delay, run -> timers[time + delay to order++] = run },
    pageLive = { live }, send = { sent.add(it) }, fallback = { native.add(it) },
  )
  private fun advance(ms: Long) {
    val end = time + ms
    while (timers.isNotEmpty() && timers.firstKey().first <= end) {
      val key = timers.firstKey(); time = key.first; timers.remove(key)!!.invoke()
    }
    time = end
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

  @Test fun unansweredPressesEachFallBackExactlyOnce() {
    transport.press(true); transport.press(false); transport.press(true)
    advance(5000)
    assertEquals(listOf(true, false, true), native)
    assertEquals(listOf(true, false, true), sent)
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
}
