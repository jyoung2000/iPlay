package com.nowplaying.discovery.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import kotlin.random.Random

/**
 * QUEUE-PLAY-ALL-001 (owner, 2026-12-08): "I play songs from my queue and I feel like all songs aren't being played in
 * queue before running out songs and needing to wait to find more songs. Ensure this isn't the case."
 *
 * Under shuffle, automatic advance only took songs whose download had finished, so a queue whose downloads were behind
 * reported itself dry — the listener waited for discovery with unplayed songs still in the queue. A song that can
 * stream from its platform now takes its turn once no song on the phone is left unplayed. Songs on the phone still go
 * first, so nothing changes while the downloads keep up.
 */
class QueuePlaysAllTest {
  private data class S(val key: String, val ready: Boolean = true, val streams: Boolean = true)

  private fun q(vararg s: S, shuffle: Boolean = true, seed: Int = 5) =
    PlayQueue<S>(
      keyOf = { it.key },
      isPlayable = { it.ready },
      canStream = { it.streams },
      random = Random(seed),
    ).apply { this.shuffle = shuffle; set(s.toList(), 0) }

  /** Play the queue out the way a car does: let each song end, never pressing anything. */
  private fun playOut(queue: PlayQueue<S>): Set<String> {
    val heard = linkedSetOf(queue.current!!.key)
    while (true) {
      val i = queue.advance(pressed = false) ?: break
      heard += queue.items[i].key
    }
    return heard
  }

  @Test fun everySongInTheQueuePlaysBeforeTheQueueNeedsMore() {
    for (seed in 0 until 50) {
      val queue = q(
        S("a"), S("b"), S("c", ready = false), S("d", ready = false), S("e", ready = false), S("f", ready = false),
        seed = seed,
      )
      assertEquals("seed $seed", setOf("a", "b", "c", "d", "e", "f"), playOut(queue))
    }
  }

  @Test fun theSongsAlreadyOnThePhonePlayFirst() {
    for (seed in 0 until 50) {
      val queue = q(S("a"), S("b"), S("c", ready = false), S("d", ready = false), seed = seed)
      val order = playOut(queue).toList()
      assertEquals("seed $seed: held songs first", setOf("a", "b"), order.take(2).toSet())
    }
  }

  @Test fun aSongNoPlatformCanGiveIsStillPassedOver() {
    val queue = q(S("a"), S("x", ready = false, streams = false), S("c", ready = false))
    assertEquals(setOf("a", "c"), playOut(queue))
  }

  @Test fun anExhaustedQueueStillReportsNothingToFollow() {
    val queue = q(S("a"), S("b", ready = false))
    playOut(queue)
    assertNull("the round really is over", queue.advance(pressed = false))
  }

  @Test fun inOrderIsUnchanged() {
    val queue = q(S("a"), S("b", ready = false), S("c"), shuffle = false)
    assertEquals(setOf("a", "b", "c"), playOut(queue))
  }
}
