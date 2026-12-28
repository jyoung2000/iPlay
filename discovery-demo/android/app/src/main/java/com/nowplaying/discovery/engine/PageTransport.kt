package com.nowplaying.discovery.engine

/** One page decision at a time. Metadata/list refreshes are not answers to a transport press.
 * Calls and timers belong to the player's looper; only an accepted change of song acknowledges it.
 */
internal class PageTransport(
  private val later: (Long, () -> Unit) -> Unit,
  private val pageLive: () -> Boolean,
  private val send: (Boolean) -> Unit,
  private val fallback: (Boolean) -> Unit,
  private val cuedNext: () -> Boolean = { false },
  private val now: () -> Long = android.os.SystemClock::elapsedRealtime,
) {
  private data class Press(val forward: Boolean, val deadline: Long)
  private val waiting = ArrayDeque<Press>()
  private var serial = 0L
  private var active: Long? = null
  private var activeForward = true
  private var scheduled = false

  fun press(forward: Boolean) {
    // Keep the short deadline for the whole cued burst, even if handling
    // its first press consumes the spare deck before the others are sent.
    val budget = if (forward && cuedNext()) 180L else 1200L
    waiting.addLast(Press(forward, now() + budget))
    pump()
  }

  fun answered() {
    if (active == null) return
    active = null
    schedule()
  }

  fun clear() { waiting.clear(); active = null; ++serial }

  /** AA-SHUFFLE-NO-REPEAT-001: the token of the press the page is being asked to answer now, sent with the command. */
  val activePress: Long? get() = active

  /**
   * AA-SHUFFLE-NO-REPEAT-001 (phone, 2026-12-04): a page load that answers press [press] counts only while that press
   * still waits for the page. A sleeping page answered seconds after the queue had already moved on (the fallback),
   * and its choice — the song the queue had just played — was played again. A load without a token (a tap) counts.
   */
  fun accepts(press: Long?): Boolean = press == null || press == active

  /** Whether press [press] (still waiting) asked for the next song, not the previous one. */
  fun isForward(press: Long): Boolean = press == active && activeForward

  /**
   * AA-SHUFFLE-NO-REPEAT-001: the page answered press [press] in time but from an out-of-date view (its choice has
   * already played). The queue answers it instead, now, rather than after the deadline.
   */
  fun refuse(press: Long) {
    if (press != active) return
    active = null
    fallback(activeForward)
    schedule()
  }

  private fun schedule() {
    if (scheduled) return
    scheduled = true
    later(0) { scheduled = false; pump() }
  }

  private fun pump() {
    if (active != null || scheduled) return
    while (waiting.isNotEmpty()) {
      val (forward, deadline) = waiting.removeFirst()
      if (!pageLive()) { fallback(forward); continue }
      // A live page still receives each command. Once its budget has run
      // out, fall back on the next looper turn and reject any late echo.
      val remaining = (deadline - now()).coerceAtLeast(0L)
      val token = ++serial
      active = token
      activeForward = forward
      // Install the deadline before sending: a synchronous page answer is safe too.
      later(remaining) {
        if (active == token) { active = null; fallback(forward); schedule() }
      }
      send(forward)
      return
    }
  }
}
