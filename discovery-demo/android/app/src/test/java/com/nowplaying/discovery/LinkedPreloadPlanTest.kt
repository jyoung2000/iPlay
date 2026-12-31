package com.nowplaying.discovery

import com.nowplaying.discovery.engine.PlayQueue
import org.junit.Assert.*
import org.junit.Test

class LinkedPreloadPlanTest {
  private fun song(id: String, ready: Boolean = false, url: String? = page(id)) =
    MediaHub.Song(id, id, "Artist $id", null, null, 90000, ready, url)
  private fun page(id: String) = "https://soundcloud.com/fixtures/$id"

  @Test fun missingCatalogRowsUseKeysEvenBeforeThePhoneHasAProviderUrl() {
    val plan = LinkedPreloadPlan()
    val now = song("deezer:218", url = null)
    val rows = listOf(now, song("imported:private",url=null), song("held",url=null),
      song("local",ready=true), song("direct"), song("next",url=null), song("next",url=null))
    val cached: (String) -> String? = { if (it=="held") page(it) else null }
    val idle = plan.window(0, now, rows, cached, idle=true)!!
    assertEquals(listOf(page("held")), idle.prefixes)
    assertTrue(idle.keys.isEmpty())
    assertNull(plan.window(1, now, rows, cached, idle=false, canSubmit=false))
    val work = plan.window(2, now, rows, cached)!!
    assertEquals(listOf("deezer:218","next"), work.keys)
    assertEquals(listOf(page("direct")), work.urls)
    assertNull(plan.window(3, now, rows, cached))
    val jump = plan.window(4, song("next",url=null), (1..20).map { song("k$it",url=null) }, cached)!!
    assertEquals(listOf("next") + (1..10).map { "k$it" }, jump.keys)
    assertTrue(jump.urls.isEmpty())
    assertNull(plan.window(5, song("next",url=null), emptyList(), { page(it) }))
  }

  @Test fun idleWindowWarmsHeldCurrentAndNextWithoutSubmittingProviderJobs() {
    val now = song("current")
    val ahead = (1..13).map { song(it.toString(),ready=it==2) }
    val plan = LinkedPreloadPlan()
    val calls = mutableListOf<String>()
    repeat(6) {
      val work = plan.window(5,now,ahead,{ id -> if (id=="3") null else page(id) }, idle=true)
      if (work != null) {
        assertTrue(work.urls.isEmpty())
        calls.addAll(work.prefixes)
      }
    }
    assertEquals(listOf("current","1","4","5","6","7","8","9","10").map(::page),calls)
    assertEquals(listOf(page("3")),plan.window(7,now,ahead,{ id -> if (id=="3") null else page(id) })?.urls)
  }

  @Test fun slowServerAdmissionDoesNotLosePrefixesOrSubmitStaleTracks() {
    val plan = LinkedPreloadPlan()
    val cached: (String) -> String? = { if (it == "1") page(it) else null }
    val ahead = listOf(song("1"), song("2"))
    val warm = plan.window(1,song("0"),ahead,cached,idle=false,canSubmit=false)!!
    assertTrue(warm.urls.isEmpty())
    assertEquals(listOf(page("1")),warm.prefixes)
    val submit = plan.window(2,song("1"),ahead.drop(1),cached,idle=false,canWarm=false)!!
    assertTrue(submit.prefixes.isEmpty())
    assertEquals(listOf(page("2")),submit.urls)
  }

  @Test fun windowFollowsTheCurrentSongAndDoesNotCountItOrConsumeQueueState() {
    val rows = (0..16).map { song(it.toString()) }
    val q = PlayQueue<MediaHub.Song>({ it.id }, { true })
    q.set(rows, 3)
    val plan = LinkedPreloadPlan()
    val before = q.control()
    val first = q.preloadAhead(10)
    assertEquals(rows.slice(4..13), first)
    assertEquals(rows.slice(3..13).map { it.source }, plan.window(1, q.current, first) { null }?.urls)
    assertEquals(before, q.control())
    assertEquals(4, q.advance(false))
    assertEquals(listOf(page("14")), plan.window(2, q.current, q.preloadAhead(10)) { null }?.urls)
    q.set(rows, 15)
    assertEquals(listOf(rows.last()), q.preloadAhead(10))
  }

  @Test fun allTenDockerMatchesWarmOnceAndAChangedOrEvictedMatchIsReconsidered() {
    val rows = (1..14).map { song(it.toString()) }
    val plan = LinkedPreloadPlan()
    val cache = rows.associate { it.id to page("held-"+it.id) }.toMutableMap()
    val now = song("playing",ready=true)
    val warmed = (1L..5L).flatMap { time ->
      val work = plan.window(time, now, rows, cache::get)!!
      assertTrue(work.urls.isEmpty())
      assertEquals(2, work.prefixes.size)
      work.prefixes
    }
    assertEquals(rows.take(10).map { cache[it.id] }, warmed)
    assertNull(plan.window(6, now, rows, cache::get))
    cache.remove("2")
    cache["3"] = page("replaced")
    val changed = plan.window(7, now, rows, cache::get)!!
    assertEquals(listOf(page("2")),changed.urls)
    assertEquals(listOf(page("replaced")),changed.prefixes)
    assertNull(plan.window(8, null, rows, cache::get))
  }

  @Test fun rapidSkipsReplanFromTheNewestHeadAndDrainOnlyItsTenDistinctPrefixes() {
    val plan = LinkedPreloadPlan()
    val rows = (0 until 774).map { song(it.toString()) }
    val cache = rows.associate { it.id to page("held-"+it.id) }
    fun batch(i: Int) = plan.window(1234, rows[i], rows.drop(i), cache::get)
    assertEquals(listOf(cache["1"],cache["2"]), batch(0)!!.prefixes)
    // The first two ranges took longer than a burst of sixteen presses.
    val warmed = List(5) { batch(16)!!.prefixes }.flatten()
    assertEquals((17..26).map { cache[it.toString()] }, warmed)
    assertNull(batch(16))
    assertEquals(listOf(cache["27"]), batch(17)!!.prefixes)
    assertNull(batch(17))
    assertEquals(listOf(cache["773"]), batch(772)!!.prefixes)
    assertNull(batch(773))
  }

  @Test fun smallerDockerWorkerLimitDoesNotLeaveTheRestOfTheWindowOnCooldown() {
    val plan = LinkedPreloadPlan()
    val current = song("now", ready=true)
    val rows = (1..10).map { song(it.toString()) }
    val batch = plan.window(0, current, rows) { null }!!.urls
    plan.admitted(100, batch, 2)
    assertNull(plan.window(5_099, current, rows) { null })
    val remaining = plan.window(5_100, current, rows) { null }!!.urls
    assertEquals(batch.drop(2), remaining)
    plan.admitted(5_200, remaining, 0)
    assertNull(plan.window(15_000, current, rows) { null })
  }

  @Test fun aKeyOnlyOrStaleCarRowCanReuseThePreparedDockerSourceButNotAfterEviction() {
    val held = page("actual")
    val bare = song("next",url=null)
    val stale = song("next")
    assertEquals(held, bare.deckSource(held))
    assertEquals(held, stale.deckSource(held))
    assertNull(bare.deckSource(null))
    assertEquals(stale.source, stale.deckSource(null))
    assertEquals(stale.source, stale.copy(ready=true).deckSource(held))
    assertFalse(bare.ready)
  }

  @Test fun shufflePreloadsTheActualDealWithTheCueFirstWithoutReplayingHistory() {
    val rows = (0..14).map { song(it.toString(),ready=true) }
    val q = PlayQueue<MediaHub.Song>({ it.id }, { true }).apply { shuffle = true; playsOnce = true }
    q.set(rows, 0)
    q.arrangeRound(rows.reversed().map { it.id })
    q.advance(false)
    val before = q.control()
    val ahead = q.preloadAhead(10,rows[7])
    assertEquals(listOf(7,13,12,11,10,9,8,6,5,4).map { rows[it] },ahead)
    assertEquals(before,q.control())
    assertEquals(13,q.peekAfterEnd())
  }

  @Test fun prioritiesFollowTheQueueWithoutReissuingAnEarlierRequestWhenItsNeighborChanges() {
    val plan = LinkedPreloadPlan()
    val first = song("first")
    val second = song("second")
    val third = song("third")
    assertEquals(listOf(first.source, second.source), plan.window(10, first, listOf(second)) { null }?.urls)
    assertEquals(listOf(third.source), plan.window(20, second, listOf(third)) { null }?.urls)
    assertNull(plan.window(30, first, listOf(third)) { null })
    assertNull(plan.window(40, null, emptyList()) { null })
    assertNull(plan.window(50, first, listOf(first)) { null })
    val replacement = first.copy(source = page("replacement"))
    assertEquals(listOf(replacement.source), plan.window(60, replacement, listOf(third)) { null }?.urls)
    assertEquals(listOf(first.source), plan.window(90010, first, listOf(third)) { null }?.urls)
    assertEquals(listOf(first.source), LinkedPreloadPlan().window(70, first, listOf(first)) { null }?.urls)
  }

  @Test fun onlyTheActualNextRemoteFileWarmsAndLocalSongsNeverTriggerWork() {
    val plan = LinkedPreloadPlan()
    val cached = mapOf("remote" to page("matched"))
    val first = song("missing")
    val remote = song("remote", url = null)
    val local = song("local", ready = true)
    val work = plan.window(1, first, listOf(remote), cached::get)!!
    assertEquals(listOf(first.source), work.urls)
    assertEquals(listOf(page("matched")), work.prefixes)
    assertNull(plan.window(2, first, listOf(remote), cached::get))
    assertNull(plan.window(3, remote, listOf(local), cached::get))
    assertNull(plan.window(4, local, listOf(song("bad", url = "file:///private")), cached::get))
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
    assertEquals(listOf(remote, rows[2]), q.preloadAhead(10))
    cached.clear()
    assertEquals(2, q.peekAfterEnd())
    assertEquals(listOf(rows[2], remote), q.preloadAhead(10))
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
