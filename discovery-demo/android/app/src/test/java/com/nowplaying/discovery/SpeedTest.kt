package com.nowplaying.discovery

import com.nowplaying.discovery.engine.SourceBuffering
import org.junit.Assert.*
import org.junit.Test
import org.json.JSONObject

class SpeedTest {
  @Test fun extractorUpdateDownloadsInParallelButCannotReplaceARunningArchive() {
    val workers = java.util.concurrent.Executors.newFixedThreadPool(3)
    val started = java.util.concurrent.CountDownLatch(1)
    val installing = java.util.concurrent.CountDownLatch(1)
    val release = java.util.concurrent.CountDownLatch(1)
    val seconds = java.util.concurrent.TimeUnit.SECONDS
    try {
      val update = ExtractorAccess.run {
        val future = workers.submit {
          ExtractorAccess.update { install ->
            started.countDown()
            install()
            installing.countDown()
            release.await(5, seconds)
          }
        }
        assertTrue(started.await(2, seconds))
        assertFalse(installing.await(80, java.util.concurrent.TimeUnit.MILLISECONDS))
        assertEquals("play", workers.submit<String> { ExtractorAccess.run { "play" } }.get(2, seconds))
        future
      }
      assertTrue(installing.await(2, seconds))
      val reader = workers.submit<String> { ExtractorAccess.run { "ready" } }
      assertThrows(java.util.concurrent.TimeoutException::class.java) {
        reader.get(80, java.util.concurrent.TimeUnit.MILLISECONDS)
      }
      release.countDown()
      update.get(2, seconds)
      assertEquals("ready", reader.get(2, seconds))
    } finally {
      release.countDown()
      workers.shutdownNow()
    }
  }

  @Test fun playLogCountsOnlyAudibleStartsInOrder() {
    val log = AudibleStarts()
    assertFalse(log.observe("a", false, false))
    assertTrue(log.observe("a", true, false))
    assertFalse(log.observe("a", false, false))
    assertFalse(log.observe("a", true, false))
    assertFalse(log.observe("missing", false, false))
    assertTrue(log.observe("b", true, false))
    assertTrue(log.observe("a", true, false))
    assertFalse(log.observe("a", false, true))
    assertTrue(log.observe("a", true, false))
  }

  @Test fun migrateLegacyOnceAndRememberDeletion() {
    val files = mutableMapOf<String, String?>()
    val migrated = SplitStateIo({ "old-$it" }, { it in files }, object : NativeStateCodec.Io {
      override fun get(key: String) = files[key]
      override fun put(key: String, value: String?) { files[key] = value }
    })
    assertEquals("old-native", migrated.get("native"))
    assertEquals("old-native", files["native"])
    migrated.put("native", "replacement")
    assertEquals("replacement", migrated.get("native"))
    migrated.put("native", null)
    assertNull(migrated.get("native"))
    assertEquals("old-library", migrated.get("library"))
  }

  @Test fun downloadHandoffIsBoundedAndValidated() {
    val shared = DownloadStreams()
    val offer = shared.begin("a")
    assertTrue(shared.active("a"))
    assertFalse(shared.active("other"))
    assertNull(shared.await("b", 10))
    offer("""{"url":"https://cdn.example/song","protocol":"https","acodec":"opus","vcodec":"none"}""")
    assertEquals("https://cdn.example/song", shared.await("a", 10)?.url)
    assertFalse(shared.active("a"))
    offer(null)
    assertNull(shared.await("a", 10))
    val bad = shared.begin("b")
    bad("""{"url":"https://cdn.example/playlist","protocol":"m3u8_native"}""")
    assertNull(shared.await("b", 10))
    bad(null)
  }

  @Test fun lateOfferWakesForegroundAndSurvivesFailedFallback() {
    val worker = java.util.concurrent.Executors.newSingleThreadExecutor()
    val player = java.util.concurrent.Executors.newSingleThreadExecutor()
    val started = java.util.concurrent.CountDownLatch(1)
    val finish = java.util.concurrent.CountDownLatch(1)
    try {
      val stream = Streams.Stream("https://cdn.example/song", emptyMap())
      val runs = StreamRuns(worker) { started.countDown(); finish.await(); null }
      val waiting = player.submit<Streams.Stream?> { runs.get("track") }
      assertTrue(started.await(2, java.util.concurrent.TimeUnit.SECONDS))
      runs.offer("other", stream)
      assertFalse(waiting.isDone)
      runs.offer("track", stream)
      assertEquals(stream, waiting.get(2, java.util.concurrent.TimeUnit.SECONDS))
      val cache = StreamCache()
      cache.put("track", stream, 100)
      cache.putFailure("track", 101)
      assertEquals(stream, cache.get("track", 102))
    } finally { finish.countDown(); player.shutdownNow(); worker.shutdownNow() }
  }

  @Test fun rendererBudget() {
    val guard = RendererRestarts()
    assertEquals(listOf(500L, 1000L, 2000L, null, null), List(5) { guard.nextDelay() })
  }

  @Test fun fastBufferOnlyForHealthyStarts() {
    val policy = SourceBuffering
    assertTrue(policy.fastStart(24000, 125))
    assertFalse(policy.fastStart(23999, 100))
    assertFalse(policy.fastStart(24000, 126))
  }

  @Test fun recentJobsKeepAllActiveAndBoundHistory() {
    val history = JobHistory()
    val removed = (1..200).flatMap { history.finish(it.toString(), it * 1000L) }
    assertEquals((1..150).map { it.toString() }, removed)
    assertFalse(history.recent("189", 200000))
    assertTrue(history.recent("200", 200000))
    assertTrue(history.recent("running", 200000))
  }

  @Test fun restoreOnlyNewerPositionForSameQueueSong() {
    val saved = JSONObject().put("savedAt", 3L).put("positionMs", 7L)
    fun position(id: String, time: Long) = JSONObject().put("id", id).put("savedAt", time).put("positionMs", 42L)
    assertEquals(7L, mergePosition(saved, "a", position("b", 4)).getLong("positionMs"))
    assertEquals(7L, mergePosition(saved, "a", position("a", 2)).getLong("positionMs"))
    assertEquals(42L, mergePosition(saved, "a", position("a", 4)).getLong("positionMs"))
  }
}
