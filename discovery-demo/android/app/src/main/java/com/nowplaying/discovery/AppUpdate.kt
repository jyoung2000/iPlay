package com.nowplaying.discovery

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.concurrent.thread

/** Reconstruct the GitHub URL here. Never let bridge arguments select a host, file path or intent. */
internal data class UpdateFile(
  val tag: String, val version: String, val code: Int, val name: String, val size: Long, val digest: String
) {
  fun url(currentCode: Int, arm: Boolean): URL {
    require(version.matches(Regex("\\d+\\.\\d+\\.\\d+")))
    require(tag.matches(Regex("v" + Regex.escape(version) + "(?:-rc\\.\\d+)?")))
    require(code > currentCode && size in 1L..512L * 1024 * 1024)
    val prefix = "jplay-$version-vc$code-"
    require(name == prefix + "universal.apk" || (arm && name == prefix + "arm64.apk"))
    require(digest.matches(Regex("sha256:[0-9a-f]{64}")))
    return URL("https://github.com/jyoung2000/iPlay/releases/download/$tag/$name")
  }

  fun copyVerified(input: InputStream, target: File, progress: (Int) -> Unit) {
    val sha = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(65536)
    var total = 0L
    var previous = 0
    target.outputStream().use { output ->
      while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        total += n
        require(total <= size)
        sha.update(buffer, 0, n)
        output.write(buffer, 0, n)
        val percent = (total * 100 / size).toInt()
        if (percent != previous) { previous = percent; progress(percent) }
      }
    }
    require(total == size && digest == "sha256:" + sha.digest().joinToString("") { "%02x".format(it) })
  }
}

/** Process scoped, so switching tabs or rebuilding the WebView does not abandon a download. */
internal object AppUpdate {
  val arm get() = Build.SUPPORTED_ABIS.firstOrNull() == "arm64-v8a"
  @Volatile var state = JSONObject().put("state", "idle").toString()
    private set

  private fun status(value: String, version: String, percent: Int = 0, message: String? = null) {
    state = JSONObject().put("state", value).put("version", version).put("percent", percent)
      .put("message", message).toString()
  }

  @Synchronized fun start(context: Context, raw: String): Boolean {
    if (raw.length > 2048 || JSONObject(state).getString("state") in setOf("downloading", "ready")) return false
    val (file, url) = runCatching {
      val data = JSONObject(raw)
      val file = UpdateFile(data.getString("tag"), data.getString("version"), data.getInt("code"),
        data.getString("name"), data.getLong("size"), data.getString("digest"))
      file to file.url(BuildConfig.VERSION_CODE, arm)
    }.getOrNull() ?: return false
    status("downloading", file.version)
    thread(name = "jplay-update") {
      val dir = File(context.cacheDir, "updates")
      val temp = File(dir, "staging.apk")
      try {
        MusicPause.shared.startUpdate()
        check(dir.isDirectory || dir.mkdirs())
        fetch(url) { stream ->
          file.copyVerified(stream, temp) { status("downloading", file.version, it) }
        }
        verifyPackage(context, temp, file)
        check(temp.renameTo(File(dir, "jplay.apk")))
        status("ready", file.version)
      } catch (_: Exception) {
        temp.delete()
        status("error", file.version, message = "Download or verification failed. Check storage and connection, then try again.")
      } finally {
        MusicPause.shared.finishUpdate()
      }
    }
    return true
  }

  private fun fetch(source: URL, read: (InputStream) -> Unit) {
    var url = source
    repeat(5) {
      require(url.protocol == "https" && url.userInfo == null && url.port == -1 &&
        url.host in setOf("github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"))
      val connection = url.openConnection() as HttpURLConnection
      try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15000
        connection.readTimeout = 30000
        connection.setRequestProperty("User-Agent", "jPlay/" + BuildConfig.VERSION_NAME)
        when (connection.responseCode) {
          200 -> { connection.inputStream.use(read); return }
          301, 302, 303, 307, 308 -> url = URL(url, requireNotNull(connection.getHeaderField("Location")))
          else -> error("Download failed")
        }
      } finally { connection.disconnect() }
    }
    error("Too many redirects")
  }

  @Suppress("DEPRECATION")
  private fun verifyPackage(context: Context, apk: File, file: UpdateFile) {
    val pm = context.packageManager
    val current = pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES)
    val next = requireNotNull(pm.getPackageArchiveInfo(apk.absolutePath, PackageManager.GET_SIGNATURES))
    require(next.packageName == current.packageName && next.versionCode == file.code && next.versionName == file.version)
    val trusted = current.signatures.orEmpty().toSet()
    require(trusted.isNotEmpty() && trusted == next.signatures.orEmpty().toSet())
  }

  fun install(activity: Activity) {
    val info = JSONObject(state)
    if (info.getString("state") != "ready") return
    val version = info.getString("version")
    val apk = File(activity.cacheDir, "updates/jplay.apk")
    if (!apk.isFile) return status("error", version, message = "The update was cleared. Download it again.")
    try {
      if (!activity.packageManager.canRequestPackageInstalls()) {
        status("ready", version, message = "Allow updates from jPlay in Android settings. Return here and tap Install update again.")
        activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName)))
        return
      }
      status("ready", version)
      val uri = FileProvider.getUriForFile(activity, activity.packageName + ".updates", apk)
      activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    } catch (_: Exception) {
      status("ready", version, message = "Android could not open the installer. Check installation permissions and try again.")
    }
  }
}
