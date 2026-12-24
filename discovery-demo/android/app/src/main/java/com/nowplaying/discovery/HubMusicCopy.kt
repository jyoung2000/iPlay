package com.nowplaying.discovery

import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.net.URLEncoder
import java.util.Timer
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.schedule

/** A single user-requested copy. All addresses and credentials come from the pinned link in HubLink.
 * A retry repeats the manifest first, so a lost acknowledgement never requires another file transfer. */
internal class HubMusicCopy(
  private val local: (String) -> Audio?,
  private val current: () -> Boolean,
  private val open: (String) -> HttpsURLConnection,
) {
  class Audio(val size: Long, val mime: String, val extension: String?, val input: () -> InputStream?)
  private class Failure(message: String) : IllegalStateException(message)
  private val started = System.nanoTime()
  private fun remaining() = 290_000L - (System.nanoTime() - started) / 1_000_000L
  private fun checkActive() {
    if (!current()) throw Failure("Music server link changed. Retry the copy.")
    if (MusicPause.shared.updating) throw Failure("Music transfers paused. Retry after the update.")
    if (remaining() <= 0) throw Failure("Copy timed out. Retry to continue from the songs already saved.")
  }
  private fun invalid(): Nothing = throw Failure("Unsupported song or invalid copy request.")

  private fun checked(block: () -> JSONObject): JSONObject {
    try {
      return block()
    } catch (e: Failure) {
      throw e
    } catch (_: Exception) {
      // Neither local file paths nor request URLs belong in the bridge error.
      checkActive()
      throw Failure("Music server temporarily unavailable. Retry the copy.")
    }
  }

  fun matches() = checked {
    val sources = request("/hub/saved-cache",JSONObject().put("action","match")).getJSONArray("sources")
    val result = JSONArray()
    for (i in 0 until minOf(5000,sources.length())) {
      val pair = sources.optJSONArray(i) ?: continue
      val key = pair.opt(0) as? String ?: continue
      val url = pair.opt(1) as? String ?: continue
      if (key.length in 1..200 && url.length <= 500 && hubPublicPage.matches(url)) {
        result.put(JSONArray().put(key).put(url))
      }
    }
    JSONObject().put("sources",result)
  }

  fun copy(data: JSONObject, folder: Boolean): JSONObject = checked {
    checkActive()
    val songs = if (folder) data.optJSONArray("songs") ?: invalid() else null
    val rows = songs ?: data.optJSONArray("pairs") ?: invalid()
    if (rows.length() !in 1..(if (folder) 5000 else 8)) invalid()
    val policy = request("/hub/work", JSONObject())
    if (policy.opt("allowSaved") == false) denied()
    if (policy.opt("personal") == false && songs != null) return@checked legacy(data,songs)
    if (policy.opt("personal") != true || policy.opt("savedCopy") != true || policy.opt("allowSaved") != true) {
      throw Failure("Update jPlay on Docker to copy saved music.")
    }
    val tracks = linkedMapOf<String,String>()
    for (i in 0 until rows.length()) {
      val row = rows.optJSONArray(i)
      val song = songs?.optJSONObject(i)
      if (songs == null && row?.length() != 2 || songs != null && song == null) invalid()
      val key = (song?.opt("key") ?: row?.opt(0)) as? String ?: invalid()
      val url = (song?.opt("url") ?: row?.opt(1)) as? String ?: invalid()
      if (key.isBlank() || key.length > 200 || key.any { it.isISOControl() } ||
          url.length > 500 || !hubPublicPage.matches(url)) invalid()
      if (tracks.put(key,url)?.let { it != url } == true) invalid()
    }
    val saved = linkedSetOf<String>()
    var full = false
    for (batch in tracks.entries.chunked(100)) {
      val pairs = JSONArray()
      for ((key,url) in batch) pairs.put(JSONArray().put(key).put(url))
      val reply = request("/hub/saved-cache", JSONObject().put("action","retain").put("pairs",pairs))
      val held = reply.getJSONArray("saved")
      val retained = (0 until held.length()).map { held.getString(it) }.toSet()
      for ((key,_) in batch) if (key in retained) saved.add(key)
      full = reply.getBoolean("full")
      if (full) break
      for ((key,url) in batch) {
        if (key in saved) continue
        val uploaded = upload(url,key) ?: continue
        if (uploaded.optBoolean("full")) { full = true; break }
        if (!uploaded.optBoolean("ok") || uploaded.optJSONArray("saved")?.opt(0) != key) {
          throw Failure("Docker did not confirm the song. Retry the copy.")
        }
        saved.add(key)
      }
      if (full) break
    }
    checkActive()
    if (folder) {
      if (full && saved.size < tracks.size) throw Failure(LIMIT)
      val count = (0 until rows.length()).count { rows.getJSONObject(it).getString("key") in saved }
      return@checked JSONObject().put("ok",count > 0).put("held",count).put("folder","Docker Music")
        .put("total",data.optInt("total",rows.length()))
    }
    JSONObject().put("saved",JSONArray(saved)).put("missing",JSONArray(tracks.keys - saved)).put("full",full)
  }

  private fun legacy(data: JSONObject, songs: JSONArray): JSONObject {
    val urls = (0 until songs.length()).map { songs.getJSONObject(it).getString("url") }.distinct()
    for (batch in urls.chunked(100)) {
      val manifest = JSONObject().put("op","local-batch").put("urls",JSONArray(batch))
      val items = request("/hub/downloads",manifest).getJSONObject("items")
      for (url in batch) {
        val row = items.optJSONObject(url)
        if (row?.optBoolean("kept") != true && row?.optBoolean("cached") != true) upload(url,null)
      }
    }
    return request("/hub/downloads",data)
  }

  private fun upload(url: String, key: String?): JSONObject? {
    checkActive()
    val file = local(url) ?: return null
    if (file.size !in 12..96L*1024*1024) return null
    val ext = when (val mime = file.mime.substringBefore(';').trim().lowercase()) {
      "audio/x-m4a" -> "m4a"
      "audio/opus" -> "opus"
      "audio/x-wav" -> "wav"
      else -> types.entries.firstOrNull { it.value == mime }?.key ?: file.extension
    } ?: return null
    if (ext !in types) return null
    val path = "/hub/audio?u=" + URLEncoder.encode(url,"UTF-8") + "&ext=" + ext +
      (if (key != null) "&key=" + URLEncoder.encode(key,"UTF-8") else "")
    return request(path, file = file, mime = types.getValue(ext), privateUpload = key != null)
  }

  private fun denied(): Nothing = throw Failure("Ask the server admin to allow saved music for this library.")

  private fun request(
    path: String, json: JSONObject? = null, file: Audio? = null,
    mime: String = "application/json", privateUpload: Boolean = false,
  ): JSONObject {
    checkActive()
    val c = open(path)
    val work = MusicPause.shared.begin { c.disconnect() }
      ?: throw Failure("Music transfers paused. Retry after the update.")
    // HttpURLConnection has no write timeout. Bound uploads inside the 300-second bridge deadline.
    val timer = if (file != null) Timer("jPlay saved music upload",true) else null
    try {
      checkActive()
      val left = remaining().coerceAtLeast(1).toInt()
      timer?.schedule(left.toLong()) { c.disconnect() }
      c.connectTimeout = minOf(8000,left)
      c.readTimeout = minOf(25000,left)
      c.requestMethod = if (file == null) "POST" else "PUT"
      c.doOutput = true
      c.setRequestProperty("Content-Type",mime)
      if (file == null) {
        val bytes = checkNotNull(json).toString().toByteArray()
        c.setFixedLengthStreamingMode(bytes.size)
        c.outputStream.use { it.write(bytes) }
      } else {
        c.setFixedLengthStreamingMode(file.size)
        val stream = file.input() ?: throw Failure("Saved file unavailable on this device. Retry the copy.")
        stream.use { input ->
          c.outputStream.use { output ->
            val buffer = ByteArray(65536)
            var sent = 0L
            while (sent < file.size) {
              val n = input.read(buffer)
              if (n <= 0 || sent + n > file.size) throw Failure("The saved file changed. Retry the copy.")
              checkActive()
              output.write(buffer,0,n)
              sent += n
            }
          }
        }
      }
      when (c.responseCode) {
        200 -> Unit
        401 -> throw Failure("Pairing expired. Connect this device again before copying saved music.")
        403 -> denied()
        404,405 -> throw Failure("Update jPlay on Docker to copy saved music.")
        400,413,415,422 -> invalid()
        507 -> if (privateUpload) return JSONObject().put("full",true) else throw Failure(LIMIT)
        else -> throw Failure("Music server temporarily unavailable. Retry the copy.")
      }
      val result = StringBuilder()
      c.inputStream.bufferedReader().use { reader ->
        val chunk = CharArray(4096)
        while (true) {
          val n = reader.read(chunk)
          if (n < 0) break
          checkActive()
          require(result.length + n <= 4 * 1024 * 1024)
          result.append(chunk,0,n)
        }
      }
      checkActive()
      return JSONObject(result.toString())
    } finally {
      timer?.cancel()
      c.disconnect()
      MusicPause.shared.end(work)
    }
  }

  private companion object {
    const val LIMIT = "Saved music limit reached. Contact your server admin."
    val types = mapOf("mp3" to "audio/mpeg", "m4a" to "audio/mp4", "aac" to "audio/aac", "flac" to "audio/flac",
      "ogg" to "audio/ogg", "opus" to "audio/ogg", "wav" to "audio/wav", "webm" to "audio/webm")
  }
}
