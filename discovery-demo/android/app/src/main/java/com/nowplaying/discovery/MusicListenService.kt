package com.nowplaying.discovery

import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.media.MediaMetadata
import android.media.session.MediaController
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.service.notification.NotificationListenerService
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal fun musicSource(packageName: String, enabled: Set<String>): String? = when (packageName) {
  "com.google.android.apps.youtube.music" -> "ytmusic"
  "com.google.android.youtube" -> "youtube"
  "com.spotify.music" -> "spotify"
  else -> null
}?.takeIf { it in enabled }

internal class MusicListen {
  private var current = ""
  private var last = 0L
  private var elapsed = 0L
  private var counted = false
  private var running = false

  fun sample(library:String, song:String, playing:Boolean, now:Long):Boolean {
    val key = "$library\n$song"
    if (key != current) {
      current = key
      elapsed = 0
      counted = false
    } else if (running) elapsed += (now - last).coerceIn(0, 30_000)
    running = playing
    last = now
    if (counted || elapsed < 30_000) return false
    counted = true
    return true
  }
}

/** Android requires listener access for other apps' active media sessions.
 * Never inspect notifications. Only read metadata from opted-in players. */
class MusicListenService : NotificationListenerService() {
  companion object {
    private val sources = setOf("ytmusic","youtube","spotify")
    private fun enabled(c:Context):Set<String> {
      val store = prefs(c)
      if (!store.contains("owner")) return emptySet()
      // Existing opt-ins were exclusively for YouTube Music.
      return store.getStringSet("sources",setOf("ytmusic")).orEmpty().intersect(sources)
    }
    private fun prefs(c:Context) = c.getSharedPreferences("ytm-listens", MODE_PRIVATE)
    private var active:MusicListenService? = null

    // The service and the activity serialize inbox updates on the main looper.
    internal fun request(c:Context, req:JSONObject):JSONObject {
      val library = req.getString("library")
      val store = prefs(c)
      val allowed = c.getSystemService(NotificationManager::class.java)
        .isNotificationListenerAccessGranted(ComponentName(c,MusicListenService::class.java))
      val action = req.getString("action")
      val owner = store.getString("owner",null)
      val source = req.optString("source","ytmusic")
      require(source in sources && library.isNotBlank())
      val linked = HubLink.session(c)?.library == library
      require(linked || (owner == library && HubLink.libraryScope(c) == library &&
        (action == "disable" || action == "status")))
      val previous = if (owner == library) enabled(c) else emptySet()
      if (action == "enable") {
        val editor = store.edit()
        if (owner != library) editor.clear()
        editor.putString("owner",library).putStringSet("sources",previous + source).apply()
        if (!allowed) c.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        else active?.refresh()
      } else if (action == "disable" && source in previous) {
        val remaining = previous - source
        val rows = JSONArray(store.getString("rows","[]"))
        for (i in rows.length()-1 downTo 0)
          if (rows.getJSONObject(i).optString("source","ytmusic") == source) rows.remove(i)
        if (remaining.isEmpty()) store.edit().clear().apply()
        else store.edit().putStringSet("sources",remaining).putString("rows",rows.toString()).apply()
        active?.refresh()
      }
      val selected = if (store.getString("owner",null) == library) enabled(c) else emptySet()
      val inbox = action == "read" || action == "ack"
      val enabled = if (inbox) selected.isNotEmpty() else source in selected
      val rows = JSONArray(if (enabled && inbox) store.getString("rows","[]") else "[]")
      if (enabled && action == "ack") {
        val index = (0 until rows.length()).firstOrNull { rows.getJSONObject(it).getString("id") == req.optString("ack") }
        if (index != null) {
          repeat(index+1) { rows.remove(0) }
          store.edit().putString("rows",rows.toString()).apply()
        }
      }
      return JSONObject().put("enabled",enabled).put("granted",allowed).put("sources",JSONArray(selected.toList())).put("rows",rows)
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  private val manager by lazy { getSystemService(MediaSessionManager::class.java) }
  private var listen = MusicListen()
  private val sessions = MediaSessionManager.OnActiveSessionsChangedListener { refresh() }
  private val tick = Runnable { refresh() }
  private val sender = java.util.concurrent.Executors.newSingleThreadExecutor()
  private var sending = false
  private var retryMs = 15_000L
  private var retryScheduled = false
  private val retry = Runnable { retryScheduled = false; upload() }

  // No WebView or player is required. Snapshot a bounded prefix and acknowledge
  // only that prefix, even when new plays arrive during a slow upload.
  private fun upload() {
    if (active !== this || sending || retryScheduled) return
    val session = HubLink.session(this) ?: return
    val store = prefs(this)
    if (store.getString("owner",null) != session.library) return
    val rows = JSONArray(store.getString("rows","[]"))
    if (rows.length() == 0) return
    val batch = JSONArray()
    repeat(minOf(50,rows.length())) { batch.put(rows.getJSONObject(it)) }
    val last = batch.getJSONObject(batch.length()-1).getString("id")
    val payload = JSONObject().put("library",session.library).put("rows",batch)
    sending = true
    sender.execute {
      val accepted = runCatching {
        check(prefs(this).getString("owner",null) == session.library)
        HubLink.exchange(this,session,"yt-listens",payload).optString("ack") == last
      }.getOrDefault(false)
      handler.post {
        sending = false
        if (active !== this || store.getString("owner",null) != session.library) return@post
        if (accepted) {
          runCatching { request(this,JSONObject().put("library",session.library).put("action","ack").put("ack",last)) }
          retryMs = 15_000L
          upload()
        } else {
          retryScheduled = true
          handler.postDelayed(retry,retryMs)
          retryMs = minOf(900_000L,retryMs*2)
        }
      }
    }
  }
  private var lastSong = ""
  private var player:MediaController? = null
  private val callback = object : MediaController.Callback() {
    override fun onPlaybackStateChanged(state:PlaybackState?) = refresh()
    override fun onMetadataChanged(metadata:MediaMetadata?) = sample()
    override fun onSessionDestroyed() = refresh()
  }

  override fun onListenerConnected() {
    active = this
    upload()
    try { manager.addOnActiveSessionsChangedListener(sessions, ComponentName(this,javaClass),handler) }
    catch (_: SecurityException) { return }
    refresh()
  }

  private fun reset() {
    handler.removeCallbacks(tick)
    player?.unregisterCallback(callback)
    player = null
    listen = MusicListen()
  }

  private fun refresh() {
    handler.removeCallbacks(tick)
    val store = prefs(this)
    val owner = store.getString("owner",null) ?: return reset()
    if (HubLink.session(this)?.library != owner) return reset()
    val allowed = enabled(this)
    val candidates = runCatching { manager.getActiveSessions(ComponentName(this,javaClass)) }
      .getOrNull()?.filter { musicSource(it.packageName,allowed) != null }
      .orEmpty()
    if (candidates.isEmpty()) return reset()
    val next = candidates.firstOrNull { it.playbackState?.state == PlaybackState.STATE_PLAYING }
    if (next == null) {
      if (player != null && musicSource(player!!.packageName,allowed) != null)
        listen.sample(owner, lastSong, false, SystemClock.elapsedRealtime())
      else reset()
      // Another already-active session can resume without a session-list change.
      handler.postDelayed(tick,5000)
      return
    }
    if (player?.sessionToken != next.sessionToken) {
      reset()
      player = next
      next.registerCallback(callback,handler)
    }
    sample()
  }

  private fun sample() {
    handler.removeCallbacks(tick)
    val current = player ?: return
    val store = prefs(this)
    val owner = store.getString("owner",null) ?: return reset()
    if (HubLink.session(this)?.library != owner) return reset()
    val source = musicSource(current.packageName,enabled(this)) ?: return reset()
    val playing = current.playbackState?.state == PlaybackState.STATE_PLAYING
    if (playing) handler.postDelayed(tick,5000)
    val meta = current.metadata ?: return
    val artist = meta.getString(MediaMetadata.METADATA_KEY_ARTIST)?.trim()?.take(180).orEmpty()
    val title = meta.getString(MediaMetadata.METADATA_KEY_TITLE)?.trim()?.take(240).orEmpty()
    if (artist.isBlank() || title.isBlank()) return
    lastSong = "$source\n$artist\n$title"
    if (!listen.sample(owner,lastSong,playing,SystemClock.elapsedRealtime())) return
    val rows = JSONArray(store.getString("rows","[]"))
    while (rows.length() >= 500) rows.remove(0)
    rows.put(JSONObject().put("id",UUID.randomUUID().toString()).put("title",title)
      .put("artist",artist).put("source",source).put("ts",System.currentTimeMillis()/1000))
    store.edit().putString("rows",rows.toString()).apply()
    upload()
  }

  override fun onListenerDisconnected() {
    if (active === this) active = null
    handler.removeCallbacks(retry)
    retryScheduled = false
    runCatching { manager.removeOnActiveSessionsChangedListener(sessions) }
    reset()
  }

  override fun onDestroy() {
    if (active === this) onListenerDisconnected()
    sender.shutdownNow()
    super.onDestroy()
  }
}
