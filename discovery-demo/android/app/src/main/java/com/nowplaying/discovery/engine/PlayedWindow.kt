package com.nowplaying.discovery.engine

/**
 * SHUFFLE-WINDOW-001 (owner, 2026-12-09): "Once a song has played by shuffle ensure that song can't be played again
 * for atleast 20-30 minutes, even if the app is closed or restarted or on android auto."
 *
 * Twenty-five minutes, the middle of the range the owner named. Only a song made current while shuffle is on is
 * written here, and only shuffle reads it: an album or a saved playlist keeps its own order.
 *
 * It exists because the queue's own guard is a round, and a round ends — as soon as every song has played, the round
 * resets and a short queue starts repeating within minutes. This ledger is wall-clock time, and [EnginePlayer] saves
 * it with the queue state, so a closed app, a restart and Android Auto all consult the same record.
 */
class PlayedWindow(
  private val windowMs: Long = WINDOW_MS,
  private val now: () -> Long = System::currentTimeMillis,
) {
  /** Insertion order, oldest first, so [trim] drops the least recent and [snapshot] is stable. */
  private val at = LinkedHashMap<String, Long>()

  /** When [identity] last played under shuffle, or null if it never did (or has aged out). */
  fun lastAt(identity: String): Long? = at[identity]

  /** Whether [identity] played under shuffle inside the window. */
  fun blocked(identity: String): Boolean {
    val whenPlayed = at[identity] ?: return false
    return now() - whenPlayed < windowMs
  }

  /** Records that [identity] just became current under shuffle. */
  fun mark(identity: String) {
    if (identity.isEmpty()) return
    at.remove(identity)
    at[identity] = now()
    trim()
  }

  /** Everything still inside the window, newest last, for saving. */
  fun snapshot(): Map<String, Long> {
    prune()
    return LinkedHashMap(at)
  }

  fun restore(saved: Map<String, Long>) {
    at.clear()
    at.putAll(saved)
    trim()
  }

  fun clear() = at.clear()

  /** Forgets entries whose window has passed; called before every read that leaves this object. */
  private fun prune() {
    val until = now() - windowMs
    at.keys.removeAll { (at[it] ?: Long.MIN_VALUE) <= until }
  }

  private fun trim() {
    prune()
    while (at.size > MAX_ENTRIES) at.remove(at.keys.first())
  }

  companion object {
    /** Owner, 2026-12-09: "atleast 20-30 minutes" — the middle of that range. */
    const val WINDOW_MS = 25 * 60 * 1000L

    /** A bound on the save: a listener cannot play more than this inside twenty-five minutes. */
    const val MAX_ENTRIES = 500
  }
}
