package com.nowplaying.discovery.engine

/** The render-thread seek is asynchronous: a second Previous must not restart the stale clock twice. */
internal class PreviousPress {
  private var restarting: String? = null
  fun observe(key: String?, positionMs: Long) {
    if (key != restarting || positionMs <= 3000) restarting = null
  }
  fun restart(key: String?, positionMs: Long): Boolean {
    observe(key, positionMs)
    if (key == null || positionMs <= 3000 || restarting == key) return false
    restarting = key
    return true
  }
  fun clear() { restarting = null }
}
