package com.nowplaying.discovery.engine

/** One page decision at a time. Metadata/list refreshes are not answers to a transport press.
 * Calls and timers belong to the player's looper; only an accepted change of song acknowledges it.
 */
internal class PageTransport(
  private val later: (Long, () -> Unit) -> Unit,
  private val pageLive: () -> Boolean,
  private val send: (Boolean) -> Unit,
  private val fallback: (Boolean) -> Unit,
) {
  private val waiting = ArrayDeque<Boolean>()
  private var serial = 0L
  private var active: Long? = null
  private var scheduled = false

  fun press(forward: Boolean) { waiting.addLast(forward); pump() }

  fun answered() {
    if (active == null) return
    active = null
    schedule()
  }

  fun clear() { waiting.clear(); active = null; ++serial }

  private fun schedule() {
    if (scheduled) return
    scheduled = true
    later(0) { scheduled = false; pump() }
  }

  private fun pump() {
    if (active != null || scheduled) return
    while (waiting.isNotEmpty()) {
      val forward = waiting.removeFirst()
      if (!pageLive()) { fallback(forward); continue }
      val token = ++serial
      active = token
      // Install the deadline before sending: a synchronous page answer is safe too.
      later(1200) {
        if (active == token) { active = null; fallback(forward); schedule() }
      }
      send(forward)
      return
    }
  }
}
