package com.nowplaying.discovery

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.security.SecureRandom
import javax.net.ssl.HttpsURLConnection

/** The admin credential stays in Android private storage. Only the separate, revocable
 * browser code is ever returned to the settings view. */
internal object HubLink {
  private const val MAX_AUDIO = 96L * 1024 * 1024
  private val formats = setOf("m4a","mp3","webm","flac","opus","ogg","wav","aac")
  private fun prefs(context: Context) = context.getSharedPreferences("jplay-hub", Context.MODE_PRIVATE)
  private fun key() = Base64.encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) },
    Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
  fun folders(context: Context) = prefs(context).getBoolean("folders", false)
  private fun info(p: SharedPreferences) = JSONObject()
    .put("connected",p.contains("secret")).put("library",p.getString("library",""))
    .put("url",p.getString("url","")).put("preload",p.getBoolean("preload",false))
    .put("folders",p.getBoolean("folders",false))

  internal fun origin(raw: String): String {
    val uri = URI(raw)
    require(uri.scheme == "https" && uri.host != null && uri.userInfo == null &&
      uri.path in listOf("", "/") && uri.query == null && uri.fragment == null) {
      "Enter the HTTPS address of your jPlay server."
    }
    return raw.trimEnd('/')
  }

  private fun connect(base: String, path: String, token: String?): HttpsURLConnection {
    val c = URL(origin(base) + path).openConnection() as HttpsURLConnection
    c.instanceFollowRedirects = false
    c.connectTimeout = 8000
    c.readTimeout = 25000
    c.useCaches = false
    c.setRequestProperty("X-jPlay", "1")
    if (token != null) c.setRequestProperty("Authorization", "Bearer $token")
    return c
  }

  private fun open(p: SharedPreferences, path: String) =
    connect(checkNotNull(p.getString("url",null)),path,checkNotNull(p.getString("secret",null)))

  private fun post(c: HttpsURLConnection, body: JSONObject, unlink: Boolean = false): JSONObject {
    try {
      c.requestMethod = "POST"
      c.doOutput = true
      c.setRequestProperty("Content-Type","application/json")
      val bytes = body.toString().toByteArray()
      c.setFixedLengthStreamingMode(bytes.size)
      c.outputStream.use { it.write(bytes) }
      if (unlink && c.responseCode == 401) return JSONObject()
      if (c.responseCode == 507) error("Saved music limit reached. Increase it in Settings to save more songs.")
      check(c.responseCode == 200) {
        if (c.responseCode == 401) "Invalid or expired pairing. Disconnect and pair again." else "Music server returned HTTP " + c.responseCode
      }
      val text = StringBuilder()
      c.inputStream.bufferedReader().use { reader ->
        val chunk = CharArray(8192)
        while (true) {
          val count = reader.read(chunk)
          if (count < 0) break
          require(text.length + count <= 32 * 1024 * 1024)
          text.append(chunk,0,count)
        }
      }
      return JSONObject(text.toString())
    } finally { c.disconnect() }
  }

  fun handle(context: Context, req: JSONObject): JSONObject {
    val p = prefs(context)
    val data = req.optJSONObject("payload") ?: JSONObject()
    val action = req.optString("action")
    if (action == "info") return info(p)
    if (action == "connect") {
      require(!p.contains("secret")) { "Disconnect your current server first." }
      val base = origin(data.getString("url"))
      val sync = key()
      val reply = post(connect(base,"/hub/pair",null),JSONObject().put("code",data.getString("code")).put("syncKey",sync))
      val secret = reply.getString("secret")
      require(secret.matches(Regex("[A-Za-z0-9_-]{43}")))
      check(p.edit().clear().putString("url",base).putString("secret",secret)
        .putString("library",reply.getString("library")).putString("sync",sync).commit())
      return info(p)
    }
    require(p.contains("secret")) { "Connect your music server first." }
    when (action) {
      "show" -> return JSONObject().put("code",p.getString("sync",""))
      "config" -> {
        val edit = p.edit()
        for (flag in listOf("folders","preload")) if (data.has(flag)) edit.putBoolean(flag,data.getBoolean(flag))
        check(edit.commit())
      }
      "rotate" -> {
        val sync = key()
        post(open(p,"/hub/rotate"),JSONObject().put("syncKey",sync))
        check(p.edit().putString("sync",sync).commit())
      }
      "unlink" -> {
        post(open(p,"/hub/unlink"),JSONObject(),true)
        check(p.edit().clear().commit())
      }
      "forget" -> check(p.edit().clear().commit())
      "sync","preload","revoke","sessions","work" -> return post(open(p,"/hub/$action"),data)
      else -> error("Unknown music server action")
    }
    return info(p)
  }

  private fun query(url: String) = "?u=" + URLEncoder.encode(url,"UTF-8")

  /** An optional cache miss must always fall through to the existing resolver. */
  fun pull(context: Context, job: Downloads.Job): Boolean {
    val p = prefs(context)
    if ((!folders(context) && !p.getBoolean("preload",false)) || job.format != "original" || !Downloads.urlAllowed(job.url)) return false
    val part = File(job.dir,"server.part")
    return runCatching {
      val c = open(p,"/local-audio"+query(job.url))
      c.connectTimeout = 2200
      c.readTimeout = 4000
      val work = MusicPause.shared.begin { c.disconnect() } ?: return false
      try {
        if (c.responseCode != 200) return false
        val ext = c.getHeaderField("X-Jplay-Format") ?: return false
        val size = c.contentLengthLong
        if (ext !in formats || size !in 12..MAX_AUDIO || !c.contentType.orEmpty().startsWith("audio/")) return false
        c.inputStream.use { input ->
          part.outputStream().use { output ->
            val buf = ByteArray(65536)
            var total = 0L
            while (!job.cancelled && !work.paused) {
              val n = input.read(buf)
              if (n < 0) break
              total += n
              if (total > size) return false
              output.write(buf,0,n)
            }
            if (total != size) return false
          }
        }
        val header = part.inputStream().use { input -> ByteArray(12).also { check(input.read(it) == it.size) } }
        val start = String(header,Charsets.ISO_8859_1)
        val audio = start.startsWith("ID3") || header[0].toInt() == -1 || start.substring(4,8) == "ftyp" ||
          start.take(4) in listOf("OggS","fLaC","RIFF","\u001a\u0045\u00df\u00a3")
        audio && !job.cancelled && !work.paused && part.renameTo(File(job.dir,"jPlay-"+job.id+"."+ext))
      } finally { c.disconnect(); MusicPause.shared.end(work); part.delete() }
    }.getOrDefault(false)
  }

  fun saveList(context: Context, req: JSONObject): JSONObject {
    val p = prefs(context)
    val songs = req.getJSONArray("songs")
    val urls = (0 until songs.length()).map { songs.getJSONObject(it).getString("url") }.distinct()
    for (batch in urls.chunked(100)) {
      val manifest = JSONObject().put("op","local-batch").put("urls",org.json.JSONArray(batch))
      val items = post(open(p,"/hub/downloads"),manifest).getJSONObject("items")
      uploadMissing(context,p,batch,items)
    }
    return post(open(p,"/hub/downloads"),req)
  }

  private fun uploadMissing(context: Context, p: SharedPreferences, urls: List<String>, items: JSONObject) {
    for (url in urls) {
      val row = items.optJSONObject(url)
      if (row?.optBoolean("kept") == true || row?.optBoolean("cached") == true || !Downloads.urlAllowed(url)) continue
      val (uri,size,mime) = Downloads.localFile(context,url) ?: continue
      val ext = when (mime) {
        "audio/mp4","audio/x-m4a" -> "m4a"
        "audio/mpeg" -> "mp3"
        "audio/ogg" -> "ogg"
        else -> uri.lastPathSegment?.substringAfterLast('.')?.lowercase() ?: mime.substringAfter('/')
      }
      if (size !in 1..MAX_AUDIO || ext !in formats) continue
      MusicPause.shared.awaitDownload { !folders(context) }
      check(folders(context)) { "Docker saving disabled." }
      val c = open(p,"/hub/audio"+query(url)+"&ext="+ext)
      val work = MusicPause.shared.begin { c.disconnect() } ?: error("Music transfers paused.")
      try {
        c.requestMethod = "PUT"
        c.doOutput = true
        c.setFixedLengthStreamingMode(size)
        c.setRequestProperty("Content-Type",mime)
        checkNotNull(context.contentResolver.openInputStream(uri)).use { input ->
          c.outputStream.use { output -> input.copyTo(output,65536) }
        }
        if (c.responseCode == 507) error("Saved music limit reached. Increase it in Settings to save more songs.")
        check(c.responseCode == 200) { "Song upload failed. Retry Save folder." }
      } finally { c.disconnect(); MusicPause.shared.end(work) }
    }
  }
}
