package com.nowplaying.discovery

import android.os.SystemClock
import com.nowplaying.discovery.engine.AudioBlocks
import com.nowplaying.discovery.engine.ProgressiveAudio
import java.io.File
import java.io.IOException
import java.net.URL
import java.net.URLEncoder
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

/** Public jPlay service only. Never forward a paired library token or provider credentials. */
internal object HostedYouTube {
  private val hits = CatalogHits { SystemClock.elapsedRealtime() }
  fun recent(source: String): Boolean = accepts(source) && SystemClock.elapsedRealtime() >= paused &&
    hits.recent(source.takeLast(11))
  private const val BASE = "https://jplay.jymedia.cc"
  private val watch = Regex("""https://(?:www\.|music\.)?youtube\.com/watch\?v=[\w-]{11}""")
  private val guest = Regex("jp=[A-Za-z0-9_-]{43}")
  @Volatile private var cookie: String? = null
  @Volatile private var expires = 0L
  @Volatile private var paused = 0L
  private fun open(path: String) = (URL(BASE + path).openConnection() as HttpsURLConnection).apply {
    instanceFollowRedirects = false
    useCaches = false
    connectTimeout = 3500
    readTimeout = 12000
    setRequestProperty("Accept-Encoding", "identity")
  }
  @Synchronized private fun session(): String {
    val now = SystemClock.elapsedRealtime()
    if (now < paused) throw IOException("Public service cooling down")
    cookie?.takeIf { now < expires }?.let { return it }
    val c = open("/")
    try {
      if (c.responseCode != 200) throw IOException("Public service unavailable")
      val value = c.getHeaderField("Set-Cookie")?.substringBefore(';')?.takeIf(guest::matches)
        ?: throw IOException("No public session")
      cookie = value
      expires = now + 3600000
      return value
    } catch (e: IOException) {
      paused = now + 15000
      throw e
    } finally { c.disconnect() }
  }
  private fun checkStatus(c: HttpsURLConnection) {
    when (c.responseCode) {
      401 -> cookie = null
      429 -> paused = SystemClock.elapsedRealtime() + (c.getHeaderField("Retry-After")?.toLongOrNull() ?: 60).coerceIn(1,86400)*1000
    }
  }
  fun search(data: JSONObject): JSONObject {
    val query = data.optString("query").trim()
    require(query.length in 2..200 && !query.contains("://") && query.none { it.isISOControl() })
    val payload = JSONObject().put("query",query).put("limit",data.optInt("limit",10).coerceIn(1,20))
      .put("background",data.optBoolean("background",false))
    val token = session()
    val c = open("/hub/youtube-public")
    try {
      c.requestMethod = "POST"
      c.doOutput = true
      c.setRequestProperty("Origin",BASE)
      c.setRequestProperty("Cookie",token)
      c.setRequestProperty("Content-Type","application/json")
      c.setRequestProperty("X-jPlay","guest")
      c.outputStream.use { it.write(payload.toString().toByteArray()) }
      checkStatus(c)
      if (c.responseCode != 200) throw IOException("Public catalog unavailable")
      val text = c.inputStream.bufferedReader().use { it.readText() }
      require(text.length <= 256000)
      return JSONObject(text).also { response ->
        response.optJSONArray("items")?.let(hits::remember)
      }
    } finally { c.disconnect() }
  }

  fun accepts(source: String) = watch.matches(source)

  // Called only by the single low-priority warmer after a provider pause.
  // Reserve at most one lookup per ten seconds. Playback never waits for this POST.
  private var nextPreparation = 0L
  fun prepare(source: String) {
    val now = SystemClock.elapsedRealtime()
    if (!accepts(source) || now < paused || now < nextPreparation) return
    nextPreparation = now + 10000
    runCatching {
      val token = session()
      val c = open("/hub/prepare-stream")
      try {
        c.requestMethod = "POST"
        c.doOutput = true
        c.readTimeout = 2500
        c.setRequestProperty("Origin", BASE)
        c.setRequestProperty("Cookie", token)
        c.setRequestProperty("Content-Type", "application/json")
        c.setRequestProperty("X-jPlay", "guest")
        val payload = JSONObject().put("url",source).toString().toByteArray()
        c.outputStream.use { it.write(payload) }
        checkStatus(c)
        if (c.responseCode == 200) c.inputStream.close()
      } finally { c.disconnect() }
    }
  }

  fun stream(source: String, firstChoice: Boolean = false, local: () -> File?): ProgressiveAudio? {
    if (!watch.matches(source)) return null
    val path = "/stream-audio?u=" + URLEncoder.encode(source,"UTF-8")
    val blocks = AudioBlocks(local, validate = { c, size ->
      if (size !in 12..(96L*1024*1024) || !c.contentType.orEmpty().startsWith("audio/"))
        throw IOException("Invalid hosted audio")
    }) { start ->
      val token = session()
      open(path).apply {
        if (firstChoice && start == 0L) {
          connectTimeout = 2500
          // Do not cancel a live cold resolution just before its first byte.
          // CheckStatus still returns a provider refusal immediately.
          readTimeout = 8000
        }
        setRequestProperty("Cookie",token)
        setRequestProperty("Range","bytes=$start-")
        try { checkStatus(this) } catch (e: IOException) { disconnect(); throw e }
      }
    }
    return ProgressiveAudio(blocks)
  }
}
