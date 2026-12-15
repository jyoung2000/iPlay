package com.nowplaying.discovery

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import java.net.URI
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * YT-COOKIES-001: the app's one [YtCookieStore], sealed with an AES-GCM key that lives in the Android Keystore (it
 * cannot be read out of the phone; it survives app updates and is deleted with the app). Initialised by whichever
 * starts first, the Activity or the playback service, so the car's playback has the sign-in with the phone app closed.
 * Nothing here logs a cookie: only whether a sign-in was used.
 */
object YtCookies {
  private const val TAG = "AirwaveYtCookies"
  private const val ALIAS = "jplay_youtube_cookies_v1"
  @Volatile private var store: YtCookieStore? = null
  /**
   * YT-COOKIES-RUNTIME-001: `quickjs:<path>` for yt-dlp's `--js-runtimes`, or null. Signed in, YouTube's stream links
   * need a JavaScript challenge solved; QuickJS ships with the app as libqjs.so (see jniLibs/README-qjs.md).
   */
  @Volatile var js: String? = null
    private set
  private val YOUTUBE = setOf("youtu.be", "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com")

  /** YT-SIGNIN-FAST-001: yt-dlp's own cache (solved player challenges) for signed-in runs, in the app's cache folder. */
  @Volatile var cacheDir: String? = null

  fun init(context: Context) {
    AgeGated.init(context)
    if (cacheDir == null) cacheDir = java.io.File(context.cacheDir, "yt-dlp").absolutePath
    if (js == null) js = java.io.File(context.applicationInfo.nativeLibraryDir, "libqjs.so").takeIf { it.canExecute() }?.let { "quickjs:${it.absolutePath}" }
    if (store != null) return
    synchronized(this) {
      if (store == null) store = YtCookieStore(context.applicationContext.noBackupFilesDir, KeystoreVault)
    }
  }

  fun status(): YtCookieStore.Status = store?.status() ?: YtCookieStore.Status(false)
  fun save(text: String): Pair<YtCookieStore.Status?, String?> =
    store?.save(text) ?: (null to "jPlay is still starting. Try again in a moment.")
  fun clear() { store?.clear() }

  /**
   * YT-COOKIES-TEST-001: does YouTube accept the saved sign-in for an age-restricted video? Runs yt-dlp once (twice
   * only when the first test video is gone); blocking, call off the main thread. A working run keeps any cookies
   * YouTube refreshed, exactly as playback does.
   */
  fun test(context: Context): YtCookieCheck.Result {
    init(context)
    val s = store ?: return YtCookieCheck.Result(YtCookieCheck.Verdict.NONE, YtCookieCheck.message(YtCookieCheck.Verdict.NONE))
    if (!s.hasCookies()) return YtCookieCheck.Result(YtCookieCheck.Verdict.NONE, YtCookieCheck.message(YtCookieCheck.Verdict.NONE))
    if (!Downloads.awaitReady(context, 120_000)) return YtCookieCheck.Result(YtCookieCheck.Verdict.SETUP, YtCookieCheck.message(YtCookieCheck.Verdict.SETUP))
    var last = YtCookieCheck.Result(YtCookieCheck.Verdict.OTHER, YtCookieCheck.message(YtCookieCheck.Verdict.OTHER))
    for (video in YtCookieCheck.VIDEOS) {
      val run = s.open() ?: return YtCookieCheck.Result(YtCookieCheck.Verdict.NONE, "The saved YouTube sign-in could not be read. Paste your cookies again.")
      var ok = false
      try {
        val (done, output) = try {
          val r = YoutubeDLRequest(video)
          for ((k, v) in YtCookieCheck.options(run.path, js)) if (v == null) r.addOption(k) else r.addOption(k, v)
          val res = ExtractorAccess.run { YoutubeDL.getInstance().execute(r) }
          (res.exitCode == 0 && res.out.isNotBlank()) to (res.out + "\n" + res.err)
        } catch (e: Exception) {
          false to (e.message ?: e.javaClass.simpleName)
        }
        last = YtCookieCheck.result(done, output)
        ok = last.ok
      } finally {
        s.close(run, keep = ok)
      }
      Log.i(TAG, "sign-in test: ${last.verdict}")
      if (last.verdict != YtCookieCheck.Verdict.GONE) break
    }
    return last
  }

  /** True for the links the sign-in is for. Other sources never get YouTube's cookies. */
  fun forUrl(url: String): Boolean = runCatching { URI(url).host?.lowercase() }.getOrNull() in YOUTUBE

  /** A private cookies.txt for one run on a YouTube [url], or null. Always [close] it in a finally. */
  fun openFor(url: String): YtCookieStore.Run? {
    val s = store ?: return null
    if (!forUrl(url) || !s.hasCookies()) return null
    return s.open()?.also { Log.i(TAG, "signed-in run") }
  }
  fun close(run: YtCookieStore.Run?, keep: Boolean) { if (run != null) store?.close(run, keep) }

  /** Runs [block] with a private cookies.txt path for a YouTube [url], or null (no sign-in, or another source). */
  fun <T> withFileFor(url: String, block: (String?) -> T): T {
    val s = store
    if (s == null || !forUrl(url) || !s.hasCookies()) return block(null)
    return s.withFile { path ->
      if (path != null) Log.i(TAG, "signed-in run")
      block(path)
    }
  }

  private object KeystoreVault : YtCookieStore.Vault {
    private const val IV = 12

    private fun key(): SecretKey {
      val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
      val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      gen.init(
        KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .build(),
      )
      return gen.generateKey()
    }

    override fun encrypt(plain: ByteArray): ByteArray {
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.ENCRYPT_MODE, key())
      return byteArrayOf(1) + c.iv + c.doFinal(plain)
    }

    override fun decrypt(sealed: ByteArray): ByteArray {
      require(sealed.size > 1 + IV && sealed[0] == 1.toByte()) { "unknown cookie file" }
      val c = Cipher.getInstance("AES/GCM/NoPadding")
      c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 1, IV))
      return c.doFinal(sealed, 1 + IV, sealed.size - 1 - IV)
    }
  }
}
