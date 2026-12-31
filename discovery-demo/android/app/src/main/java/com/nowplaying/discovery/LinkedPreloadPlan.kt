package com.nowplaying.discovery

/** A server match is available for native playback, but is not a local download. */
internal fun MediaHub.Song.heldForPlayback(cachedSource: (String) -> String?): Boolean =
  (ready && source != null) || cachedSource(id) != null

/** The queue may still have a provider alias, or only the car's track key. */
internal fun MediaHub.Song.deckSource(linked: String?): String? =
  if (ready && source != null) source else linked ?: source

internal const val NEXT_TRACKS = 10

/** Main-thread, per-pairing admission for speculative work only. A new cue
 * must not retry a bad current URL or requeue a track moving from next to now.
 * User-initiated play and corrected URLs never wait for this cooldown. */
internal class LinkedPreloadPlan {
  data class Work(val urls: List<String>, val prefixes: List<String>, val keys: List<String>)

  private val submitted = LinkedHashMap<String, Long>()
  private val warmed = mutableMapOf<String,Long>()
  private var lastKeys = emptyList<String>()
  private var renewKeysAt = 0L

  fun window(
    now: Long, current: MediaHub.Song?, next: List<MediaHub.Song>,
    cachedSource: (String) -> String?,
  ): Work? = window(now, current, next, cachedSource, idle = false)

  fun window(
    now: Long, current: MediaHub.Song?, next: List<MediaHub.Song>,
    cachedSource: (String) -> String?, idle: Boolean,
    canWarm: Boolean = true, canSubmit: Boolean = true,
  ): Work? {
    if (current == null) { warmed.clear(); lastKeys = emptyList(); return null }
    val ahead = next.filterNot { it.id == current.id }.distinctBy { it.id }.take(NEXT_TRACKS)
    val candidates = if (idle) listOf(current) + ahead else ahead
    val held = candidates.filterNot { it.ready && it.source != null }.mapNotNull { cachedSource(it.id) }.toSet()
    warmed.keys.retainAll(held)
    // Re-sample the playhead between small batches, even on a slow connection.
    val prefixes = if (!canWarm) emptyList() else held.filter { (warmed[it] ?: 0L) <= now }.take(2)
    for (url in prefixes) warmed[url] = now + COOLDOWN
    val missing = if (idle || !canSubmit) emptyList() else (listOf(current) + ahead)
      .filterNot { it.heldForPlayback(cachedSource) }
    // A catalog row can have no URL until Docker resolves it. Send only
    // public queue keys, even when this is the only work in the window.
    val keys = missing.filter { it.source.isNullOrBlank() && HubPoint.safeKey(it.id) }.map { it.id }
    val priority = if (keys == lastKeys && now < renewKeysAt) emptyList() else keys
    if (idle) lastKeys = emptyList()
    else if (canSubmit && (priority.isNotEmpty() || keys.isEmpty())) {
      lastKeys = keys
      renewKeysAt = now + 20_000L
    }
    val urls = missing.mapNotNull { it.source }.distinct()
      .filter { url -> url !in held && (submitted[url] ?: 0L) <= now && hubPublicPage.matches(url) }
    for (url in urls) {
      submitted.remove(url)
      submitted[url] = now + COOLDOWN
      if (submitted.size > 256) submitted.remove(submitted.keys.first())
    }
    return if (urls.isEmpty() && prefixes.isEmpty() && priority.isEmpty()) null else Work(urls, prefixes, priority)
  }

  // Docker admits only as many new jobs as its parallel setting allows.
  // It filters held and running jobs itself, so recheck the unconfirmed tail.
  fun admitted(now: Long, urls: List<String>, count: Int) {
    if (count !in 1 until urls.size) return
    for (url in urls.drop(count)) {
      submitted[url]?.let { submitted[url] = minOf(it, now + 5_000L) }
    }
  }

  private companion object { const val COOLDOWN = 90_000L }
}
