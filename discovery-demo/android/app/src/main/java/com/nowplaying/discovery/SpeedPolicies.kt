package com.nowplaying.discovery

import org.json.JSONObject

/**
 * Python reopens the extractor zip as it imports modules. A replacement
 * during a run can mix offsets from two versions. Reads stay concurrent,
 * including a new Play while an update waits for an idle moment.
 */
internal object ExtractorAccess {
  private val lock = java.util.concurrent.locks.ReentrantReadWriteLock()

  fun <T> run(block: () -> T): T {
    val read = lock.readLock()
    // An untimed tryLock can join active readers ahead of a queued update.
    if (!read.tryLock()) read.lock()
    return try { block() } finally { read.unlock() }
  }

  fun <T> update(block: (beforeInstall: () -> Unit) -> T): T {
    val write = lock.writeLock()
    try {
      return block {
        if (!lock.isWriteLockedByCurrentThread) {
          check(write.tryLock(45, java.util.concurrent.TimeUnit.SECONDS)) { "Extractor is busy" }
        }
      }
    } finally {
      if (lock.isWriteLockedByCurrentThread) write.unlock()
    }
  }
}

/** RENDERER-GONE-001: the activity may be recreated, but a crash loop must end. */
class RendererRestarts(private val now: () -> Long = { System.nanoTime() / 1_000_000 }) {
  private var attempts = 0
  private var lastCrash = 0L

  // Only consecutive crashes signal a boot loop. Android is free to reclaim
  // the shared renderer while native audio is still running in the service.
  fun nextDelay(crashed: Boolean = true): Long? {
    if (!crashed) return 500L
    val at = now()
    if (at - lastCrash >= 30_000L) reset()
    lastCrash = at
    return if (attempts >= 3) null else 500L shl attempts++
  }

  fun reset() { attempts = 0 }
}

/** JOBS-TRIM-001: completion order can differ from the order the requests arrived in. */
class JobHistory {
  private val ended = LinkedHashMap<String, Long>()
  @Synchronized fun finish(id: String, now: Long): List<String> {
    ended[id] = now
    if (ended.size <= 50) return emptyList()
    val oldest = ended.keys.first()
    ended.remove(oldest)
    return listOf(oldest)
  }
  @Synchronized fun forget(id: String) { ended.remove(id) }
  @Synchronized fun recent(id: String, now: Long): Boolean = ended[id]?.let { now - it <= 10000 } ?: true
}

/** ANDROID-MAIN-001: never apply a late position from another song or an older session. */
internal fun mergePosition(saved: JSONObject, id: String, position: JSONObject?): JSONObject {
  if (position != null && id.isNotEmpty() && id == position.optString("id") &&
      position.optLong("savedAt") > saved.optLong("savedAt") && position.optLong("positionMs", -1) >= 0) {
    saved.put("positionMs", position.getLong("positionMs")).put("savedAt", position.getLong("savedAt"))
  }
  return saved
}
