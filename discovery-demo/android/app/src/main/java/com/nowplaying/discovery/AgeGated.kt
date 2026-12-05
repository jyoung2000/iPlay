package com.nowplaying.discovery

import android.content.Context
import java.net.URI

/**
 * YT-SIGNIN-FAST-001 (owner, 2026-12-05: "When youtube cookies/ api is loaded explicit songs should load just as fast as
 * non explicit ones"). The YouTube videos known to be age-gated, by video id, remembered across restarts.
 *
 * yt-dlp's fast client (visionOS, no JavaScript challenge) cannot carry a sign-in (yt-dlp marks it without cookie
 * support), so a gated song used to spend a whole refused fast attempt (measured 3.4 s on the PC) before the signed-in
 * one. Signed in, a video known to be gated goes straight to the signed-in attempt, so it costs what any other song
 * costs. Being gated is a property of the video, so this survives a new or removed sign-in.
 */
class AgeGatedSet(private val max: Int = 500) {
  private val ids = LinkedHashSet<String>()

  @Synchronized fun has(id: String): Boolean = id in ids
  /** True when [id] is new (worth saving). */
  @Synchronized fun add(id: String): Boolean {
    val fresh = ids.remove(id).not()
    ids.add(id)
    while (ids.size > max) ids.remove(ids.first())
    return fresh
  }
  @Synchronized fun text(): String = ids.joinToString("\n")
  @Synchronized fun load(text: String?) {
    ids.clear()
    text?.lineSequence()?.map { it.trim() }?.filter { VIDEO_ID.matches(it) }?.toList()?.takeLast(max)?.forEach { ids.add(it) }
  }

  companion object {
    private val VIDEO_ID = Regex("[A-Za-z0-9_-]{11}")
    private val HOSTS = setOf("youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com")

    /** The video id of a YouTube watch, youtu.be or shorts link; null for anything else. */
    fun videoId(url: String): String? {
      val u = runCatching { URI(url) }.getOrNull() ?: return null
      val host = u.host?.lowercase() ?: return null
      val id = when {
        host == "youtu.be" -> u.path?.trim('/')?.substringBefore('/')
        host in HOSTS && u.path == "/watch" -> u.rawQuery?.split('&')?.firstOrNull { it.startsWith("v=") }?.substring(2)
        host in HOSTS && u.path?.startsWith("/shorts/") == true -> u.path.removePrefix("/shorts/").substringBefore('/')
        else -> null
      }
      return id?.takeIf { VIDEO_ID.matches(it) }
    }
  }
}

object AgeGated {
  private val set = AgeGatedSet()
  @Volatile private var prefs: android.content.SharedPreferences? = null

  fun init(context: Context) {
    if (prefs != null) return
    val p = context.applicationContext.getSharedPreferences("yt_age_gated", Context.MODE_PRIVATE)
    set.load(p.getString("ids", null))
    prefs = p
  }

  fun has(url: String): Boolean = AgeGatedSet.videoId(url)?.let(set::has) == true

  fun add(url: String) {
    val id = AgeGatedSet.videoId(url) ?: return
    if (set.add(id)) prefs?.edit()?.putString("ids", set.text())?.apply()
  }
}
