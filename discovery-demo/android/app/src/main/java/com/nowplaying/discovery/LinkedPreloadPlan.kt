package com.nowplaying.discovery

import org.json.JSONObject

/** A server match is available for native playback, but is not a local download. */
internal fun MediaHub.Song.heldForPlayback(cachedSource: (String) -> String?): Boolean =
  (ready && source != null) || cachedSource(id) != null

/** The queue may still have a provider alias, or only the car's track key. */
internal fun MediaHub.Song.deckSource(linked: String?): String? =
  if (ready && source != null) source else linked ?: source

internal const val NEXT_TRACKS = 50

/** The server selects the same recordings for every linked player, including
 * missing ones. Disk jobs can cover a larger configured target. Keep at most
 * 51 compressed starts in RAM, independent of the account's library size. */
internal data class LinkedWindow(
  val current: String?, val keys: List<String>, val queueRev: Long, val orderVersion: Long,
) {
  fun project(
    now: String, staged: Boolean, requiredNext: String?, songs: List<MediaHub.Song>,
  ): List<MediaHub.Song>? {
    val ids = if (current != null) listOf(current) + keys else keys
    if (ids.isEmpty()) return if (staged) emptyList() else null
    if ((current == null && !staged) || now != ids.first()) return null
    if (requiredNext != null && requiredNext != ids.getOrNull(1)) return null
    val byKey = songs.associateBy { it.id }
    // A sync is allowed to nominate existing rows, never to inject a song
    // or a URL before the corresponding authenticated queue arrives.
    return ids.map { byKey[it] ?: return null }
  }

  companion object {
    fun read(json: JSONObject?): LinkedWindow? {
      if (json == null || !json.has("current")) return null
      val current = if (json.isNull("current")) null else
        (json.opt("current") as? String)?.takeIf(HubPoint::safeKey) ?: return null
      val raw = json.optJSONArray("keys") ?: return null
      val target = json.optInt("target",-1)
      val revision = json.optLong("queueRev",-1)
      val order = json.optLong("orderVersion",-1)
      if (revision < 0 || order < 0 || target !in 0..10_000 ||
          target != raw.length() + (if (current == null) 0 else 1)) return null
      val keys = linkedSetOf<String>()
      val limit = NEXT_TRACKS + if (current == null) 1 else 0
      for (i in 0 until minOf(limit, raw.length())) {
        val key = (raw.opt(i) as? String)?.takeIf(HubPoint::safeKey) ?: return null
        if (key == current || !keys.add(key)) return null
      }
      // Docker readiness is deliberately absent. Only the decoder can
      // establish that any of these songs can start here.
      return LinkedWindow(current,keys.toList(),revision,order)
    }
  }
}

/** Main-thread, per-pairing admission for speculative work only. A new cue
 * must not retry a bad current URL or requeue a track moving from next to now.
 * User-initiated play and corrected URLs never wait for this cooldown. */
internal class LinkedPreloadPlan {
  data class Work(val urls: List<String>, val prefixes: List<String>, val keys: List<String>)

  private val submitted = LinkedHashMap<String, Long>()
  private val warmed = mutableMapOf<String,Long>()
  private var lastKeys = emptyList<String>()
  private var lastIdle = false
  private var renewKeysAt = 0L

  fun window(
    now: Long, current: MediaHub.Song?, next: List<MediaHub.Song>,
    cachedSource: (String) -> String?,
  ): Work? = window(now, current, next, cachedSource, idle = false)

  fun window(
    now: Long, current: MediaHub.Song?, next: List<MediaHub.Song>,
    cachedSource: (String) -> String?, idle: Boolean,
    canWarm: Boolean = true, canSubmit: Boolean = true,
    orderedDiscover: Boolean = false,
    spare: String? = null,
  ): Work? {
    if (current == null) { warmed.clear(); retries.clear(); lastKeys = emptyList(); return null }
    val rows = next.asSequence().filterNot { it.id == current.id }.distinctBy { it.id }
      .take(NEXT_TRACKS).toList()
    // A later cache hit must never fill a hole in the requested window.
    val held = linkedSetOf<String>()
    if (idle && !(current.ready && current.source != null)) cachedSource(current.id)?.let(held::add)
    for (row in rows) {
      if (!row.ready || row.source == null) cachedSource(row.id)?.let(held::add)
    }
    warmed.keys.retainAll(held)
    retries.keys.retainAll(held)
    // Re-sample the playhead between small batches, even on a slow connection.
    val prefixes = if (!canWarm) emptyList() else held.filter { it != spare && (warmed[it] ?: 0L) <= now }.take(2)
    for (url in prefixes) warmed[url] = now + COOLDOWN
    val missing = if (!canSubmit) emptyList() else (listOf(current) + rows)
      .filterNot { it.heldForPlayback(cachedSource) }
    // A catalog row can have no URL until Docker resolves it. Send only
    // public queue keys, even when this is the only work in the window.
    // A provider URL in a restored queue says nothing about whether Docker
    // still holds it. Paused ordered queues never submit direct URL jobs.
    val keys = missing.filter { (orderedDiscover || it.source.isNullOrBlank()) && HubPoint.safeKey(it.id) }.map { it.id }
    val priority = if (idle == lastIdle && keys == lastKeys && now < renewKeysAt) emptyList() else keys
    if (canSubmit && (priority.isNotEmpty() || keys.isEmpty())) {
      lastIdle = idle
      lastKeys = keys
      renewKeysAt = now + 20_000L
    }
    val urls = if (idle) emptyList() else missing.mapNotNull { it.source }.distinct()
      .filter { url -> url !in held && (submitted[url] ?: 0L) <= now && hubPublicPage.matches(url) }
    for (url in urls) {
      submitted.remove(url)
      submitted[url] = now + COOLDOWN
      if (submitted.size > 256) submitted.remove(submitted.keys.first())
    }
    return if (urls.isEmpty() && prefixes.isEmpty() && priority.isEmpty()) null else Work(urls, prefixes, priority)
  }

  // The scheduling timestamp is not proof of a successful read. Give
  // other rows their turn before retrying missing ranges, with a short
  // bounded backoff for isolated network failures.
  private val retries = mutableMapOf<String, Int>()
  fun warmResult(now: Long, requested: List<String>, present: Set<String>) {
    for (url in requested) {
      if (url !in warmed || url in present) {
        retries.remove(url)
        continue
      }
      val attempt = retries[url] ?: 0
      if (attempt < 2) {
        warmed[url] = now + if (attempt == 0) 5_000L else 15_000L
        retries[url] = attempt + 1
      }
    }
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
