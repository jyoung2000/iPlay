package com.nowplaying.discovery

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** Count an audible start once, including a replay but excluding buffering and pause/resume. */
internal class AudibleStarts {
  private var last: String? = null
  fun observe(key: String?, audible: Boolean, ended: Boolean): Boolean {
    if (ended || key == null) { last = null; return false }
    if (!audible || key == last) return false
    last = key
    return true
  }
}

/** Append and clear on the same writer. The settings read also runs off the main thread. */
internal object ListeningHistory {
  @Volatile var onChanged: (() -> Unit)? = null
  private const val LIMIT = 5000
  private const val WEEK = 7L * 86400000
  private fun prefs(context: Context) = context.getSharedPreferences("jplay-listening", Context.MODE_PRIVATE)
  private fun read(context: Context) = runCatching {
    JSONArray(prefs(context).getString("plays", "[]"))
  }.getOrElse { JSONArray() }

  fun append(context: Context, song: MediaHub.Song) {
    val now = System.currentTimeMillis()
    val app = context.applicationContext
    NativeLibraryState.writer.execute {
      val entry = JSONObject().put("at", now).put("title", song.title.take(240)).put("artist", song.artist.take(240)).put("id", song.id.take(256))
      val prior = read(app)
      val rows = JSONArray().put(entry)
      for (i in 0 until minOf(prior.length(), LIMIT - 1)) {
        val row = prior.optJSONObject(i) ?: continue
        if (i < 499 || row.optLong("at") >= now - WEEK) rows.put(row)
      }
      prefs(app).edit().putString("plays", rows.toString()).apply()
      onChanged?.invoke()
    }
  }

  fun list(context: Context, clear: Boolean): JSONObject = NativeLibraryState.writer.submit<JSONObject> {
    if (clear) {
      prefs(context).edit().clear().apply()
      onChanged?.invoke()
    }
    JSONObject().put("plays", read(context))
  }.get()
}
