package com.nowplaying.discovery

import com.nowplaying.discovery.engine.PlayQueue
import org.junit.Assert.*
import org.junit.Test

class LinkedPreloadPlanTest {
  private fun song(id: String, ready: Boolean = false, url: String? = page(id)) =
    MediaHub.Song(id, id, "Artist $id", null, null, 90000, ready, url)
  private fun page(id: String) = "https://soundcloud.com/fixtures/$id"

  @Test fun prioritiesFollowTheQueueWithoutReissuingAnEarlierRequestWhenItsNeighborChanges() {
    val plan = LinkedPreloadPlan()
    val first = song("first")
    val second = song("second")
    val third = song("third")
    assertEquals(listOf(first.source, second.source), plan.take(10, first, second) { null }?.urls)
    assertEquals(listOf(third.source), plan.take(20, second, third) { null }?.urls)
    assertNull(plan.take(30, first, third) { null })
    assertNull(plan.take(40, null, null) { null })
    assertNull(plan.take(50, first, first) { null })
    val replacement = first.copy(source = page("replacement"))
    assertEquals(listOf(replacement.source), plan.take(60, replacement, third) { null }?.urls)
    assertEquals(listOf(first.source), plan.take(90010, first, third) { null }?.urls)
    assertEquals(listOf(first.source), LinkedPreloadPlan().take(70, first, first) { null }?.urls)
  }

  @Test fun onlyTheActualNextRemoteFileWarmsAndLocalSongsNeverTriggerWork() {
    val plan = LinkedPreloadPlan()
    val cached = mapOf("remote" to page("matched"))
    val first = song("missing")
    val remote = song("remote", url = null)
    val local = song("local", ready = true)
    val work = plan.take(1, first, remote, cached::get)!!
    assertEquals(listOf(first.source), work.urls)
    assertEquals(page("matched"), work.warm)
    assertNull(plan.take(2, first, remote, cached::get))
    assertNull(plan.take(3, remote, local, cached::get))
    assertNull(plan.take(4, local, song("bad", url = "file:///private"), cached::get))
  }

  @Test fun phoneAndServerFilesAreEquallyAvailableInTheSharedDeal() {
    val cached = mutableMapOf("remote" to page("matched"))
    val q = PlayQueue<MediaHub.Song>({ it.id }, { it.heldForPlayback(cached::get) },
      canStream = { it.source != null }).apply { playsOnce = true; shuffle = true }
    val remote = song("remote", url = null)
    val rows = listOf(song("missing"), remote, song("local", ready = true))
    q.stageLinked(rows)
    assertEquals("remote", q.current?.id)
    assertFalse(remote.ready)
    q.set(rows, 0)
    assertEquals(1, q.peekAfterEnd())
    assertEquals(listOf(0, 1, 2), q.roundTimeline())
    cached.clear()
    assertEquals(2, q.peekAfterEnd())
    cached["remote"] = page("other")
    assertEquals(1, q.advance(false))
    assertEquals(2, q.advance(false))
    assertNull(q.advance(false))
  }

  @Test fun timedOutAutoAdvanceIsServiceOnlyAndNeverWrapsOrConsumesRepeat() {
    val q = PlayQueue<String>({ it }, { it == "held" }, canStream = { true })
    q.set(listOf("waiting", "held"), 0)
    assertFalse(q.advancePastStall(14_999, true, true, false))
    assertFalse(q.advancePastStall(15_000, false, true, false))
    assertFalse(q.advancePastStall(15_000, true, true, true))
    assertFalse(q.advancePastStall(15_000, true, false, false))
    q.repeat = PlayQueue.Repeat.ONCE
    assertFalse(q.advancePastStall(15_000, true, true, false))
    assertEquals(PlayQueue.Repeat.ONCE, q.repeat)
    q.repeat = PlayQueue.Repeat.OFF
    assertEquals(0, q.index)
    assertTrue(q.advancePastStall(15_000, true, true, false))
    assertEquals("held", q.current)
    assertFalse(q.advancePastStall(120_000, true, true, false))
    assertEquals("held", q.current)
  }

  @Test fun unresolvedNextRowsKeepTheirTurnAheadOfLaterFiles() {
    val q = PlayQueue<String>({ it }, { it == "held" }, canStream = { true })
    q.set(listOf("waiting", "stream", "held"), 0)
    assertFalse(q.advancePastStall(15_000, true, true, false))
    assertTrue(q.advancePastStall(120_000, true, true, false))
    assertEquals("stream", q.current)
    assertEquals(2, q.peekAfterEnd())
  }
}
