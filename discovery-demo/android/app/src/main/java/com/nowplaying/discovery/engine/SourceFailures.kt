package com.nowplaying.discovery.engine

import com.nowplaying.discovery.FailReason
import org.json.JSONObject

/** An active source refusal, separate from a song failure: the shared resolver may replace the URL. */
class SourceFailures {
  private var sequence = 0L
  private var current: JSONObject? = null
  fun clear() { current = null }
  fun report(id: String, url: String, reason: FailReason): Boolean {
    if (current?.optString("id") == id && current?.optString("url") == url) return false
    current = JSONObject().put("id", id).put("url", url).put("reason", reason.name.lowercase()).put("sequence", ++sequence)
    return true
  }
  fun forSong(id: String?, url: String?): JSONObject? = current?.takeIf { it.optString("id") == id && it.optString("url") == url }?.let { JSONObject(it.toString()) }
}
