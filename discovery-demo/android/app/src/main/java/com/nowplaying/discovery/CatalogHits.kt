package com.nowplaying.discovery

import org.json.JSONArray

/** Remember only recent public catalog IDs in memory, never account or audio data. */
internal class CatalogHits(private val now: () -> Long) {
  private val seen = LinkedHashMap<String, Long>()
  private val videoId = Regex("[a-zA-Z0-9_-]{11}")
  @Synchronized fun remember(items: JSONArray) {
    val at = now()
    for (index in 0 until items.length()) {
      val id = items.optJSONObject(index)?.optString("id") ?: continue
      if (!id.matches(videoId)) continue
      seen.remove(id)
      seen[id] = at
      if (seen.size > 128) seen.remove(seen.keys.first())
    }
  }
  @Synchronized fun recent(id: String) = seen[id]?.let { now() - it in 0L until 600_000L } ?: false
}
