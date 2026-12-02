package com.nowplaying.discovery

import org.json.JSONArray
import org.json.JSONObject

/** PLAYLIST-PARITY-001: bounded bridge parts become visible only as one complete library. */
class PlaylistSnapshot {
  private var committed = 0L
  private var revision = 0L
  private var next = 0
  private var count = 0
  private val lists = LinkedHashMap<String, JSONObject>()

  fun accept(part: JSONObject): JSONArray? {
    val rev = part.optLong("revision", -1)
    val index = part.optInt("index", -1)
    val total = part.optInt("count", -1)
    val incoming = part.optJSONArray("playlists") ?: return null
    if (rev <= committed || total !in 1..4000 || index !in 0 until total || incoming.length() > NativeStateCodec.MAX_PLAYLISTS) return null
    if (index == 0) {
      if (rev < revision) return null
      revision = rev; next = 0; count = total; lists.clear()
    }
    if (rev != revision || index != next || total != count) return null
    for (i in 0 until incoming.length()) {
      val fragment = incoming.optJSONObject(i) ?: return abort()
      val id = fragment.optString("id").takeIf { it.isNotEmpty() && it.length <= NativeStateCodec.MAX_KEY } ?: return abort()
      val songs = fragment.optJSONArray("songs") ?: return abort()
      if (songs.length() > 500) return abort()
      val previous = lists[id]
      if (fragment.optBoolean("append", false)) {
        if (previous == null || previous.optString("title") != fragment.optString("title")) return abort()
        val held = previous.getJSONArray("songs")
        if (held.length() + songs.length() > 500) return abort()
        for (j in 0 until songs.length()) held.put(songs.get(j))
      } else {
        if (previous != null || lists.size >= NativeStateCodec.MAX_PLAYLISTS) return abort()
        lists[id] = JSONObject(fragment.toString()).apply { remove("append") }
      }
    }
    next++
    if (next != count) return null
    committed = rev
    return JSONArray(lists.values.toList()).also { lists.clear() }
  }

  private fun abort(): JSONArray? { next = -1; lists.clear(); return null }
}
