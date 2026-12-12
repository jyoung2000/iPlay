package com.nowplaying.discovery

import org.json.JSONObject

/** RENDERER-GONE-001: the activity may be recreated, but a crash loop must end. */
class RendererRestarts {
  private var attempts = 0
  fun nextDelay(): Long? = if (attempts >= 3) null else 500L shl attempts++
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
