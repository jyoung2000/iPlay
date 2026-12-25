package com.nowplaying.discovery

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

class BridgeWorkersTest {
  private fun request(op: String, action: String = "") = JSONObject().put("op", op).put("action", action)

  @Test fun syncAndQueueControlsFinishWhenAllCatalogueThreadsAndBothCopiesAreBlocked() {
    val workers = BridgeWorkers(4)
    val started = CountDownLatch(7)
    val release = CountDownLatch(1)
    fun hold() {
      started.countDown()
      try { release.await() } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
    }
    try {
      repeat(4) { workers.providers.execute { hold() } }
      for (req in listOf(request("hub", "copy-saved"), request("save-list"), request("hub", "queue-audio"))) {
        workers.download(req, { hold(); JSONObject() }) {}
      }
      assertTrue(started.await(5, TimeUnit.SECONDS))
      val replies = LinkedBlockingQueue<JSONObject>()
      for (req in listOf(request("hub", "info"), request("hub", "sync"), request("jobs"), request("local"))) {
        workers.download(req, { JSONObject().put("ok", true) }) { replies.add(it) }
        assertEquals(true, replies.poll(5, TimeUnit.SECONDS)?.optBoolean("ok"))
      }
      workers.download(request("hub", "queue-audio"), { error("must not start a stale manifest") }) { replies.add(it) }
      assertTrue(replies.poll(5, TimeUnit.SECONDS)?.getString("error")?.contains("busy") == true)
      // Extra copies get a reply immediately instead of starting much later on another account.
      workers.download(request("hub", "copy-saved"), { JSONObject() }) { replies.add(it) }
      assertTrue(replies.poll(5, TimeUnit.SECONDS)?.getString("error")?.contains("Retry") == true)
    } finally {
      release.countDown()
      workers.shutdownNow()
    }
  }

  @Test fun slowHubRequestsDoNotHoldLocalChecksAndBridgeErrorsReachTheCaller() {
    val workers = BridgeWorkers(4)
    val started = CountDownLatch(2)
    val release = CountDownLatch(1)
    val replies = LinkedBlockingQueue<JSONObject>()
    try {
      repeat(2) {
        workers.download(request("hub", "work"), {
          started.countDown()
          release.await()
          JSONObject()
        }) {}
      }
      assertTrue(started.await(5, TimeUnit.SECONDS))
      workers.download(request("hub", "info"), { JSONObject().put("connected", true) }) { replies.add(it) }
      assertEquals(true, replies.poll(5, TimeUnit.SECONDS)?.optBoolean("connected"))
      for (req in listOf(request("hub", "copy-saved"), request("save-list"))) {
        workers.download(req, { error("Saved music limit reached.") }) { replies.add(it) }
        assertEquals("Saved music limit reached.", replies.poll(5, TimeUnit.SECONDS)?.optString("error"))
      }
    } finally {
      release.countDown()
      workers.shutdownNow()
    }
    workers.download(request("hub", "sync"), { JSONObject() }) { replies.add(it) }
    assertEquals("The downloader stopped.", replies.poll(5, TimeUnit.SECONDS)?.optString("error"))
  }
}
