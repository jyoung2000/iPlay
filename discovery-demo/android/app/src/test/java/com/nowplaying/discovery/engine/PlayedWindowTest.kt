package com.nowplaying.discovery.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

/**
 * SHUFFLE-WINDOW-001 (owner, 2026-12-09): "Once a song has played by shuffle ensure that song can't be played again
 * for atleast 20-30 minutes, even if the app is closed or restarted or on android auto."
 */
class PlayedWindowTest {
  private var now = 1_000_000L
  private fun window() = PlayedWindow(now = { now })

  @Test fun theWindowIsTheMiddleOfTheRangeTheOwnerNamed() {
    assertEquals("at least 20-30 minutes", 25 * 60 * 1000L, PlayedWindow.WINDOW_MS)
  }

  @Test fun aSongPlayedJustNowIsBlockedAndOneThatNeverPlayedIsNot() {
    val w = window()
    w.mark("b")
    assertTrue(w.blocked("b"))
    assertFalse(w.blocked("a"))
    assertNull(w.lastAt("a"))
  }

  @Test fun itLetsGoTheMomentTwentyFiveMinutesHavePassed() {
    val w = window()
    w.mark("b")
    now += PlayedWindow.WINDOW_MS - 1
    assertTrue("still inside the window", w.blocked("b"))
    now += 1
    assertFalse("the window has passed", w.blocked("b"))
  }

  @Test fun replayingASongRestartsItsWindow() {
    val w = window()
    w.mark("b")
    now += 20 * 60 * 1000L
    w.mark("b")
    now += 10 * 60 * 1000L
    assertTrue("twenty minutes from the first play, ten from the second", w.blocked("b"))
  }

  @Test fun aRestartKeepsWhatPlayed() {
    val w = window()
    w.mark("b")
    w.mark("c")
    val saved = w.snapshot()
    // The app closes and starts again inside the window.
    now += 5 * 60 * 1000L
    val after = window().apply { restore(saved) }
    assertTrue("b played five minutes ago, before the restart", after.blocked("b"))
    assertTrue(after.blocked("c"))
    assertEquals(2, after.snapshot().size)
  }

  @Test fun aSaveDoesNotCarryWhatHasAgedOut() {
    val w = window()
    w.mark("b")
    now += PlayedWindow.WINDOW_MS + 1
    assertTrue("nothing worth keeping", w.snapshot().isEmpty())
  }

  @Test fun anEmptyIdentityIsIgnored() {
    val w = window()
    w.mark("")
    assertFalse(w.blocked(""))
    assertTrue(w.snapshot().isEmpty())
  }

  @Test fun theSaveIsBounded() {
    val w = window()
    repeat(PlayedWindow.MAX_ENTRIES + 50) { w.mark("song-$it") }
    val saved = w.snapshot()
    assertEquals(PlayedWindow.MAX_ENTRIES, saved.size)
    assertTrue("the newest are the ones kept", saved.containsKey("song-${PlayedWindow.MAX_ENTRIES + 49}"))
    assertFalse("the oldest are dropped", saved.containsKey("song-0"))
  }
}

/**
 * The rule as the queue applies it: shuffle skips what played in the window, order mode keeps its own order, and a
 * Next press still finds a song when every song is inside the window (a dead Next is the reported AA-NEXT-DRY-001).
 */
class PlayQueueShuffleWindowTest {
  private data class S(val key: String)
  private var now = 10_000_000L

  private fun ledger() = PlayedWindow(now = { now })

  private fun queue(w: PlayedWindow, vararg keys: String, shuffled: Boolean = true): PlayQueue<S> =
    PlayQueue<S>(
      keyOf = { it.key },
      isPlayable = { true },
      random = Random(3),
      shuffledAt = { w.lastAt(it.key) },
      onShuffled = { w.mark(it.key) },
      shuffleWindowMs = PlayedWindow.WINDOW_MS,
      clock = { now },
    ).apply {
      set(keys.map { S(it) }, 0)
      shuffle = shuffled
    }

  @Test fun shuffleDoesNotDrawASongThatPlayedInsideTheWindow() {
    val w = ledger()
    w.mark("b") // played by shuffle two minutes ago
    now += 2 * 60 * 1000L
    val q = queue(w, "a", "b", "c")
    val next = q.advance(pressed = true)
    assertNotNull(next)
    assertEquals("b is barred, so c plays", "c", q.items[next!!].key)
  }

  @Test fun theSongItPicksIsRecordedSoTheNextPressMovesOn() {
    val w = ledger()
    val q = queue(w, "a", "b", "c")
    val first = q.advance(pressed = true)!!
    assertTrue("the song the queue made current is in the ledger", w.blocked(q.items[first].key))
  }

  @Test fun nextStillFindsASongWhenEverySongIsInsideTheWindow() {
    val w = ledger()
    now = 10_000_000L; w.mark("a") // ten minutes ago
    now += 5 * 60 * 1000L; w.mark("b")
    now += 1 * 60 * 1000L; w.mark("c")
    val q = queue(w, "a", "b", "c")
    val next = q.advance(pressed = true)
    assertNotNull("a Next press never goes dead on the window", next)
    assertEquals("the least recent of the barred songs plays", "b", q.items[next!!].key)
  }

  @Test fun orderModeKeepsItsOwnOrderWhateverPlayed() {
    val w = ledger()
    w.mark("b")
    now += 60 * 1000L
    val q = queue(w, "a", "b", "c", shuffled = false)
    assertEquals("in order, the list's next song plays even if it just played", 1, q.advance(pressed = false))
  }

  @Test fun thePageIsToldASongIsAlreadyPlayedWhileItsWindowRuns() {
    val w = ledger()
    val q = queue(w, "a", "b")
    w.mark("b")
    assertTrue(q.alreadyPlayed("b"))
    now += PlayedWindow.WINDOW_MS + 1
    assertFalse("once the window passes, the page may cue it again", q.alreadyPlayed("b"))
  }

  @Test fun anUnknownSongInTheLedgerDoesNotThrow() {
    val w = ledger()
    w.mark("not-in-this-queue")
    val q = queue(w, "a", "b")
    assertFalse(q.alreadyPlayed("not-in-this-queue"))
    assertNotNull(q.advance(pressed = true))
  }
}
