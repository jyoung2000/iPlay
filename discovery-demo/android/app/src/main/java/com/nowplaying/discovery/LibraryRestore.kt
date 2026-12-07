package com.nowplaying.discovery

import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future

/**
 * RESTORE-OFF-MAIN-001 (audit item 10): decoding and validating the saved library — reading several
 * preference records, checking their JSON and turning them into songs and playlists — reads disk and burns
 * CPU, so it belongs on a worker rather than the main looper. The decoded snapshot is committed on the main
 * thread only while the live library's revision still matches the value captured before the read: a page
 * push that landed during the read holds newer data, so the stale snapshot is dropped instead of clobbering
 * it. Nothing here plays audio, and the last queue stays available on its own ([NativeLibraryState]).
 */
internal object LibraryRestore {
  /**
   * Runs [decode] on [worker]; when it yields a snapshot, calls [commit] on [main] only if [revision] has
   * not changed since the decode began. A decode that returns null or throws is dropped. Returns a [Future]
   * that completes once the attempt is decided; the caller is never handed the decode's failure.
   */
  fun <T : Any> run(
    worker: ExecutorService,
    main: Executor,
    revision: () -> Long,
    decode: () -> T?,
    commit: (T) -> Unit,
  ): Future<*> {
    val started = revision()
    return worker.submit {
      val snapshot = runCatching { decode() }.getOrNull()
      if (snapshot != null) main.execute {
        // Commit only while no live push replaced the library during the read.
        if (revision() == started) runCatching { commit(snapshot) }
      }
    }
  }
}
