package com.nowplaying.discovery

import android.content.Context
import java.io.File
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit.MILLISECONDS
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Start Python and load the extractor without contacting the provider. A different
 * track never queues behind a busy helper. The ordinary runner handles contention,
 * missing runtimes and non-public sources. StreamRuns already joins identical URLs.
 */
internal class ReadyExtractor(
  private val idleMs: Long = 120_000,
  private val timeoutMs: Long = 3_500,
  private val start: () -> Process,
) {
  private val lock = ReentrantLock()
  private var worker: Process? = null
  private var expiry: java.util.concurrent.Future<*>? = null

  private fun process(): Process {
    expiry?.cancel(false)
    return worker?.takeIf { it.isAlive } ?: start().also { worker = it }
  }

  private fun retire(p: Process) {
    if (worker === p) worker = null
    runCatching { p.destroyForcibly() }
  }

  private fun idle(p: Process) {
    expiry = timer.schedule({
      // Never block the watchdog thread behind an active request.
      if (!lock.tryLock()) return@schedule
      try {
        if (worker !== p) return@schedule
        worker = null
      } finally { lock.unlock() }
      // The idle process is detached. A fresh tap can start its replacement
      // while the old process closes its pipes.
      runCatching { p.destroyForcibly() }
    }, idleMs, MILLISECONDS)
  }

  fun prime() {
    if (!lock.tryLock()) return
    try { runCatching { idle(process()) } } finally { lock.unlock() }
  }

  fun close() = lock.withLock {
    expiry?.cancel(false)
    worker?.let { retire(it) }
  }

  fun lookup(url: String): String? {
    if (!HostedYouTube.accepts(url) || !lock.tryLock()) return null
    try {
      val p = runCatching { process() }.getOrNull() ?: return null
      val expired = java.util.concurrent.atomic.AtomicBoolean()
      val watchdog = timer.schedule({
        expired.set(true)
        p.destroyForcibly()
      }, timeoutMs, MILLISECONDS)
      val answer = try {
        p.outputStream.apply { write((url + "\n").toByteArray()); flush() }
        p.inputStream.bufferedReader().readLine()
      } catch (_: java.io.IOException) { null }
      finally { watchdog.cancel(false) }
      if (expired.get()) {
        retire(p)
        return "timeout"
      }
      if (answer == null || answer.length > 65536) {
        retire(p)
        return null
      }
      idle(p)
      return answer
    } finally { lock.unlock() }
  }

  companion object {
    private val timer = ScheduledThreadPoolExecutor(1) { task ->
      Thread(task, "jplay-extractor-timeout").apply { isDaemon = true }
    }.apply { removeOnCancelPolicy = true }
  }
}

/** Only anonymous lookups use this pipe. Signed-in runs keep their own cookie files. */
internal object PublicStreams {
  @Volatile private var extractor: ReadyExtractor? = null

  fun prepare(app: Context) {
    val home = File(app.noBackupFilesDir, "youtubedl-android")
    val python = File(home, "packages/python/usr")
    val executable = File(app.applicationInfo.nativeLibraryDir, "libpython.so")
    val archive = File(home, "yt-dlp/yt-dlp")
    val runner = ReadyExtractor {
      val script = app.assets.open("resolve-public.py").bufferedReader().use { it.readText() }
      val client = YtdlpClients.FAST.substringAfter("youtube:player_client=")
      ProcessBuilder(executable.path, "-sBu", "-c", script, archive.path, client).apply {
        directory(home)
        redirectError(ProcessBuilder.Redirect.to(File("/dev/null")))
        environment()["LD_LIBRARY_PATH"] = File(python, "lib").path
        environment()["PYTHONHOME"] = python.path
        environment()["SSL_CERT_FILE"] = File(python, "etc/tls/cert.pem").path
        environment()["TMPDIR"] = app.cacheDir.path
      }.start()
    }
    extractor = runner
    // A linked phone should not pay even the interpreter startup cost
    // unless the server actually needs it to fall back to local playback.
    if (!HubLink.automatic(app) && !youtubeBackoff.active("https://www.youtube.com")) runner.prime()
  }

  // Called under ExtractorAccess's write lock, before the zip can be replaced.
  fun invalidate() { extractor?.close() }
  fun lookup(url: String) = extractor?.lookup(url)
}
