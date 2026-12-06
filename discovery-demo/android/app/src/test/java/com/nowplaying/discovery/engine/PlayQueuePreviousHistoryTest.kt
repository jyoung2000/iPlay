package com.nowplaying.discovery.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

/**
 * CAR-PREV-HISTORY-001 (owner, 2026-12-06): "when I have the back button on in shuffle it doesn't go back to the
 * song I was last playing, it goes back to some other random song". Previous walks the songs that actually played,
 * newest first — not the round's drawn order, which mood re-arrangements and re-deals rewrite under the listener.
 */
class PlayQueuePreviousHistoryTest {
  private data class S(val key: String, val ready: Boolean = true)

  private fun queue(vararg s: S, seed: Int = 7) = PlayQueue<S>({ it.key }, { it.ready }, Random(seed))
    .apply { set(s.toList(), 0) }

  private fun PlayQueue<S>.currentKey() = current?.key

  @Test fun underShuffleBackReturnsToTheSongThatActuallyPlayed() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"), S("f"))
    q.shuffle = true
    val played = mutableListOf(q.currentKey()!!)
    repeat(3) { q.advance(pressed = true); played += q.currentKey()!! }
    // The drawn order is then rewritten under the listener, as the mood arranger does mid-round.
    q.arrangeRound(q.roundAhead().shuffled(Random(41)))
    assertEquals("Back is the song heard before this one", played[played.size - 2], q.previous()?.let { q.currentKey() })
    assertEquals("Back again is the one before that", played[played.size - 3], q.previous()?.let { q.currentKey() })
    assertEquals("and again", played[played.size - 4], q.previous()?.let { q.currentKey() })
  }

  @Test fun togglingShuffleDoesNotChangeWhatBackMeans() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"))
    q.shuffle = true
    val before = q.currentKey()!!
    q.advance(pressed = true)
    val heard = q.currentKey()!!
    // A toggle re-deals the round's order (SHUFFLE-TOGGLE-REDRAW-001); the listener's history is untouched.
    q.shuffle = false
    q.shuffle = true
    q.advance(pressed = true)
    assertEquals(heard, q.previous()?.let { q.currentKey() })
    assertEquals(before, q.previous()?.let { q.currentKey() })
  }

  @Test fun aSelectedSongJoinsTheTrail() {
    val q = queue(S("a"), S("b"), S("c"), S("d"))
    q.select("c")
    q.select("b")
    assertEquals("Back from an explicit pick returns to the pick before it", "c", q.previous()?.let { q.currentKey() })
    assertEquals("and then to where the queue began", "a", q.previous()?.let { q.currentKey() })
  }

  @Test fun aSongRemovedFromTheQueueIsPassedOver() {
    val q = queue(S("a"), S("b"), S("c"), S("d"))
    q.select("b")
    q.select("c")
    q.set(listOf(S("a"), S("c"), S("d")), 1) // b was removed; c stays current
    assertEquals("Back skips the removed song to the one before it", "a", q.previous()?.let { q.currentKey() })
  }

  @Test fun aSongWhoseFileIsGoneIsPassedOver() {
    val q = queue(S("a"), S("b"), S("c"))
    q.select("b")
    q.select("c")
    q.refresh(listOf(S("a"), S("b", ready = false), S("c")))
    assertEquals("Back skips the song that can no longer play", "a", q.previous()?.let { q.currentKey() })
  }

  @Test fun withNothingPlayedYetBackIsStillThePreviousInOrder() {
    val q = queue(S("a"), S("b"), S("c"))
    // A queue put back from a save with no trail: the listener is at c with no recorded history.
    q.restore(listOf(S("a"), S("b"), S("c")), PlayQueue.Control(2, PlayQueue.Repeat.OFF, false, emptyList(), emptyList(), emptyList()))
    assertEquals("the list's previous song still answers", "b", q.previous()?.let { q.currentKey() })
  }

  @Test fun theTrailSurvivesASaveAndRestore() {
    val q = queue(S("a"), S("b"), S("c"), S("d"), S("e"))
    q.shuffle = true
    q.advance(pressed = true)
    q.advance(pressed = true)
    val played = q.control().trail
    assertTrue("the control carries the trail", played.size >= 3)
    val r = PlayQueue<S>({ it.key }, { it.ready }, Random(9))
    r.restore(listOf(S("a"), S("b"), S("c"), S("d"), S("e")), q.control())
    assertEquals("the restored queue goes back to the same song", played[played.size - 2], r.previous()?.let { r.currentKey() })
  }

  @Test fun anOlderSaveWithoutATrailFallsBackToItsSessionList() {
    val q = PlayQueue<S>({ it.key }, { it.ready }, Random(9))
    q.restore(
      listOf(S("a"), S("b"), S("c")),
      PlayQueue.Control(2, PlayQueue.Repeat.OFF, true, listOf("a", "b", "c"), emptyList(), listOf("a", "b", "c"), played = listOf("a", "b", "c")),
    )
    assertEquals("the session list stands in for the missing trail", "b", q.previous()?.let { q.currentKey() })
  }

  @Test fun backDoesNotRepeatTheCurrentSongHoweverManyTimesItWasMadeCurrent() {
    val q = queue(S("a"), S("b"), S("c"))
    q.select("b")
    q.select("b")
    q.select("b")
    assertEquals("a", q.previous()?.let { q.currentKey() })
    assertNull("at the trail's start with nothing behind, Back has no answer", q.previous())
  }

  @Test fun peekAgreesWithCommit() {
    val q = queue(S("a"), S("b"), S("c"), S("d"))
    q.shuffle = true
    q.advance(pressed = true)
    q.advance(pressed = true)
    val peeked = q.peekPrevious()
    assertEquals(peeked, q.previous())
    assertFalse("a committed walk changes the next peek", q.peekPrevious() == peeked && q.index == peeked)
  }
}
