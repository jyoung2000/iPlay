package com.nowplaying.discovery.engine

import kotlin.random.Random
import org.junit.Assert.*
import org.junit.Test

class ShuffleContinuityTest {
  private fun queue(mark: (String) -> Unit = {}) = PlayQueue<String>(
    keyOf = { it }, identityOf = { it.substringAfter('|') },
    isPlayable = { it != "stream" && it != "pending" },
    canStream = { it == "stream" }, random = Random(7), onShuffled = mark,
  ).apply { playsOnce = true; shuffle = true }

  @Test fun aTemporaryPageSnapshotCannotReopenPlayedCarSongs() {
    val q = queue()
    val songs = listOf("a", "b", "c", "d", "e", "f")
    q.set(songs.map { "list|$it" }, 0)
    q.advance(true)
    q.advance(false)
    q.set(listOf("c", "x", "y", "z"), 0)
    q.set(songs, 2)
    assertEquals(listOf("d", "e", "f"), generateSequence { q.advance(true)?.let { q.current } }.take(6).toList())
    assertNull(q.advance(false))
  }

  @Test fun refreshingTheCurrentTrackDoesNotRecordAnotherPlay() {
    val marks = mutableListOf<String>()
    val q = queue { marks.add(it) }
    q.set(listOf("list|a", "list|b"), 0)
    q.set(listOf("a", "b"), 0)
    assertEquals(listOf("list|a"), marks)
  }

  @Test fun initialSelectionIsVisibleButUnplayedUntilChosen() {
    val q = queue()
    val songs = listOf("a", "b", "c")
    q.stage(songs)
    assertEquals("a", q.current)
    assertTrue(q.playedForPage().isEmpty())
    q.set(songs, 1)
    assertEquals(listOf("b"), q.playedForPage())
    assertEquals(0, q.advance(false))
    assertEquals(2, q.advance(true))
    assertNull(q.advance(false))
  }

  @Test fun theCarShowsTheSameNextTrackThatWillPlay() {
    val q = queue()
    q.set(listOf("a", "pending", "stream", "local"), 0)
    val shown = q.roundTimeline(canFollow = { true })
    assertEquals(q.peekNextPressed(), shown[shown.indexOf(q.index) + 1])
    assertEquals(3, q.advance(false))
    assertEquals(2, q.advance(true))
    assertEquals(1, q.advanceFetchable { true })
    assertNull(q.advance(true))
  }

  @Test fun resumingAfterIdleFinishesTheSameRound() {
    val q = queue()
    q.set(listOf("a", "b", "c", "d"), 0)
    q.advance(false)
    q.newSession()
    assertEquals(2, q.advance(true))
    assertEquals(3, q.advance(false))
    assertNull(q.advance(true))
  }

  @Test fun theOldPhoneCueCannotBypassAHeardMarkFromDocker() {
    val q = PlayQueue<String>({ it }, { true }, heardBefore = { it == "heard" })
    q.shuffle = true
    q.set(listOf("now", "heard", "new"), 0)
    assertTrue(q.alreadyPlayed("heard"))
    assertFalse(q.alreadyPlayed("new"))
    assertEquals(2, q.advance(false))
  }

  @Test fun removingAPausedSelectionStagesTheNextUnheardSongWithoutStartingANewRound() {
    val q = PlayQueue<String>({ it }, { true }, heardBefore = { it == "peer" })
    q.playsOnce = true
    q.shuffle = true
    q.set(listOf("a", "b", "c"), 0)
    q.advance(true)
    q.stageLinked(listOf("peer", "a", "c", "d"))
    assertTrue(q.staged)
    assertEquals("c", q.current)
    assertEquals(listOf("a", "b"), q.playedForPage())
    q.stageLinked(listOf("peer", "a", "b", "c", "d"))
    q.select(q.index)
    assertEquals(4, q.advance(false))
    assertNull(q.advance(true))
  }

  @Test fun aPhoneCueSelectsTheExistingCarRowByRecording() {
    val q = queue()
    q.set(listOf("list|a", "list|b", "list|c"), 0)
    val shown = q.roundTimeline(cued = "c")
    assertEquals(2, shown[shown.indexOf(q.index) + 1])
    assertTrue(q.selectIdentity("c"))
    assertEquals("list|c", q.current)
    assertEquals(1, q.advance(false))
    assertNull(q.advance(true))
  }

  @Test fun reshufflingAnEntirelyRecentPlaylistWaitsForFreshStreamsAndDownloads() {
    val times = mapOf("a" to 1L, "b" to 2L, "c" to 3L, "d" to 4L)
    val q = PlayQueue<String>({ it }, { it in times }, Random(7), shuffledAt = { times[it] }, canStream = { it == "stream" },
      clock = { 10L }, shuffleWindowMs = 100L)
    q.set(times.keys.toList(), 3)
    q.shuffle = true
    assertNull(q.peekNextPressed())
    q.reshuffle()
    assertNull(q.peekAfterEnd())
    assertNull(q.advanceFetchable { true })
    q.insertSpaced(listOf("stream", "download"))
    assertEquals("stream", q.items[q.advance(false)!!])
    assertEquals("download", q.items[q.advanceFetchable { true }!!])
    assertNull(q.advance(true))
  }

  @Test fun staleCopiesAndRestartsCannotEraseADockerHeardFlag() {
    data class Row(val id: String, val heard: Boolean = false)
    fun rows() = PlayQueue<Row>({ it.id }, { true }, heardBefore = { it.heard }).apply { shuffle = true }
    val q = rows()
    q.set(listOf(Row("now"), Row("peer")), 0)
    q.refresh(listOf(Row("now"), Row("peer", true)))
    q.refresh(listOf(Row("now"), Row("peer")))
    assertNull(q.advance(false))
    q.stageLinked(listOf(Row("peer"), Row("fresh")))
    assertEquals("fresh", q.current?.id)
    val back = rows()
    back.restore(q.items, q.control())
    back.set(q.items + Row("now"), back.index)
    assertNull(back.advance(true))
    assertTrue(back.alreadyPlayed("peer"))
    assertTrue(back.alreadyPlayed("now"))
    back.insertSpaced(listOf(Row("next")))
    assertEquals("next", back.items[back.advance(false)!!].id)
  }

  @Test fun onlyMatchingIdlePreviewSupersedesStalePeerFlagsWithoutReopeningLocalPlays() {
    data class Row(val id: String, val heard: Boolean = false)
    fun linked() = PlayQueue<Row>({ it.id }, { true }, heardBefore = { it.heard },
      keepDiscoverOrder = { true }).apply { playsOnce = true; shuffle = true }
    val q = linked()
    q.set(listOf(Row("local"), Row("peer", true), Row("outside", true)), 0)
    val restored = linked()
    restored.restore(q.items, q.control())
    val rows = listOf(Row("peer"), Row("local"), Row("fresh"), Row("outside"))
    restored.stageLinked(rows, listOf("peer", "wrong"))
    assertEquals("fresh", restored.current?.id)
    restored.stageLinked(rows, listOf("peer", "local", "fresh"))
    assertEquals("peer", restored.current?.id)
    assertEquals(listOf("fresh"), restored.preloadAhead(4).map { it.id })
    assertTrue(restored.alreadyPlayed("local"))
    assertTrue(restored.alreadyPlayed("outside"))
    restored.stageLinked(listOf(Row("peer", true)) + rows.drop(1), listOf("peer", "local"))
    assertEquals("fresh", restored.current?.id)
  }

  @Test fun repeatedRefillsAcrossAFullDriveNeverReopenOldRows() {
    val seen = linkedSetOf<String>()
    var q = queue()
    q.set(listOf("start"), 0)
    seen += "start"
    repeat(32) { batch ->
      val added = (1..10).map { "track-$batch-$it" }
      q.insertSpaced(added)
      repeat(10) { step ->
        val i = q.advance(pressed = step % 2 == 0)!!
        assertTrue("batch $batch replayed " + q.current, seen.add(q.items[i]))
      }
      assertNull(q.advance(false))
      assertNull(q.advance(true))
      val saved = q.control()
      val old = q.items
      q = queue().apply { restore(old, saved); newSession(); reshuffle() }
      assertNull(q.advanceFetchable { true })
    }
    assertEquals(321, seen.size)
  }

  @Test fun stagedAndLegacyQueuesCannotInventAForwardPressAfterAnExhaustedRound() {
    val q = queue()
    val songs = listOf("a", "b", "c")
    q.set(songs, 0)
    repeat(2) { assertNotNull(q.advance(true)) }
    val legacy = q.control().copy(index = 0, trail = emptyList())
    q.stageLinked(songs)
    assertNull(q.peekAfterEnd())
    assertNull(q.advance(true))
    q.restore(songs, legacy)
    assertNull(q.peekAfterEnd())
    assertNull(q.advance(true))
  }
}
