package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class ReadyExtractorTest {
  private val music = "https://music.youtube.com/watch?v=QnkKrFKaqW4"
  private val video = "https://www.youtube.com/watch?v=fxU8dKWIZYM"

  private class Fake(val reply: String? = "ok", val retiring: CountDownLatch? = null) : Process() {
    val sent = mutableListOf<String>()
    val requested = CountDownLatch(1)
    val stopped = CountDownLatch(1)
    val input = PipedInputStream()
    val answer = PipedOutputStream(input)
    val output = object : ByteArrayOutputStream() {
      override fun flush() {
        sent += toString("UTF-8")
        reset()
        requested.countDown()
        if (reply != null) { answer.write((reply + "\n").toByteArray()); answer.flush() }
      }
    }
    override fun getErrorStream() = ByteArrayInputStream(byteArrayOf())
    override fun getInputStream() = input
    override fun getOutputStream() = output
    override fun destroy() {
      answer.close()
      stopped.countDown()
      retiring?.await(3, TimeUnit.SECONDS)
    }
    override fun waitFor(): Int { stopped.await(); return 0 }
    override fun exitValue(): Int = if (stopped.count == 0L) 0 else throw IllegalThreadStateException()
  }

  @Test fun primingIsOfflineAndOnlyCanonicalWatchUrlsAreSent() {
    val proc = Fake("limited")
    var starts = 0
    val runner = ReadyExtractor { starts++; proc }
    runner.prime()
    assertTrue(proc.sent.isEmpty())
    for (bad in listOf(music + "&cookie=x", video + "\n" + video, "file:///data", "https://example.com"))
      assertNull(runner.lookup(bad))
    assertEquals("limited", runner.lookup(music))
    assertEquals("limited", runner.lookup(video))
    assertEquals(listOf(music + "\n",video + "\n"), proc.sent)
    assertEquals(1, starts)
    runner.close()
    assertFalse(proc.isAlive)
  }

  @Test fun aBusyWorkerDoesNotQueueAnotherTapAndDeadlineReleasesIt() {
    val stuck = Fake(null)
    val runner = ReadyExtractor(timeoutMs = 400) { stuck }
    val lookup = CompletableFuture.supplyAsync { runner.lookup(music) }
    assertTrue(stuck.requested.await(2, TimeUnit.SECONDS))
    assertNull(runner.lookup(video))
    assertEquals("timeout", lookup.get(3, TimeUnit.SECONDS))
    assertFalse(stuck.isAlive)
    assertEquals(listOf(music + "\n"), stuck.sent)
  }

  @Test fun retiringAnIdleWorkerDoesNotRejectANewLookup() {
    val release = CountDownLatch(1)
    val first = Fake(retiring = release)
    var starts = 0
    val runner = ReadyExtractor(idleMs = 100) { if (++starts == 1) first else Fake() }
    try {
      runner.prime()
      assertTrue(first.stopped.await(3, TimeUnit.SECONDS))
      assertEquals("ok", runner.lookup(video))
      assertEquals(2, starts)
    } finally {
      release.countDown()
      runner.close()
    }
  }

  @Test fun idleExpiryAndArchiveReplacementStartCleanWorkers() {
    val children = mutableListOf<Fake>()
    val runner = ReadyExtractor(idleMs = 100) { Fake().also(children::add) }
    runner.prime()
    assertTrue(children.single().stopped.await(3, TimeUnit.SECONDS))
    assertEquals("ok", runner.lookup(video))
    runner.close()
    assertEquals("ok", runner.lookup(music))
    assertEquals(3, children.size)
    runner.close()
    assertTrue(children.none { it.isAlive })
    assertNull(ReadyExtractor { error("missing") }.lookup(video))
  }
}
