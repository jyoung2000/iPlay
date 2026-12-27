package com.nowplaying.discovery

import org.json.JSONObject
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Owned by one WebView host. Provider requests can take longer than a full sync interval. */
internal class BridgeWorkers(providerThreads: Int) {
  val providers = Executors.newFixedThreadPool(providerThreads)

  // Never run work inline on the JavaScript bridge. Release idle threads on a paused phone.
  private fun workers(count: Int, backlog: Int) = ThreadPoolExecutor(
    count, count, 30L, TimeUnit.SECONDS,
    if (backlog == 0) SynchronousQueue<Runnable>() else ArrayBlockingQueue<Runnable>(backlog),
  ).apply { allowCoreThreadTimeOut(true) }

  private val controls = workers(2, 128)
  private val hub = workers(2, 16)
  // Interactive catalog recovery should not wait for a long poll or a background fill.
  // Bound queued prefixes so a slow server cannot leave a backlog of outdated requests.
  private val catalog = workers(2, 2)
  // A copy can span several minutes. Never leave a stale copy waiting across a re-pair.
  private val copies = workers(2, 0)
  private val queueAudio = workers(1, 0)

  fun download(request: JSONObject, handle: () -> JSONObject, reply: (JSONObject) -> Unit) {
    val executor = when (request.optString("op")) {
      "save-list" -> copies
      "hub" -> when (request.optString("action")) {
        "copy-saved" -> copies
        "queue-audio" -> queueAudio
        "youtube-public" -> if (request.optJSONObject("payload")?.optBoolean("background") == true) hub else catalog
        "info", "session-control", "config", "show" -> controls
        else -> hub
      }
      else -> controls
    }
    try {
      executor.execute {
        val result = try { handle() } catch (e: Exception) {
          JSONObject().put("error", e.message ?: e.javaClass.simpleName)
        }
        reply(result)
      }
    } catch (_: RejectedExecutionException) {
      val reason = when {
        executor.isShutdown -> "The downloader stopped."
        executor === copies -> "Other music copies are running. Retry when one finishes."
        else -> "The music service is busy. Try again shortly."
      }
      reply(JSONObject().put("error", reason))
    }
  }

  fun shutdownNow() {
    providers.shutdownNow()
    controls.shutdownNow()
    hub.shutdownNow()
    catalog.shutdownNow()
    copies.shutdownNow()
    queueAudio.shutdownNow()
  }
}
