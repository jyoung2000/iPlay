package com.nowplaying.discovery

import android.content.Context
import android.net.Uri
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Only the foreground document picker can create a destination. Source strings are
 * lookup keys into the app's library, never arguments to a downloader or encoder. */
internal class AudioExport private constructor(val zip: Boolean, val total: Int, private val rows: List<Row>, private val downbeat: Boolean) {
  data class Row(val position: Int, val key: String, val name: String)
  val name = if (zip) "jPlay queue.zip" else rows.single().name
  val type = if (zip) "application/zip" else "audio/mpeg"

  companion object {
    private const val MAX_SONGS = 10_000
    private const val MAX_BYTES = 512L * 1024 * 1024

    fun parse(request: JSONObject): AudioExport {
      val zip = request.getBoolean("zip")
      val songs = request.getJSONArray("songs")
      val total = request.getInt("total")
      require(total in 1..MAX_SONGS && songs.length() in 1..total)
      require(zip || total == 1)
      val width = maxOf(3, total.toString().length)
      val positions = mutableSetOf<Int>()
      val rows = List(songs.length()) { index ->
        val song = songs.getJSONObject(index)
        val n = song.getInt("n")
        require(n in 1..total && positions.add(n))
        val key = song.getString("url")
        require(key.length in 1..4096 && (key.startsWith(FolderImportText.PREFIX) || Downloads.urlAllowed(key)))
        val label = listOf(song.optString("artist").take(256), song.optString("title").take(256))
          .filter(String::isNotBlank).joinToString(" - ")
        // A conservative UTF-8 byte limit keeps both the picker and extracted filenames valid.
        val stem = Downloads.safeName(label).replace(Regex("[\u202a-\u202e\u2066-\u2069]"), "")
          .take(76).trim().trim('.').ifBlank { "Song" }
        val prefix = if (zip) n.toString().padStart(width, '0') + " - " else ""
        Row(n, key, prefix + stem + ".mp3")
      }
      return AudioExport(zip, total, rows.sortedBy { it.position }, !zip && request.optString("source") == "downbeat")
    }
  }

  fun result(saved: Int, cancelled: Boolean = false): JSONObject = JSONObject()
    .put("saved", saved).put("total", total).put("name", name).put("cancelled", cancelled)

  /** One completed song at a time, even for a large queue. Failed conversions
   * never start an entry. A destination write failure aborts the whole export. */
  internal fun write(output: OutputStream, prepare: (Row) -> File?): Int {
    if (!zip) {
      val file = prepare(rows.single()) ?: return 0
      file.inputStream().use { it.copyTo(output, 65536) }
      return 1
    }
    var saved = 0
    ZipOutputStream(output).use { archive ->
      archive.setLevel(0)
      for (row in rows) {
        if (Thread.currentThread().isInterrupted) throw InterruptedException()
        val file = prepare(row) ?: continue
        archive.putNextEntry(ZipEntry(row.name))
        file.inputStream().use { it.copyTo(archive, 65536) }
        archive.closeEntry()
        saved++
      }
    }
    return saved
  }

  fun save(context: Context, destination: Uri): JSONObject {
    require(destination.scheme == "content")
    val resolver = context.contentResolver
    val temp = File.createTempFile("audio-export-", ".input", context.cacheDir)
    val mp3 = File(temp.path + ".mp3")
    try {
      val output = resolver.openOutputStream(destination, "wt") ?: throw IOException()
      val saved = output.buffered(65536).use { stream ->
        write(stream) { row ->
          try {
            prepare(context, row, temp, mp3)
          } catch (_: IOException) { null }
          catch (_: SecurityException) { null }
        }
      }
      if (saved == 0) throw IOException()
      return result(saved)
    } finally {
      temp.delete()
      mp3.delete()
    }
  }

  private fun prepare(context: Context, row: Row, temp: File, mp3: File): File? {
    val (uri, bytes, type) = Downloads.localFile(context, row.key) ?: return null
    if (bytes !in 1..MAX_BYTES) return null
    // Copy to one seekable private file. This supports MediaStore and app-owned
    // cache files equally and prevents changes during conversion.
    val input = context.contentResolver.openInputStream(uri) ?: return null
    input.use { src ->
      temp.outputStream().use { dst ->
        val buffer = ByteArray(65536)
        var copied = 0L
        while (true) {
          val n = src.read(buffer)
          if (n < 0) break
          copied += n
          if (copied > bytes) return null
          dst.write(buffer, 0, n)
        }
        if (copied != bytes) return null
      }
    }
    if (type == "audio/mpeg" || uri.lastPathSegment?.endsWith(".mp3", true) == true) return temp
    if (mp3.exists() && !mp3.delete()) throw IOException()
    // Same bundled runtime as RadioNative. No extractor, network protocols,
    // playlist demuxers or user-controlled paths are passed to FFmpeg.
    YoutubeDL.getInstance().init(context)
    FFmpeg.getInstance().init(context)
    val nativeDir = context.applicationInfo.nativeLibraryDir
    val packages = File(context.noBackupFilesDir, "youtubedl-android/packages")
    val process = ProcessBuilder(
      File(nativeDir, "libffmpeg.so").path, "-nostdin", "-loglevel", "error",
      "-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,mp3,wav,aac,flac",
      "-i", temp.path, "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1",
      "-ac", "2", "-c:a", "libmp3lame", "-q:a", if (downbeat) "0" else "2", "-f", "mp3", mp3.path,
    ).apply {
      environment()["LD_LIBRARY_PATH"] = listOf(File(packages, "ffmpeg/usr/lib"), File(packages, "python/usr/lib"))
        .joinToString(":") { it.path } + ":" + nativeDir
      redirectErrorStream(true)
      redirectOutput(File("/dev/null"))
    }.start()
    return try {
      mp3.takeIf { process.waitFor(180, TimeUnit.SECONDS) && process.exitValue() == 0 && it.length() > 0 }
    } finally {
      if (process.isAlive) process.destroyForcibly()
    }
  }
}
