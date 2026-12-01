package com.nowplaying.discovery

/** One slot is one yt-dlp process, so a phone takes fewer of them than a desktop. */
internal const val PARALLEL_MIN = 1
internal const val PARALLEL_MAX = 3
internal const val PARALLEL_DEFAULT = 1
/**
 * Songs the listener asked for now. Two, newest first, so a tap never waits behind the song they
 * just left, whose download is still running (DL-FAST-001; measured: a 5.4 s wait with one slot).
 */
internal const val FOREGROUND_SLOTS = 2
/** Enough threads for every lane at once; a fixed pool smaller than the lanes queues a tap behind them. */
internal const val DOWNLOAD_THREADS = PARALLEL_MAX + FOREGROUND_SLOTS

/** Fragment workers within ONE download, separate from the user-selected background job count. */
internal fun downloadFragmentParallelism(background: Boolean): Int = if (background) 1 else 4

/**
 * The cache-config `parallel` field: absent keeps the limit in force, anything that is not a whole
 * number in range is refused with a message instead of being quietly clamped to the nearest value.
 */
internal fun parsedParallel(raw: Any?, current: Int): Int {
  if (raw == null) return current
  val message = "parallel must be a whole number of background downloads between $PARALLEL_MIN and $PARALLEL_MAX."
  require(raw is Int) { message }
  require(raw in PARALLEL_MIN..PARALLEL_MAX) { message }
  return raw
}

/** Bounded process lanes. A running promotion keeps its original slot until it exits. */
internal class DownloadQueue(private val dispatch: (() -> Unit) -> Unit) {
  class Task(val key: String, background: Boolean, val action: () -> Unit) {
    @Volatile var background = background
    var dispatched = false
    @Volatile var cancelled = false
  }
  private val tasks = linkedMapOf<String, Task>()
  private var foreground = 0
  private var background = 0
  private var backgroundParallel = PARALLEL_DEFAULT

  @Synchronized fun parallel() = backgroundParallel

  /**
   * Lowering the limit never kills a download: the extra processes finish in their own time and no
   * new one starts until the running count is back under the limit. Raising it starts queued songs
   * at once rather than waiting for a current download to end.
   */
  @Synchronized fun setParallel(value: Int) {
    require(value in PARALLEL_MIN..PARALLEL_MAX) { "parallel must be a whole number of background downloads between $PARALLEL_MIN and $PARALLEL_MAX." }
    backgroundParallel = value
    pump()
  }

  @Synchronized fun submit(key: String, background: Boolean, action: () -> Unit): Task {
    tasks[key]?.let {
      if (!background) {
        it.background = false
        // A promotion/retap is a NEW listening request, even if this URL was prefetched long ago.
        // Foreground candidates are read newest-first; retain identity/action but refresh its order.
        // Running work keeps its original occupied lane until it really finishes.
        if (!it.dispatched) {
          tasks.remove(key)
          tasks[key] = it
        }
      }
      pump()
      return it
    }
    val task = Task(key, background, action)
    tasks[key] = task
    pump()
    return task
  }

  @Synchronized fun cancel(task: Task) {
    task.cancelled = true
    if (!task.dispatched) tasks.remove(task.key)
    pump()
  }

  private fun pump() {
    for (lane in listOf(false, true)) {
      // Background songs go in listening order; the listener's own taps newest first.
      val candidates = tasks.values.toList().let { if (lane) it else it.asReversed() }
      for (task in candidates) {
        // The limit is read per candidate, so a change mid-flight takes effect on this same pass.
        if (if (lane) background >= backgroundParallel else foreground >= FOREGROUND_SLOTS) break
        if (task.dispatched || task.cancelled || task.background != lane) continue
        task.dispatched = true
        if (lane) background++ else foreground++
        dispatch {
          try {
            if (!task.cancelled) task.action()
          } finally {
            synchronized(this) {
              tasks.remove(task.key)
              if (lane) background-- else foreground--
              pump()
            }
          }
        }
      }
    }
  }
}
