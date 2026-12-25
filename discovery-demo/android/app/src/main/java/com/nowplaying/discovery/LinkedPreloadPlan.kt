package com.nowplaying.discovery

/** A server match is available for native playback, but is not a local download. */
internal fun MediaHub.Song.heldForPlayback(cachedSource: (String) -> String?): Boolean =
  (ready && source != null) || cachedSource(id) != null

/** Main-thread, per-pairing admission for speculative work only. A new cue
 * must not retry a bad current URL or requeue a track moving from next to now.
 * User-initiated play and corrected URLs never wait for this cooldown. */
internal class LinkedPreloadPlan {
  data class Work(val urls: List<String>, val warm: String?)

  private val submitted = LinkedHashMap<String, Long>()
  private var lastWarm: String? = null
  private var warmAt = 0L

  fun take(
    now: Long, current: MediaHub.Song?, next: MediaHub.Song?,
    cachedSource: (String) -> String?,
  ): Work? {
    if (current == null) { lastWarm = null; return null }
    val target = next?.takeUnless { it.ready && it.source != null }?.let { cachedSource(it.id) }
    val warm = target?.takeIf { it != lastWarm || now - warmAt >= COOLDOWN }
    lastWarm = target
    if (warm != null) warmAt = now
    val urls = listOfNotNull(current, next)
      .filterNot { it.heldForPlayback(cachedSource) }
      .mapNotNull { it.source }.distinct()
      .filter { url -> (submitted[url] ?: 0L) <= now && Downloads.urlAllowed(url) }
    for (url in urls) {
      submitted.remove(url)
      submitted[url] = now + COOLDOWN
      if (submitted.size > 256) submitted.remove(submitted.keys.first())
    }
    return if (urls.isEmpty() && warm == null) null else Work(urls, warm)
  }

  private companion object { const val COOLDOWN = 90_000L }
}
