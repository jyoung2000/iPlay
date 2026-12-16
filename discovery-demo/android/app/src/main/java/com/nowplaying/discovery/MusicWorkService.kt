package com.nowplaying.discovery

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture

/** All edges are serialized on main. Keep a transfer alive through cancellation/completion races
 * and the small gaps between resolving a song and actually writing its bytes. */
internal object MusicWork {
  private val main = Handler(Looper.getMainLooper())
  private val transfers = mutableSetOf<String>()
  private var finding = false
  private var preparing = false
  private var requested = false
  private var denied = false
  var service: MusicWorkService? = null
  val active get() = requested
  private val busy get() = finding || preparing || transfers.isNotEmpty()
  val label get() = when {
    finding && (preparing || transfers.isNotEmpty()) -> "Finding and downloading music"
    finding -> "Finding new music"
    transfers.isNotEmpty() -> "Downloading music"
    else -> "Preparing songs"
  }

  fun engine(context: Context, search: Boolean, queue: Boolean) {
    finding = search
    preparing = queue
    reconcile(context)
  }

  fun transfer(context: Context?, id: String, started: Boolean) {
    val app = context?.applicationContext
    main.post {
      if (started) transfers.add(id) else transfers.remove(id)
      reconcile(app)
    }
  }

  fun resume(context: Context) {
    denied = false
    reconcile(context)
  }

  private val drain = Runnable {
    if (!busy) {
      requested = false
      service?.stopSelf()
    }
  }

  private fun reconcile(context: Context?) {
    main.removeCallbacks(drain)
    if (!busy) {
      denied = false
      if (requested) main.postDelayed(drain, 5_000L)
    } else if (requested) {
      service?.refresh()
    } else if (context != null && !denied) {
      requested = true
      try {
        context.startForegroundService(Intent(context, MusicWorkService::class.java))
      } catch (e: RuntimeException) {
        // Android may refuse a new foreground start after the activity is already hidden.
        failed(e)
      }
    }
  }

  fun failed(error: RuntimeException? = null) {
    Log.w("MusicWork", "Background execution limited", error)
    requested = false
    denied = true
  }
}

/** The foreground lifetime belongs to the finite sync operation, independent of play/pause.
 * A real MediaController binding keeps the single engine and its original database alive. */
@UnstableApi
class MusicWorkService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private var controller: ListenableFuture<MediaController>? = null
  private var lock: PowerManager.WakeLock? = null
  private var lastLabel = ""
  private val timeout = Runnable { expire() }

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    try {
      getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(CHANNEL, "Music discovery and downloads", NotificationManager.IMPORTANCE_LOW)
      )
      startForeground(ID, notification(MusicWork.label))
      MusicWork.service = this
      if (!MusicWork.active) { stopSelf(startId); return START_NOT_STICKY }
      if (controller == null) {
        controller = MediaController.Builder(this, SessionToken(this, ComponentName(this, PlaybackService::class.java))).buildAsync()
        lock = getSystemService(PowerManager::class.java)
          .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jPlay:MusicWork").apply { acquire(LIMIT) }
        main.postDelayed(timeout, LIMIT)
      }
    } catch (e: RuntimeException) {
      MusicWork.failed(e)
      stopSelf(startId)
    }
    return START_NOT_STICKY
  }

  private fun notification(label: String): Notification {
    lastLabel = label
    val open = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    return Notification.Builder(this, CHANNEL)
      .setSmallIcon(android.R.drawable.stat_sys_download)
      .setContentTitle("jPlay").setContentText(label).setOnlyAlertOnce(true).setOngoing(true)
      .setContentIntent(PendingIntent.getActivity(this, ID, open, PendingIntent.FLAG_IMMUTABLE))
      .build()
  }

  fun refresh() {
    val label = MusicWork.label
    if (lastLabel != label) {
      try {
        getSystemService(NotificationManager::class.java).notify(ID, notification(label))
      } catch (_: SecurityException) {
        // Notification permission may have been revoked during a transfer.
      }
    }
  }

  private fun expire() {
    MusicWork.failed()
    stopSelf()
  }

  override fun onTimeout(startId: Int, fgsType: Int) = expire()

  override fun onDestroy() {
    main.removeCallbacks(timeout)
    if (MusicWork.service === this) MusicWork.service = null
    lock?.let { if (it.isHeld) it.release() }
    controller?.let { MediaController.releaseFuture(it) }
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  private companion object {
    const val CHANNEL = "music_sync"
    const val ID = 7164
    const val LIMIT = 45 * 60_000L
  }
}
