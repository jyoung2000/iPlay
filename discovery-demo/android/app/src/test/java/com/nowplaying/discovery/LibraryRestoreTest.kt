package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * RESTORE-OFF-MAIN-001 (audit item 10): decoding and validating the saved library reads several preference
 * records and converts the songs and playlists, so it runs on a worker, never the main looper. The decoded
 * snapshot is committed on the main thread only while the live library's revision still matches: a page
 * push that landed during the read is newer, and the stale snapshot is dropped rather than clobbering it.
 */
class LibraryRestoreTest {
  private fun worker() = Executors.newSingleThreadExecutor { r -> Thread(r, "worker") }
  private fun main() = Executors.newSingleThreadExecutor { r -> Thread(r, "main") }

  /** Waits until every task already queued on [e] has run. */
  private fun flush(e: Executor) {
    val done = CountDownLatch(1)
    e.execute { done.countDown() }
    assertTrue("the executor drained", done.await(5, TimeUnit.SECONDS))
  }

  @Test fun theSnapshotIsDecodedOnTheWorkerAndCommittedOnTheMainThread() {
    val w = worker(); val m = main()
    try {
      val decodedOn = AtomicReference<String>()
      val committedOn = AtomicReference<String>()
      val committed = AtomicReference<String>()
      val future = LibraryRestore.run(w, m, { 0L }, {
        decodedOn.set(Thread.currentThread().name); "library"
      }) { committedOn.set(Thread.currentThread().name); committed.set(it) }
      future.get(5, TimeUnit.SECONDS)
      flush(m)
      assertEquals("worker", decodedOn.get())
      assertEquals("main", committedOn.get())
      assertEquals("library", committed.get())
    } finally { w.shutdown(); m.shutdown() }
  }

  @Test fun aPagePushDuringTheReadDropsTheStaleSnapshot() {
    val w = worker(); val m = main()
    try {
      val revision = AtomicLong(3)
      val decoding = CountDownLatch(1)
      val release = CountDownLatch(1)
      val committed = AtomicReference<String>()
      val future = LibraryRestore.run(w, m, { revision.get() }, {
        decoding.countDown(); release.await(5, TimeUnit.SECONDS); "stale"
      }) { committed.set(it) }
      assertTrue("the decode started", decoding.await(5, TimeUnit.SECONDS))
      revision.incrementAndGet() // the page pushes a newer library while the read runs
      release.countDown()
      future.get(5, TimeUnit.SECONDS)
      flush(m)
      assertNull("the newer library wins; the stale snapshot is never committed", committed.get())
    } finally { w.shutdown(); m.shutdown() }
  }

  @Test fun anUnchangedRevisionCommitsWhateverTheReadProduced() {
    val w = worker(); val m = main()
    try {
      val revision = AtomicLong(7)
      val committed = AtomicReference<String>()
      val future = LibraryRestore.run(w, m, { revision.get() }, { "saved" }) { committed.set(it) }
      future.get(5, TimeUnit.SECONDS)
      flush(m)
      assertEquals("saved", committed.get())
    } finally { w.shutdown(); m.shutdown() }
  }

  @Test fun anEmptyDecodeCommitsNothing() {
    val w = worker(); val m = main()
    try {
      val committed = AtomicReference<String>()
      val future = LibraryRestore.run<String>(w, m, { 0L }, { null }) { committed.set(it) }
      future.get(5, TimeUnit.SECONDS)
      flush(m)
      assertNull(committed.get())
    } finally { w.shutdown(); m.shutdown() }
  }

  @Test fun aFailedDecodeIsSwallowedAndCommitsNothing() {
    val w = worker(); val m = main()
    try {
      val committed = AtomicReference<String>()
      val future = LibraryRestore.run<String>(w, m, { 0L }, { throw IllegalStateException("bad JSON") }) { committed.set(it) }
      future.get(5, TimeUnit.SECONDS) // the failure stays on the worker; nothing is thrown to the caller
      flush(m)
      assertNull(committed.get())
    } finally { w.shutdown(); m.shutdown() }
  }
}
