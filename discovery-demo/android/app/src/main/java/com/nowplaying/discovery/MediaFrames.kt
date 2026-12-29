package com.nowplaying.discovery

import org.json.JSONArray
import org.json.JSONObject

/** A delta replaces entire immutable JSON rows. Cache by object identity, not
 * id: even a single changed source or ready flag must be validated again.
 * The cache never retains a previous queue or rows unique to the library. */
internal class FrameRows<T : Any>(private val parse: (JSONObject) -> T?) {
  private var decoded = java.util.IdentityHashMap<JSONObject,T>()
  private var source: JSONArray? = null
  private var values: List<T> = emptyList()

  fun queue(a: JSONArray): List<T> {
    if (a === source) return values
    val next = java.util.IdentityHashMap<JSONObject,T>(a.length())
    val rows = ArrayList<T>(a.length())
    for (i in 0 until a.length()) {
      val raw = a.optJSONObject(i) ?: continue
      val song = decoded[raw] ?: parse(raw) ?: continue
      next[raw] = song
      rows.add(song)
    }
    source = a
    decoded = next
    values = rows
    return rows
  }

  fun library(a: JSONArray): List<T> = (0 until a.length()).mapNotNull { i ->
    a.optJSONObject(i)?.let { decoded[it] ?: parse(it) }
  }
}

/** One decoder per phone WebView. Deltas refer only to its last accepted frame,
 * never to the car or service queue. No database or user state survives a reload. */
internal class MediaFrames {
  private var revision = 0L
  private var rows: JSONArray? = null

  fun expand(frame: JSONObject): JSONObject? {
    val state = frame.optJSONObject("state") ?: return null
    val next = frame.optLong("rev", 0)
    if (next <= 0) return null
    val full = state.optJSONArray("queue")
    val queue = if (full != null) full else {
      val old = rows ?: return null
      if (frame.optLong("base", -1) != revision) return null
      val patch = frame.optJSONArray("patch")
      if (patch == null) old else {
        // Copy only references. A bad patch must not modify a prior published snapshot.
        val copy = JSONArray()
        for (i in 0 until old.length()) copy.put(old.get(i))
        for (i in 0 until patch.length()) {
          val change = patch.optJSONArray(i) ?: return null
          val at = change.optInt(0, -1)
          if (at !in 0 until old.length()) return null
          copy.put(at, change.optJSONObject(1) ?: return null)
        }
        copy
      }
    }
    val order = frame.optJSONArray("order")
    if (order != null) {
      val songs = JSONArray()
      for (i in 0 until order.length()) songs.put(queue.optJSONObject(order.optInt(i,-1)) ?: return null)
      frame.put("library", JSONObject().put("songs", songs))
    }
    state.put("queue", queue)
    rows = queue
    revision = next
    return frame
  }
}
