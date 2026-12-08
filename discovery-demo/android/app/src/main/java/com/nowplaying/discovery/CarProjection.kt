package com.nowplaying.discovery

import android.content.Context
import android.os.Handler
import androidx.car.app.connection.CarConnection
import androidx.lifecycle.Observer

/**
 * SPEAKER-QUIET-001 (owner, 2026-12-08): whether the phone is projecting to an Android Auto head unit.
 *
 * Judged by the Car App Library's own connection signal, not by which MediaSession controller happened to connect: a
 * `com.google.android.projection.gearhead` controller browsing the phone is *not* a car, and there can be several of
 * them, so a session-level flag is both wrong and racy. Only [CarConnection.CONNECTION_TYPE_PROJECTION] means a head
 * unit is drawing the sound ([CarConnection.CONNECTION_TYPE_NATIVE] is an Android Automotive OS device, where the
 * phone's reduction never applied anyway).
 */
object CarProjection {
  /** True when [type] is a projecting connection to a car head unit (Android Auto). Pure, so it is testable on the JVM. */
  fun isProjected(type: Int): Boolean = type == CarConnection.CONNECTION_TYPE_PROJECTION

  /**
   * Reports projection on the main thread, now and on every change of the car connection. [stop] removes the observer
   * (the lifecycle cleanup) and marks the watcher inactive, so an update that was already posted is dropped rather
   * than waking the car flag after the service is gone.
   */
  class Watcher(
    context: Context,
    private val handler: Handler,
    private val onChanged: (Boolean) -> Unit,
  ) {
    private val appContext = context.applicationContext
    /**
     * Built on the main thread, on the first [start]: the library's own connection class sets up a content listener
     * with a Handler, so building it off the main thread throws — "Can't create handler inside thread ... that has not
     * called Looper.prepare()", seen in an instrumented test on a device. The service always starts its watcher from
     * the main thread; this covers any other caller.
     */
    private var connection: CarConnection? = null
    private val observer = Observer<Int> { report(it) }

    @Volatile private var active = false

    fun start() {
      if (active) return
      active = true
      handler.post {
        if (!active) return@post
        runCatching {
          val c = connection ?: CarConnection(appContext).also { connection = it }
          c.type.observeForever(observer)
        }
      }
    }

    fun stop() {
      active = false
      handler.post { runCatching { connection?.type?.removeObserver(observer) } }
    }

    private fun report(value: Int?) {
      val projected = isProjected(value ?: CarConnection.CONNECTION_TYPE_NOT_CONNECTED)
      handler.post { if (active) onChanged(projected) }
    }

    companion object {
      fun of(context: Context, handler: Handler, onChanged: (Boolean) -> Unit): Watcher =
        Watcher(context, handler, onChanged)
    }
  }
}
