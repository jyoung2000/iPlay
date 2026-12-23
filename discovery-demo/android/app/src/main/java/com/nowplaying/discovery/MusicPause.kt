package com.nowplaying.discovery

/** The updater has its own connection. Suspend song transfers and catalog requests
 * in both WebViews without cancelling a search or consuming a download retry. */
internal class MusicPause {
  class Work(val interrupt: () -> Unit) {
    @Volatile var paused = false
      internal set
  }
  private val lock = Object()
  private val active = mutableSetOf<Work>()
  @Volatile var updating = false
    private set

  fun startUpdate() {
    val interrupted = synchronized(lock) {
      updating = true
      active.toList().onEach { it.paused = true }
    }
    interrupted.forEach { runCatching(it.interrupt) }
  }

  fun finishUpdate() = synchronized(lock) {
    updating = false
    lock.notifyAll()
  }

  fun begin(interrupt: () -> Unit): Work? = synchronized(lock) {
    if (updating) null else Work(interrupt).also { active.add(it) }
  }

  fun end(work: Work) = synchronized(lock) { active.remove(work) }

  fun awaitDownload(cancelled: () -> Boolean) = synchronized(lock) {
    while (updating && !cancelled()) lock.wait(250)
  }

  companion object { val shared = MusicPause() }
}
