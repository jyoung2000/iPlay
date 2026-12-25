package com.nowplaying.discovery

import android.content.Context
import android.os.Handler

/** Zero records a completed refresh. Only real interaction or playback arms another one. */
internal class IdleDeadline(last: Long, now: Long, enabled: Boolean = true) {
  @Volatile var autoClear = enabled
    private set
  @Volatile var since = if (enabled) last.coerceIn(0L, now) else 0L
    private set
  @Volatile var playing = false
    private set
  fun due(now: Long) = autoClear && !playing && NativeStateCodec.isNewSession(since, now)
  fun setAutoClear(enabled: Boolean, now: Long) {
    if (enabled == autoClear) return
    // Time spent with auto-clear off never counts toward the next deadline.
    since = if (enabled) now else 0L
    autoClear = enabled
  }
  fun playback(active: Boolean, now: Long) {
    if (playing == active) return
    playing = active
    if (autoClear) since = now
  }
  fun touch(now: Long) {
    if (autoClear && !playing && !due(now)) since = now
  }
  // A confirmed play on the peer counts as listening. The local player
  // stays paused and the normal deadline resumes if the peer goes away.
  fun remotePlayback(now: Long) {
    if (autoClear && !playing) since = now
  }
  fun refreshed() { if (!playing) since = 0L }
}

/** One timer belongs to the playback service, including when the phone WebView is suspended. */
internal class ListeningIdle(context: Context, private val handler: Handler, private val refresh: ((Boolean) -> Unit) -> Unit) {
  private val prefs = preferences(context)
  private fun now() = System.currentTimeMillis()
  private val clock = IdleDeadline(prefs.getLong("since", -1L).let { saved ->
    val snapshot = NativeLibraryState.nativeState()
    val last = snapshot?.optLong("savedAt")?.takeIf { it > 0 } ?: 0L
    when {
      saved < 0 -> last.takeIf { it > 0 } ?: now()
      saved > 0 && snapshot?.optBoolean("wasPlaying") == true -> maxOf(last, saved)
      else -> saved
    }
  }, now(), queueAutoClear(context))
  @Volatile private var busy = false
  private var closed = false
  private var written = -1L
  private val check = Runnable { tick() }
  private fun save() {
    if (written == clock.since) return
    written = clock.since
    prefs.edit().putLong("since", written).apply()
  }
  fun start() {
    current = this
    save()
    handler.post(check)
  }
  fun close() {
    clock.playback(false, now())
    save()
    closed = true
    if (current === this) current = null
    handler.removeCallbacks(check)
  }
  fun playback(active: Boolean) {
    clock.playback(active, now())
    save()
    tick()
  }
  private fun touch() {
    if (busy || clock.playing) return
    clock.touch(now())
    save()
    tick()
  }
  private fun tick(retry: Boolean = false) {
    handler.removeCallbacks(check)
    if (closed || !clock.autoClear || busy || clock.playing || clock.since == 0L) return
    val delay = clock.since + NativeStateCodec.IDLE_LIMIT_MS - now()
    if (delay > 0 || retry || MusicPause.shared.updating) {
      handler.postDelayed(check, if (delay > 0) delay.coerceAtMost(NativeStateCodec.IDLE_LIMIT_MS) else 15_000L)
      return
    }
    busy = true
    val started = clock.since
    refresh { success ->
      busy = false
      if (!closed && success && started == clock.since) { clock.refreshed(); save() }
      tick(retry = !success)
    }
  }
  companion object {
    // Older WebViews also wrote true for an unset preference. Opt in only after
    // a current page or the car catalogue has supplied the persisted setting.
    private const val AUTO_CLEAR = "queue-auto-clear-v2"
    private fun preferences(context: Context) = context.getSharedPreferences("listening-session", Context.MODE_PRIVATE)
    fun queueAutoClear(context: Context) = preferences(context).getBoolean(AUTO_CLEAR, false)
    @Volatile private var current: ListeningIdle? = null
    /** Both WebViews dispatch here on the service's main thread, even before service startup. */
    fun setQueueAutoClear(context: Context, enabled: Boolean) {
      val prefs = preferences(context)
      if (prefs.getBoolean(AUTO_CLEAR, false) == enabled) return
      val now = System.currentTimeMillis()
      val since = if (enabled) now else 0L
      prefs.edit().putBoolean(AUTO_CLEAR, enabled).putLong("since", since).apply()
      current?.run {
        clock.setAutoClear(enabled, now)
        written = since
        tick()
      }
    }
    fun interaction() { current?.touch() }
    fun remotePlayback() {
      current?.run { clock.remotePlayback(now()); save(); tick() }
    }
    fun resumed() { current?.tick() }
    // A queued request may still be busy after playback resumed or the switch was toggled.
    // Only the current deadline can authorize clearing the native queue.
    fun pending(): Boolean = current?.run { clock.due(now()) } == true
  }
}
