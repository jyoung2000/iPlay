package com.nowplaying.discovery

import java.util.concurrent.Executor
import java.util.concurrent.LinkedBlockingQueue

/**
 * YT-SIGNIN-STREAM-001 (owner, 2026-12-05): "once users signed in, explicit songs should be able to be streamed right
 * away from youtube music like non explicit songs are".
 *
 * Signed in, a YouTube link had two ways to its audio file, tried one after the other: the fast anonymous client
 * (about 4 s on the phone, refused for an age-restricted song after about 3.4 s) and then the signed-in one. An
 * age-restricted song therefore always waited out the refusal first. Here both start together and the first file
 * wins, so an ordinary song is as fast as before and a restricted one no longer waits for the refusal.
 *
 * Pure: the lanes are plain functions, so the rules are tested without yt-dlp.
 */
object AttemptRace {
  /** One way of asking. [final]: its age refusal settles the matter (the signed-in lane's does, the anonymous one's not). */
  class Lane(val name: String, val final: Boolean, val run: () -> AttemptOutcome)

  /**
   * Runs every lane at once and returns as soon as the answer is known: the first file, a final age refusal, or every
   * lane finished. [stop] is then called for each lane still running, unless [letFinish] says to leave that one be.
   * The outcomes so far are returned in the order they came in.
   */
  fun run(lanes: List<Lane>, executor: Executor, stop: (Lane) -> Unit, letFinish: (Lane) -> Boolean = { false }): List<AttemptOutcome> {
    if (lanes.size == 1) return listOf(lanes[0].run())
    val done = LinkedBlockingQueue<Pair<Lane, AttemptOutcome>>()
    for (lane in lanes) executor.execute { done.put(lane to runCatching { lane.run() }.getOrDefault(AttemptOutcome.Other)) }
    val outcomes = mutableListOf<AttemptOutcome>()
    val running = lanes.toMutableList()
    while (running.isNotEmpty()) {
      val (lane, outcome) = done.take()
      running.remove(lane)
      outcomes += outcome
      if (outcome is AttemptOutcome.Success || (outcome is AttemptOutcome.Age && lane.final)) break
    }
    for (lane in running) if (!letFinish(lane)) runCatching { stop(lane) }
    return outcomes
  }
}
