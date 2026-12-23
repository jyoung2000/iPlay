package com.nowplaying.discovery

import android.content.Context
import android.os.Handler

/** Zero records a completed refresh. Only real interaction or playback arms another one. */
internal class IdleDeadline(last: Long, now: Long) {
  @Volatile var since = last.coerceIn(0L, now)
    private set
  @Volatile var playing = false
    private set
  fun due(now: Long) = !playing && NativeStateCodec.isNewSession(since, now)
  fun playback(active: Boolean, now: Long) {
    if (playing == active) return
    playing = active
    since = now
  }
  fun touch(now: Long) {
    if (!playing && !due(now)) since = now
  }
  fun refreshed() { if (!playing) since = 0L }
}

/** One timer belongs to the playback service, including when the phone WebView is suspended. */
internal class ListeningIdle(context: Context, private val handler: Handler, private val refresh: ((Boolean) -> Unit) -> Unit) {
  private val prefs = context.getSharedPreferences("listening-session", Context.MODE_PRIVATE)
  private fun now() = System.currentTimeMillis()
  private val clock = IdleDeadline(prefs.getLong("since", -1L).let { saved ->
    val snapshot = NativeLibraryState.nativeState()
    val last = snapshot?.optLong("savedAt")?.takeIf { it > 0 } ?: 0L
    when {
      saved < 0 -> last.takeIf { it > 0 } ?: now()
      saved > 0 && snapshot?.optBoolean("wasPlaying") == true -> maxOf(last, saved)
      else -> saved
    }
  }, now())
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
    if (closed || busy || clock.playing || clock.since == 0L) return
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
    @Volatile private var current: ListeningIdle? = null
    fun interaction() { current?.touch() }
    fun resumed() { current?.tick() }
    fun pending(): Boolean = current?.run { !clock.playing && (busy || clock.due(now())) } == true
  }
}
