package com.nowplaying.discovery.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

/**
 * FORWARD-HISTORY-001 (owner, 2026-12-06: "the forward button does not go back forward to the same song if the user
 * pressed the back button, ensure the forward button is consistent like the back button"). Previous walks the songs
 * that actually played (CAR-PREV-HISTORY-001); Next used to draw a new song from the round instead of walking that
 * same history forward, so the listener could never get back to the song they had just left. Both buttons walk one
 * trail now, and the song the listener walked away from is what a Next press — and a natural end — plays.
 */
class PlayQueueForwardHistoryTest {
  private data class S(val key: String, val ready: Boolean = true)

  private fun queue(vararg s: S, seed: Int = 7) = PlayQueue<S>({ it.key }, { it.ready }, Random(seed))
    .apply { set(s.toList(), 0) }

  private fun PlayQueue<S>.currentKey() = current?.key

  /** Play [n] songs on from where the queue is, answering the keys that played. */
  private fun PlayQueue<S>.playOn(n: Int): List<String> = (0 until n).map { advance(pressed = true)!!; currentKey()!! }

  @Test fun nextAfterBackReturnsToTheSongItLeft() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"), S("f"))
    q.shuffle = true
    val played = mutableListOf(q.currentKey()!!) + q.playOn(3)
    assertEquals("the round drew four different songs", 4, played.toSet().size)

    assertEquals(played[2], q.previous()?.let { q.currentKey() })
    assertEquals(played[1], q.previous()?.let { q.currentKey() })
    // Forward walks the same trail back: one history, both directions.
    assertEquals(played[2], q.advance(pressed = true)?.let { q.currentKey() })
    assertEquals(played[3], q.advance(pressed = true)?.let { q.currentKey() })
  }

  @Test fun theSongPlayingOutAlsoWalksForward() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"), S("f"))
    q.shuffle = true
    val played = mutableListOf(q.currentKey()!!) + q.playOn(2)
    q.previous()
    assertEquals(played[1], q.currentKey())
    // Automatic advance is not a new draw either: the song the listener came from is what blends in.
    assertEquals(played[2], q.advance(pressed = false)?.let { q.currentKey() })
  }

  @Test fun theRoundCarriesOnOnceTheTrailIsWalkedOut() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"), S("f"))
    q.shuffle = true
    val played = mutableListOf(q.currentKey()!!) + q.playOn(3)
    q.previous()
    q.previous()
    assertEquals(played[2], q.advance(pressed = true)?.let { q.currentKey() })
    assertEquals(played[3], q.advance(pressed = true)?.let { q.currentKey() })
    // At the newest song of the trail there is nothing forward: the round's own next song plays.
    val next = q.advance(pressed = true)?.let { q.currentKey() }
    assertTrue("a song still to play this round", next != null && next !in played)
  }

  @Test fun aNewPickStartsANewBranchOfTheTrail() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"), S("f"))
    q.shuffle = true
    val played = mutableListOf(q.currentKey()!!) + q.playOn(2)
    val left = q.currentKey()!!
    q.previous()
    // The listener picks a song of their own: what was ahead of the walk is abandoned, as in any history.
    val mine = q.items.map { it.key }.first { it !in played }
    assertTrue(q.select(mine))
    assertEquals(mine, q.currentKey())
    val next = q.advance(pressed = true)?.let { q.currentKey() }
    assertTrue("Next still answers", next != null)
    assertNotEquals("the abandoned song does not come back", left, next)
    assertFalse("nor does any song that already played", next!! in played)
  }

  @Test fun peekNextPressedAgreesWithTheCommit() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"), S("f"))
    q.shuffle = true
    q.playOn(3)
    q.previous()
    val peeked = q.peekNextPressed()
    assertEquals("what the button promises is what it plays", peeked, q.advance(pressed = true))
    assertNotEquals("and a committed walk moves on", peeked, q.peekNextPressed())
  }

  @Test fun aSongWhoseFileIsGoneIsPassedOver() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"), S("f"))
    q.shuffle = true
    val played = mutableListOf(q.currentKey()!!) + q.playOn(3)
    q.previous()
    q.previous()
    assertEquals(played[1], q.currentKey())
    // The song Next would return to is no longer on the phone; the one after it answers instead, as Back does.
    q.refresh(q.items.map { if (it.key == played[2]) it.copy(ready = false) else it })
    assertEquals(played[3], q.advance(pressed = true)?.let { q.currentKey() })
  }

  @Test fun theCarTimelinePublishesTheForwardSongRightAfterTheSongPlaying() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"), S("f"))
    q.shuffle = true
    q.playOn(2)
    q.previous()
    val at = q.index
    val line = q.roundTimeline()
    assertEquals("the song Next returns to sits directly after the song playing",
      q.peekNextPressed(), line[line.indexOf(at) + 1])
  }

  @Test fun theForwardStepSurvivesASaveAndRestore() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"), S("f"))
    q.shuffle = true
    val played = mutableListOf(q.currentKey()!!) + q.playOn(3)
    q.previous()
    val r = PlayQueue<S>({ it.key }, { it.ready }, Random(9))
    r.restore(q.items.toList(), q.control())
    assertEquals("the restored queue stands where the listener left off", played[2], r.currentKey())
    assertEquals(played[3], r.advance(pressed = true)?.let { r.currentKey() })
  }

  @Test fun aQueueSavedWithoutATrailStillBacksAndGoesOn() {
    val q = queue(S("a"), S("b"), S("c"))
    // An older save carries no trail: Previous falls back to the list's own order, and Next still draws from the round.
    q.restore(listOf(S("a"), S("b"), S("c")), PlayQueue.Control(2, PlayQueue.Repeat.OFF, true, listOf("a", "b", "c"), emptyList(), emptyList(), emptyList()))
    assertEquals("b", q.previous()?.let { q.currentKey() })
    assertTrue("Next still answers", q.advance(pressed = true) != null)
  }
}
