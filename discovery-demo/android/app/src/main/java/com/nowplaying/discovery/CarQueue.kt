package com.nowplaying.discovery

/**
 * AUTO-QUEUE-001 (owner, 2026-11-17): what a single song the car chose does to the now-playing
 * queue. A search-result single or song browse leaf plays at the FRONT of the current queue and
 * keeps the rest of the queue after it; a song already in the queue plays in place. Albums and
 * saved playlists carry collection-scoped ids and are left to the surrounding-list path, which
 * replaces the whole queue with the collection. Pure Kotlin so the rules run under JVM tests.
 */
object CarQueue {
  /** Explicit requests have priority over the next random or preloaded song.
   * Keep only the unplayed suffix when the current song advances. */
  class Requests {
    private val sequence = mutableListOf<String>()
    fun clear() = sequence.clear()
    fun next(current: String?, ids: Set<String>): String? {
      val at = sequence.indexOf(current)
      if (at < 0) { clear(); return null }
      repeat(at) { sequence.removeAt(0) }
      sequence.removeAll { it !in ids }
      return sequence.getOrNull(1)
    }
    fun after(current: String?, selected: String, ids: Set<String>): String? {
      if (current == null) { clear(); sequence.add(selected); return null }
      next(current, ids)
      if (sequence.isEmpty()) sequence.add(current)
      if (selected in sequence) return selected
      val tail = sequence.last()
      sequence.add(selected)
      return tail
    }
  }
  /** A plan for the timeline: the list to play and the index of the chosen song in it. */
  class Plan<T>(val items: List<T>, val index: Int)

  /** Ids that carry their own collection: saved playlist/album tracks and car-search album songs. */
  fun collectionScoped(mediaId: String): Boolean =
    mediaId.startsWith("calbum/") || Regex("^playlist/([^/]+)/track/([^/]+)$").matches(mediaId)

  /** Radio stations and the live radio pseudo-entry never belong in a song queue. */
  private fun radioId(id: String): Boolean = id.startsWith("radio/") || id.startsWith("radio:")

  /**
   * The queue a car-chosen single plays in. Null means no plan — the caller restores the song's
   * surrounding list instead (CAR-SKIP-001): collection-scoped or radio ids, and an empty queue.
   */
  /**
   * CAR-PICK-IN-PLACE-001 (owner, 2026-12-17): "queue on android auto sometimes deletes songs or gets stuck when
   * selecting and playing a song from queue". A tap on a row of the car's queue list arrives as setMediaItems with a
   * list built from the PUBLISHED timeline, which under shuffle is only the song playing and the songs still to come
   * (AA-SHUFFLE-ONCE-001). Replacing the engine's queue with that list deleted every song already played; a played
   * song tapped from the list (the list shows the whole queue) was not in it, so it went to the front of a queue
   * that had just lost its history; and a song the library could not resolve dropped out, so the first row played
   * instead, or nothing did.
   *
   * A request whose songs are all already in the queue, the chosen one included, is a PICK: the queue stays exactly
   * as it is and the chosen song is selected in place. Returns the chosen song's index in the queue, or null when
   * the request brings a song the queue does not hold (a new list, or a found single: planFor's business).
   */
  fun pickInPlace(chosenId: String?, queueIds: List<String>, requestedIds: List<String>): Int? {
    if (chosenId == null || queueIds.isEmpty() || requestedIds.isEmpty()) return null
    val at = queueIds.indexOf(chosenId)
    if (at < 0) return null
    val held = queueIds.toHashSet()
    return if (requestedIds.all { it in held }) at else null
  }

  fun <T> planFor(chosen: T, queue: List<T>, idOf: (T) -> String): Plan<T>? {
    val id = idOf(chosen)
    if (collectionScoped(id) || radioId(id)) return null
    val kept = queue.filterNot { radioId(idOf(it)) }
    if (kept.isEmpty()) return null
    val at = kept.indexOfFirst { idOf(it) == id }
    if (at >= 0) return Plan(kept, at)
    return Plan(listOf(chosen) + kept, 0)
  }
}
