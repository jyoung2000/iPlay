package com.nowplaying.discovery.engine

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test

class SelectionOpensTest {
  @Test fun saturatedWorkersDropSkippedRequestsAndRunTheLastSelection() {
    val pool = SelectionOpens(2, "testOpen")
    val held = CountDownLatch(2)
    val release = CountDownLatch(1)
    val interrupted = CountDownLatch(1)
    val latest = CountDownLatch(1)
    val discarded = mutableListOf<Int>()
    val started = java.util.concurrent.CopyOnWriteArrayList<Int>()
    try {
      repeat(2) {
        pool.execute {
          held.countDown()
          while (release.count > 0) {
            try { release.await() } catch (_: InterruptedException) { interrupted.countDown() }
          }
        }
      }
      assertTrue(held.await(2, TimeUnit.SECONDS))
      for (id in 1..17) pool.execute(discard = { discarded.add(id) }) {
        started.add(id)
        latest.countDown()
      }
      assertTrue(interrupted.await(2, TimeUnit.SECONDS))
      assertEquals((1..16).toList(), discarded)
      release.countDown()
      assertTrue(latest.await(2, TimeUnit.SECONDS))
      assertEquals(listOf(17), started)
    } finally {
      release.countDown()
      pool.shutdownNow()
    }
  }
}
