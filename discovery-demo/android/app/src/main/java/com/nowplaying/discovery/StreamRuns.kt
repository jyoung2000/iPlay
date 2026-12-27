package com.nowplaying.discovery

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CompletableFuture

/**
 * FAST-PLAY-002. Owner: "I want to be able to play a song instantly when i click on it on all platforms".
 *
 * One yt-dlp run per source link at a time. A row warmed when it scrolled into view and the tap a
 * second later ask the same question; the tap joins the run already in flight and gets its answer
 * the moment it lands, instead of starting a second run and waiting the whole time again.
 *
 * A run that found nothing is forgotten, so a later tap may try again rather than inheriting a
 * failure for ever; a run that threw is treated as nothing found, never as a stuck entry.
 */
class StreamRuns(
  private val executor: java.util.concurrent.Executor = java.util.concurrent.Executor { it.run() },
  private val run: (String) -> Streams.Stream?,
) {
  private val inFlight = ConcurrentHashMap<String, CompletableFuture<Streams.Stream?>>()
  private val joined = ConcurrentHashMap<String, Int>()

  /** How many callers are waiting on a run for this link rather than starting their own. */
  fun waiting(url: String): Int = joined[url] ?: 0
  fun active(url: String) = inFlight.containsKey(streamIdentity(url))

  /** Publish validated download metadata even if a stream lookup is already busy. */
  fun offer(url: String, stream: Streams.Stream) {
    inFlight[streamIdentity(url)]?.complete(stream)
  }

  fun get(url: String): Streams.Stream? {
    val mine = CompletableFuture<Streams.Stream?>()
    val existing = inFlight.putIfAbsent(streamIdentity(url), mine)
    if (existing != null) {
      joined.merge(url, 1, Int::plus)
      return runCatching { existing.join() }.getOrNull()
    }
    try {
      executor.execute {
        try {
          if (!mine.isDone) mine.complete(runCatching { run(url) }.getOrNull())
        } finally {
          inFlight.remove(streamIdentity(url), mine)
        }
      }
    } catch (_: java.util.concurrent.RejectedExecutionException) {
      inFlight.remove(streamIdentity(url), mine)
      mine.complete(null)
    }
    return mine.join()
  }
}
