package com.nowplaying.discovery

import java.io.File
import java.util.UUID

/**
 * YT-COOKIES-001: the listener's YouTube sign-in, kept so it "persists and stays".
 *
 * Stored encrypted ([Vault]) in the app's no-backup folder: it survives restarts and app updates, never leaves the
 * phone in a backup, and is only ever decrypted into a private file for the length of one yt-dlp run. yt-dlp rewrites
 * that file when YouTube refreshes a cookie; a refreshed file that still holds a sign-in is stored back, so the session
 * keeps working instead of going stale. The page can ask whether a sign-in is saved, never for the cookies themselves.
 */
class YtCookieStore(
  private val dir: File,
  private val vault: Vault,
  private val now: () -> Long = System::currentTimeMillis,
) {
  interface Vault {
    fun encrypt(plain: ByteArray): ByteArray
    fun decrypt(sealed: ByteArray): ByteArray
  }

  data class Status(val saved: Boolean, val count: Int = 0, val savedAt: Long? = null, val expiresAt: Long? = null, val problem: String? = null)

  private val lock = Any()
  private val file get() = File(dir, "yt-cookies.bin")
  private val runs get() = File(dir, "ytc-run")
  /** Bumped by every save or removal, so a run's refreshed file never overwrites what the listener did meanwhile. */
  @Volatile private var version = 0L

  /** Saves the pasted cookies. Returns the new status, or an error message the listener can act on. */
  fun save(input: String): Pair<Status?, String?> {
    return when (val p = YtCookieText.parse(input, now())) {
      is YtCookieText.Parsed.Error -> null to p.message
      is YtCookieText.Parsed.Ok -> {
        synchronized(lock) { write(p.text); version++ }
        status() to null
      }
    }
  }

  fun clear() {
    synchronized(lock) { file.delete(); version++ }
    runs.listFiles()?.forEach { it.delete() }
  }

  fun status(): Status {
    val text = synchronized(lock) { read() } ?: return if (file.isFile) {
      Status(false, problem = "The saved YouTube sign-in could not be read on this device. Paste your cookies again.")
    } else Status(false)
    val s = YtCookieText.summary(text, now()) ?: return Status(false, problem = "The saved YouTube sign-in has expired. Paste fresh cookies.")
    return Status(true, s.count, file.lastModified(), s.authExpiresAt)
  }

  fun hasCookies(): Boolean = file.isFile

  /**
   * Runs [block] with the path of a private cookies.txt for one yt-dlp run, or null when none is saved. The file is
   * deleted afterwards; if yt-dlp refreshed it and it still holds a sign-in, the refreshed cookies are stored.
   */
  fun <T> withFile(block: (String?) -> T): T {
    val run = open() ?: return block(null)
    try {
      return block(run.path).also { close(run, keep = true) }
    } finally {
      close(run, keep = false)
    }
  }

  /** One run's private cookies.txt; pass it to [close] when the run is over (in a finally). */
  class Run internal constructor(val path: String, internal val before: String, internal val seen: Long, internal val owner: YtCookieStore) {
    internal var closed = false
  }

  /** The private file for one run, or null when no sign-in is saved (or it cannot be read). */
  fun open(): Run? {
    val (text, seen) = synchronized(lock) { read() to version }
    if (text == null) return null
    runs.mkdirs()
    val f = File(runs, "${UUID.randomUUID()}.txt")
    return try {
      f.writeText(text)
      private(f)
      Run(f.absolutePath, text, seen, this)
    } catch (e: Exception) {
      f.delete(); null
    }
  }

  /** Deletes the run's file; with [keep], first stores what YouTube refreshed in it (see [withFile]). */
  fun close(run: Run, keep: Boolean) {
    if (run.closed || run.owner !== this) return
    run.closed = true
    val f = File(run.path)
    try { if (keep) keepRefreshed(f, run.before, run.seen) } finally { f.delete() }
  }

  private fun keepRefreshed(f: File, before: String, seen: Long) {
    val after = runCatching { f.readText() }.getOrNull() ?: return
    if (after == before) return
    val p = YtCookieText.parse(after, now()) as? YtCookieText.Parsed.Ok ?: return
    synchronized(lock) {
      if (version != seen) return
      if (p.text != read()) write(p.text)
    }
  }

  private fun read(): String? {
    val f = file
    if (!f.isFile) return null
    return runCatching { String(vault.decrypt(f.readBytes()), Charsets.UTF_8) }.getOrNull()
  }

  private fun write(text: String) {
    dir.mkdirs()
    val tmp = File(dir, "yt-cookies.bin.tmp")
    tmp.writeBytes(vault.encrypt(text.toByteArray(Charsets.UTF_8)))
    private(tmp)
    if (!tmp.renameTo(file)) { file.delete(); check(tmp.renameTo(file)) { "Could not store the YouTube sign-in." } }
  }

  private fun private(f: File) {
    f.setReadable(false, false); f.setReadable(true, true)
    f.setWritable(false, false); f.setWritable(true, true)
  }
}
