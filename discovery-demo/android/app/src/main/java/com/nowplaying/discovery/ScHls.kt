package com.nowplaying.discovery

import android.content.Context
import android.media.MediaDataSource
import android.util.Log
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * SC-STREAM-001. Owner, 2026-12-05: "How can we stream music from soundcloud like we stream music from youtube so
 * we can play it faster without having to immediately download".
 *
 * SoundCloud no longer offers a single audio file: every track tested offers only HLS (`hls/aac_160k`,
 * `hls/aac_96k`, `hls/abr_sq`, fragmented MP4 AAC in ~10 s pieces behind an EXT-X-MAP header piece). The stream
 * step asked yt-dlp for a progressive file, so every SoundCloud song spent 4-5 s on "Requested format is not
 * available" and then waited for the whole download.
 *
 * This asks SoundCloud itself (the same api-v2 the discovery engine already searches with), then feeds the pieces
 * to the platform decoder in order as they arrive. Measured on the PC: track 200-380 ms, stream address
 * 390-650 ms, first audio bytes 1.1-1.8 s.
 *
 * Only these hosts are ever contacted, over https: soundcloud.com (the page that names the client id),
 * a-v2.sndcdn.com (its scripts), api-v2.soundcloud.com and playback.media-streaming.soundcloud.cloud.
 */
object ScHls {
  private const val TAG = "AirwaveScHls"
  /** A desktop browser: with a phone's name soundcloud.com redirects to m.soundcloud.com, whose page has no client id. */
  private const val UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36"
  private const val PREFS = "sc_stream"
  private const val CLIENT_TTL_MS = 7L * 24 * 3600 * 1000
  private const val MAX_TEXT = 4_000_000
  private val CLIENT_ID = Regex("""client_id\s*:\s*"([0-9a-zA-Z]{32})"""")
  private val SCRIPT = Regex("""<script crossorigin src="(https://a-v2\.sndcdn\.com/assets/[^"]+\.js)"""")

  /** A SoundCloud song page this streams: the same hosts the downloader accepts for SoundCloud. */
  fun handles(raw: String?): Boolean {
    val host = hostOf(raw) ?: return false
    return host == "soundcloud.com" || host == "www.soundcloud.com" || host == "m.soundcloud.com"
  }

  /** Hosts this object may fetch from (redirects included). */
  fun allowedFetch(raw: String): Boolean {
    val u = runCatching { URI(raw) }.getOrNull() ?: return false
    if (u.scheme != "https" || u.userInfo != null || (u.port != -1 && u.port != 443)) return false
    val h = u.host?.lowercase() ?: return false
    return h == "soundcloud.com" || h == "a-v2.sndcdn.com" || h == "api-v2.soundcloud.com" ||
      h == "playback.media-streaming.soundcloud.cloud"
  }

  private fun hostOf(raw: String?): String? = raw?.let { runCatching { URI(it).host?.lowercase() }.getOrNull() }

  /** The script addresses on SoundCloud's home page, newest bundle last (the client id lives in a late one). */
  fun scriptUrls(home: String): List<String> = SCRIPT.findAll(home).map { it.groupValues[1] }.toList()

  fun clientIdIn(js: String): String? = CLIENT_ID.find(js)?.groupValues?.get(1)

  /**
   * The stream to ask for: plain (unencrypted) HLS AAC, the 160 kbps one first. Encrypted variants and a
   * preview-only track (policy SNIP) are refused, so a 30 s clip never plays as if it were the song.
   */
  fun pickTranscoding(track: JSONObject): String? {
    if (track.optString("policy") == "SNIP") return null
    val list = track.optJSONObject("media")?.optJSONArray("transcodings") ?: return null
    var best: String? = null
    var bestRank = Int.MAX_VALUE
    for (i in 0 until list.length()) {
      val t = list.optJSONObject(i) ?: continue
      val f = t.optJSONObject("format") ?: continue
      if (f.optString("protocol") != "hls" || t.optBoolean("snipped", false)) continue
      val mime = f.optString("mime_type")
      val rank = when {
        mime.startsWith("audio/mp4") && t.optString("preset").startsWith("aac_160") -> 0
        mime.startsWith("audio/mp4") && t.optString("preset").startsWith("aac") -> 1
        mime.startsWith("audio/mp4") -> 2
        else -> 9 // opus/mpeg HLS in MPEG-TS or ogg: the platform extractor cannot join those pieces
      }
      if (rank < 9 && rank < bestRank) { best = t.optString("url").takeIf { it.isNotEmpty() }; bestRank = rank }
    }
    return best
  }

  /**
   * [parts]: the header piece (when [hasInit]) then the audio pieces; [startsUs]: each audio piece's start time,
   * from the playlist's EXTINF lengths.
   */
  data class Playlist(val parts: List<String>, val durationUs: Long, val hasInit: Boolean = false, val startsUs: List<Long> = emptyList())

  /** The header piece first, then every audio piece in order. Encrypted playlists are refused. */
  fun parsePlaylist(text: String, base: String): Playlist {
    require(text.startsWith("#EXTM3U")) { "Not an HLS playlist." }
    require(!Regex("#EXT-X-(SESSION-)?KEY:(?!METHOD=NONE)").containsMatchIn(text)) { "Encrypted HLS playlist." }
    val parts = mutableListOf<String>()
    var durationUs = 0L
    var next = 0L
    val starts = mutableListOf<Long>()
    val baseUri = URI(base)
    val init = Regex("""#EXT-X-MAP:URI="([^"]+)"""").find(text)
    init?.let { parts += baseUri.resolve(it.groupValues[1]).toString() }
    for (line in text.lineSequence().map { it.trim() }) {
      if (line.startsWith("#EXTINF:")) line.removePrefix("#EXTINF:").substringBefore(',').toDoubleOrNull()?.let { next = (it * 1_000_000).toLong() }
      else if (line.isNotEmpty() && !line.startsWith("#")) { parts += baseUri.resolve(line).toString(); starts += durationUs; durationUs += next; next = 0 }
    }
    require(parts.isNotEmpty() && parts.size <= 3000) { "Empty or oversized HLS playlist." }
    for (p in parts) require(allowedFetch(p)) { "HLS piece on an unexpected host." }
    return Playlist(parts, durationUs, init != null, starts)
  }

  /** A resolved song: its pieces (fetching) and where each audio piece starts. Close it when done. */
  class Opened(val pieces: HlsPieces, val playlist: Playlist) {
    val durationUs get() = playlist.durationUs
    /** The header piece plus the audio pieces from the one holding [us] on. */
    /** The audio piece holding [us]. */
    fun pieceAt(us: Long): Int = playlist.startsUs.indexOfLast { it <= us }.coerceAtLeast(0)
    fun viewFrom(k: Int): HlsDataSource = HlsDataSource(pieces, indicesFrom(k))
    fun indicesFrom(k: Int): IntArray {
      val head = if (playlist.hasInit) intArrayOf(0) else IntArray(0)
      val first = if (playlist.hasInit) 1 else 0
      return head + IntArray(playlist.startsUs.size - k) { first + k + it }
    }
    fun close() = pieces.close()
  }

  /** Resolve [page] and start fetching its pieces. Throws when SoundCloud has no plain HLS for it. */
  fun open(context: Context, page: String): Opened {
    require(handles(page)) { "Not a SoundCloud song page." }
    val t0 = System.nanoTime()
    var cid = clientId(context, refresh = false)
    val track = try {
      JSONObject(text("https://api-v2.soundcloud.com/resolve?url=${enc(page)}&client_id=$cid"))
    } catch (e: HttpStatus) {
      if (e.code != 401 && e.code != 403) throw e
      cid = clientId(context, refresh = true) // a client id SoundCloud has rotated: fetch a new one, once
      JSONObject(text("https://api-v2.soundcloud.com/resolve?url=${enc(page)}&client_id=$cid"))
    }
    val transcoding = pickTranscoding(track) ?: throw IOException("No full-length HLS AAC stream for this track.")
    val auth = track.optString("track_authorization").takeIf { it.isNotEmpty() }?.let { "&track_authorization=${enc(it)}" } ?: ""
    val sep = if (transcoding.contains('?')) '&' else '?'
    require(allowedFetch(transcoding)) { "Unexpected stream host." }
    val playlistUrl = JSONObject(text("$transcoding${sep}client_id=$cid$auth")).optString("url")
    require(allowedFetch(playlistUrl)) { "Unexpected playlist host." }
    val list = parsePlaylist(text(playlistUrl), playlistUrl)
    Log.i(TAG, "resolved ${list.parts.size} pieces (${list.durationUs / 1_000_000} s) in ${(System.nanoTime() - t0) / 1_000_000} ms")
    return Opened(HlsPieces(list.parts.size) { i -> fetchPart(list.parts[i]) }, list)
  }

  private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

  @Synchronized
  private fun clientId(context: Context, refresh: Boolean): String {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val now = System.currentTimeMillis()
    if (!refresh) {
      val id = prefs.getString("client_id", null)
      if (id != null && now - prefs.getLong("client_at", 0) < CLIENT_TTL_MS) return id
    }
    val scripts = scriptUrls(text("https://soundcloud.com/")).asReversed()
    for (s in scripts.take(12)) {
      val id = runCatching { clientIdIn(text(s)) }.getOrNull() ?: continue
      prefs.edit().putString("client_id", id).putLong("client_at", now).apply()
      return id
    }
    throw IOException("SoundCloud's client id was not found.")
  }

  class HttpStatus(val code: Int) : IOException("HTTP $code")

  /** GET over https on an allowed host, following up to 4 redirects that stay on allowed hosts. */
  private fun connect(raw: String): HttpURLConnection {
    var url = raw
    for (hop in 0..4) {
      require(allowedFetch(url)) { "Refused host." }
      val c = URL(url).openConnection() as HttpURLConnection
      c.instanceFollowRedirects = false
      c.connectTimeout = 8000
      c.readTimeout = 12000
      c.setRequestProperty("User-Agent", UA)
      val code = c.responseCode
      if (code in 300..399) {
        val next = c.getHeaderField("Location"); c.disconnect()
        url = URI(url).resolve(next ?: throw IOException("Redirect without a location.")).toString()
        continue
      }
      if (code != 200 && code != 206) { c.disconnect(); throw HttpStatus(code) }
      return c
    }
    throw IOException("Too many redirects.")
  }

  private fun text(raw: String): String {
    val c = connect(raw)
    return try {
      val b = c.inputStream.use { readUpTo(it, MAX_TEXT + 1) }
      if (b.size > MAX_TEXT) throw IOException("Response too large.")
      String(b, Charsets.UTF_8)
    } finally { c.disconnect() }
  }

  private fun fetchPart(raw: String): HlsPieces.Part {
    val c = connect(raw)
    return HlsPieces.Part(c.contentLengthLong, c.inputStream) { c.disconnect() }
  }
}

/**
 * Some of one HLS song's pieces, as one byte source for MediaExtractor: [indices] (the header piece, then the audio
 * pieces from a seek point on). Closing it leaves the shared [pieces] fetching for the next view.
 */
class HlsDataSource(private val pieces: HlsPieces, private val indices: IntArray = IntArray(pieces.count) { it }) : MediaDataSource() {
  override fun getSize(): Long = pieces.size(indices)
  override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int = pieces.readAt(indices, position, buffer, offset, size)
  override fun close() {}
}

/**
 * Every piece of one HLS song, all requested at once on a small pool (earliest first) and kept in memory (a
 * SoundCloud song is 2-6 MB). A read waits only for the bytes it needs. Free of Android types for JVM tests.
 */
class HlsPieces(val count: Int, private val open: (Int) -> Part) {
  class Part(val length: Long, val stream: InputStream, val done: () -> Unit = {})

  private val lock = Object()
  private val lengths = LongArray(count) { -1L }
  private val data = arrayOfNulls<ByteArray>(count)
  @Volatile private var closed = false
  @Volatile private var failure: Throwable? = null
  private val pool: ExecutorService = Executors.newFixedThreadPool(minOf(4, maxOf(1, count))) { r ->
    Thread(r, "AirwaveScHlsFetch").apply { isDaemon = true }
  }
  private val all = IntArray(count) { it }

  init { for (i in 0 until count) pool.execute { fetch(i) } }

  private fun fetch(i: Int) {
    if (closed) return
    try {
      val p = open(i)
      try {
        synchronized(lock) { if (p.length >= 0) lengths[i] = p.length; lock.notifyAll() }
        val bytes = p.stream.use { readUpTo(it, MAX_PART + 1) }
        if (bytes.size > MAX_PART) throw IOException("HLS piece too large.")
        if (p.length >= 0 && bytes.size.toLong() != p.length) throw IOException("HLS piece ended early.")
        synchronized(lock) { lengths[i] = bytes.size.toLong(); data[i] = bytes; lock.notifyAll() }
      } finally { runCatching { p.done() } }
    } catch (e: Throwable) {
      if (!closed) { failure = e; synchronized(lock) { lock.notifyAll() } }
    }
  }

  /**
   * The exact size of [indices] if every one has said its length already, else -1 ("unknown", which
   * MediaDataSource allows). It never waits: the extractor asks this before anything else.
   */
  fun size(indices: IntArray = all): Long = synchronized(lock) {
    var total = 0L
    for (i in indices) { val len = lengths[i]; if (len < 0) return -1; total += len }
    total
  }

  fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int = readAt(all, position, buffer, offset, size)

  fun readAt(indices: IntArray, position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
    if (size <= 0) return 0
    synchronized(lock) {
      val deadline = System.currentTimeMillis() + WAIT_MS
      while (true) {
        if (closed) return -1
        var start = 0L
        // Every piece before [position] has said its length, so [start] is where the song would end.
        var known = true
        for (i in indices) {
          val len = lengths[i]
          if (len < 0) { known = false; break }
          if (position < start + len) {
            // Its length is known but its bytes are still coming: wait (it is not the end of the song).
            val bytes = data[i] ?: run { known = false; null } ?: break
            val at = (position - start).toInt()
            val n = minOf(size, bytes.size - at)
            System.arraycopy(bytes, at, buffer, offset, n)
            return n
          }
          start += len
        }
        if (known && position >= start) return -1 // past the end of the song
        failure?.let { throw IOException("SoundCloud stream failed: ${it.message}", it) }
        val left = deadline - System.currentTimeMillis()
        if (left <= 0) throw IOException("SoundCloud stream stalled.")
        lock.wait(left)
      }
    }
  }

  fun close() {
    closed = true
    pool.shutdownNow()
    synchronized(lock) { lock.notifyAll() }
  }

  companion object {
    const val MAX_PART = 16 * 1024 * 1024
    const val WAIT_MS = 20_000L
  }
}

/** InputStream.readNBytes is API 33; this reads at most [limit] bytes on every supported Android. */
internal fun readUpTo(input: InputStream, limit: Int): ByteArray {
  val out = java.io.ByteArrayOutputStream()
  val buf = ByteArray(64 * 1024)
  while (out.size() < limit) {
    val n = input.read(buf, 0, minOf(buf.size, limit - out.size()))
    if (n < 0) break
    out.write(buf, 0, n)
  }
  return out.toByteArray()
}
