package com.nowplaying.discovery

/**
 * CAR-WARM-001: one warm per service life, retried on the caller's clock while the saved queue has not been put back
 * yet (the car binds before the posted engine start restores it). Pure decisions, so timing is testable on its own.
 */
internal class CarWarmGate(private val maxTries: Int = 40) {
  private var tries = 0
  private var done = false

  /** A car controller connected: start (or restart) the attempts unless the queue is already warm. */
  fun carConnected(): Boolean {
    if (done) return false
    tries = 0
    return true
  }

  /** The attempt opened the queue (or found it open): no further warms this service life. */
  fun warmed() { done = true }

  /** The attempt found nothing restored yet. True to ask again later; false to stop (nothing saved to warm). */
  fun shouldRetry(): Boolean = !done && ++tries < maxTries
}
