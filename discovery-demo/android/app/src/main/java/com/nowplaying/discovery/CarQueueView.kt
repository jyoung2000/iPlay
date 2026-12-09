package com.nowplaying.discovery

/**
 * CAR-QUEUE-SYNC-001 (owner, 2026-12-09): "The android auto queue sometimes doesn't match the android app queue and
 * sometimes android auto plays songs that have already been played in the queue."
 *
 * The car's "Now playing queue" is the engine's queue, not the copy the page pushes to the hub — that copy only moves
 * when the page is open and sends it, so a background top-up, a car-chosen single or a mood rearrangement left the car
 * listing (and offering to play) songs the app had already moved past.
 *
 * The engine wins whenever it exists, **including when it is empty**: a cleared queue must not resurrect the old list
 * just because a copy of it is still lying around. The pushed copy is only there for the window before the player is
 * attached (a car cold start), when there is no queue to read yet.
 */
object CarQueueView {
  fun <T> shown(engineQueue: List<T>?, pushed: List<T>): List<T> = engineQueue ?: pushed
}
