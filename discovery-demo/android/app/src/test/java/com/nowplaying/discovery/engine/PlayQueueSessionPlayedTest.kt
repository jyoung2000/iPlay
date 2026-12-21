package com.nowplaying.discovery.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

/**
 * SESSION-PLAYED-001 (owner, 2026-11-28: Next at the end of a shuffled round opens a new round): a song that has
 * played this session must not come back while another queue song has never played, including songs added mid-round.
 * The property oracle is ShuffleNoReplayPropertyTest; these pin the concrete cases it found.
 */
class PlayQueueSessionPlayedTest {
  private fun queue(seed: Int) = PlayQueue<String>(
    keyOf = { it },
    isPlayable = { true },
    random = Random(seed),
  ).apply { shuffle = true }

  @Test fun aSongAddedMidRoundPlaysBeforeAnyRepeat() {
    for (seed in 1..60) {
      val q = queue(seed)
      var items = listOf("a", "b", "c")
      q.set(items, 0)
      val played = mutableListOf(q.current!!)
      q.advance(pressed = true)?.let { played += items[it] }
      items = items + "t"
      q.set(items, items.indexOf(q.current!!))
      var presses = 0
      while ("t" !in played) {
        assertTrue("seed $seed: t never came up, played $played", presses++ < 10)
        val i = q.advance(pressed = true)
        assertNotNull("seed $seed: Next found nothing with t unplayed", i)
        val k = items[i!!]
        assertTrue("seed $seed: replayed $k before t, played $played", k !in played)
        played += k
      }
    }
  }

  @Test fun aSongAddedAfterAFullRoundPlaysBeforeAnyRepeat() {
    for (seed in 1..60) {
      val q = queue(seed)
      var items = listOf("a", "b")
      q.set(items, 0)
      q.advance(pressed = true) // b; the round is now used up
      q.advance(pressed = true) // Next opens a new round: a repeat is allowed here, every song has played
      items = items + "t"
      q.set(items, items.indexOf(q.current!!))
      val next = q.advance(pressed = true)
      assertNotNull("seed $seed: Next found nothing", next)
      assertEquals("seed $seed: the new song plays before a repeat", "t", items[next!!])
    }
  }

  @Test fun songsPlayedInEarlierRoundsStayPlayedAfterARestart() {
    for (seed in 1..60) {
      val q = queue(seed)
      var items = listOf("a", "b")
      q.set(items, 0)
      q.advance(pressed = true) // b; the round is used up
      q.advance(pressed = true) // Next opens a new round: a and b have both played
      val saved = q.control()
      assertTrue("seed $seed: the save names every song played, got ${saved.played}", saved.played.containsAll(items))
      // The process dies; a new queue is restored from the save, then a song is added.
      val back = queue(seed + 1000)
      items = items + "t"
      back.restore(items, saved)
      val next = back.advance(pressed = true)
      assertNotNull("seed $seed: Next found nothing", next)
      assertEquals("seed $seed: the new song plays before a repeat after a restart", "t", items[next!!])
    }
  }

  @Test fun anOlderSaveWithoutAPlayedListStillRestores() {
    val q = queue(1)
    q.restore(listOf("a", "b", "c"), PlayQueue.Control(0, PlayQueue.Repeat.OFF, true, listOf("a", "b", "c"), listOf("a", "b", "c"), listOf("a")))
    assertEquals("a", q.current)
    assertEquals(listOf("a"), q.control().played)
  }

  @Test fun aNewSessionForgetsEarlierPlaysButTheCurrentSongCountsAsPlayed() {
    for (seed in 1..60) {
      val q = queue(seed)
      q.set(listOf("a", "b", "c"), 0)
      q.advance(pressed = true)
      q.advance(pressed = true)
      val before = q.current!!
      q.newSession()
      assertEquals("seed $seed: the song now current is the only one played this session", listOf(before), q.control().played)
      assertEquals("seed $seed: the shuffle round survives idle", setOf("a", "b", "c"), q.control().heard.toSet())
      assertNull(q.advance(pressed = true))
      assertEquals("seed $seed: the current song does not change", before, q.current)
    }
  }

  @Test fun neitherAutomaticAdvanceNorNextReplaysAShuffledRoundButRepeatAllDoes() {
    for (seed in 1..60) {
      val q = queue(seed)
      q.set(listOf("a", "b", "c"), 0)
      repeat(2) { assertNotNull("seed $seed: a song of the round", q.advance(pressed = false)) }
      assertNull("seed $seed: automatic advance waits at the end of the round", q.advance(pressed = false))
      // AA-SHUFFLE-NO-REPEAT-001 (owner, 2026-12-04): Next asks for new songs rather than replaying, any list.
      assertNull("seed $seed: Next does not replay", q.advance(pressed = true))
      q.repeat = PlayQueue.Repeat.ALL
      assertNotNull("seed $seed: Repeat all opens the next round", q.advance(pressed = true))
    }
  }

  // AA-SHUFFLE-NO-REPEAT-001 (phone, 2026-12-04): a page cue planned before the engine moved on brought one song back three
  // times. EnginePlayer refuses any cue for which alreadyPlayed is true.
  // AA-SHUFFLE-NO-REPEAT-001 (phone, 2026-12-04): the phone app opened mid-drive and its page pushed its own copy of
  // the queue, which shared under half of the engine's songs (the engine had appended top-ups). set() took it for
  // another playlist, forgot every song played, and the car's Next replayed 13 songs heard minutes before.
  @Test fun aPushThatKeepsTheSongPlayingKeepsWhatHasPlayed() {
    for (seed in 1..40) {
      val q = queue(seed)
      val engine = (1..300).map { "s$it" }
      q.set(engine, 0)
      val played = mutableSetOf(q.current!!)
      repeat(100) { played += engine[q.advance(pressed = true)!!] }
      val now = q.current!!
      // The page's copy: the song playing, 39 songs the engine also has (some played), 80 the engine never had.
      val shared = engine.filter { it != now }.shuffled(Random(seed)).take(39)
      val page = listOf(now) + shared + (1..80).map { "p$it" }
      q.set(page, 0)
      assertEquals("seed $seed: the song playing carries on", now, q.current)
      val unplayed = page.count { it !in played }
      repeat(unplayed) { n ->
        val i = q.advance(pressed = true)
        assertNotNull("seed $seed: Next $n found nothing with ${unplayed - n} unplayed", i)
        val k = page[i!!]
        assertTrue("seed $seed: Next $n replayed $k", k !in played)
        played += k
      }
    }
  }

  @Test fun anotherPlaylistChosenStartsItsOwnRound() {
    val q = queue(7)
    q.set(listOf("a", "b", "c", "d"), 0)
    repeat(3) { q.advance(pressed = true) }
    q.set(listOf("w", "x", "y", "a"), 0) // the listener picked another list, starting on w
    val seen = mutableSetOf(q.current!!)
    repeat(3) { seen += listOf("w", "x", "y", "a")[q.advance(pressed = true)!!] }
    assertEquals("a new list plays all its songs, a included", setOf("w", "x", "y", "a"), seen)
  }

  @Test fun aSongPlayedThisSessionIsAlreadyPlayedUnderShuffleOnly() {
    for (seed in 1..20) {
      val q = queue(seed)
      q.set(listOf("a", "b", "c", "d"), 0)
      val second = q.items[q.advance(pressed = true)!!]
      assertTrue("seed $seed: the first song has played", q.alreadyPlayed("a"))
      assertTrue("seed $seed: the current song has played", q.alreadyPlayed(second))
      val unplayed = listOf("a", "b", "c", "d").filter { it != "a" && it != second }
      unplayed.forEach { assertTrue("seed $seed: $it has not played", !q.alreadyPlayed(it)) }
      q.shuffle = false
      assertTrue("seed $seed: in list order a cue is the page's to choose", !q.alreadyPlayed("a"))
    }
  }

  @Test fun discoverNextWaitsForFreshSongsInsteadOfReplayingAnExhaustedQueue() {
    for (seed in 1..60) {
      val q = queue(seed).apply { playsOnce = true }
      q.set(listOf("a", "b", "c"), 0)
      repeat(2) { assertNotNull(q.advance(pressed = true)) }
      assertNull("seed $seed: discover asks for more rather than repeating a played song", q.advance(pressed = true))
      assertEquals(3, q.items.size)
      q.insertSpaced(listOf("fresh"))
      val next = q.advance(pressed = true)
      assertNotNull("seed $seed: the new song must answer that press", next)
      assertEquals("fresh", q.items[next!!])
    }
  }
}
