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

  @Test fun reshufflingAnEntirelyRecentPlaylistStillChangesTheActualNextSong() {
    val times = mapOf("a" to 1L, "b" to 2L, "c" to 3L, "d" to 4L)
    val q = PlayQueue<String>({ it }, { true }, Random(7), shuffledAt = { times[it] },
      clock = { 10L }, shuffleWindowMs = 100L)
    q.set(times.keys.toList(), 3)
    q.shuffle = true
    assertEquals(0, q.peekNextPressed())
    q.reshuffle()
    assertEquals(1, q.peekNextPressed())
    assertEquals(1, q.advance(true))
    assertEquals(0, q.advance(false))
    assertEquals(2, q.advance(true))
    assertNull(q.advance(true))
  }
}
