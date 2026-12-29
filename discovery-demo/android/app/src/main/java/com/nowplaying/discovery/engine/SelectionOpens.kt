package com.nowplaying.discovery.engine

import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Only decoder opens are replaceable. Queue presses have already been applied on the player looper. */
internal class SelectionOpens(size: Int, name: String) {
  private val running = linkedSetOf<Thread>()
  private class Open(val discard: () -> Unit, val start: () -> Unit) : Runnable {
    override fun run() = start()
  }
  private val pool = ThreadPoolExecutor(size, size, 0, TimeUnit.MILLISECONDS,
    ArrayBlockingQueue(1), java.util.concurrent.ThreadFactory { r -> Thread(r, name).apply { isDaemon = true } })

  val busy get() = pool.activeCount >= pool.maximumPoolSize

  // Submissions and shutdown are serialized by the player looper. Interrupt only an open
  // still running under this lock, never the next task that happens to reuse its thread.
  fun execute(discard: () -> Unit = {}, start: () -> Unit) {
    (pool.queue.poll() as? Open)?.discard?.invoke()
    synchronized(running) {
      if (running.size == pool.maximumPoolSize) running.forEach { it.interrupt() }
    }
    pool.execute(Open(discard) {
      val worker = Thread.currentThread()
      synchronized(running) { running.add(worker) }
      try { start() } finally { synchronized(running) { running.remove(worker) } }
    })
  }

  fun shutdownNow() {
    pool.shutdownNow().forEach { (it as Open).discard() }
  }
}
