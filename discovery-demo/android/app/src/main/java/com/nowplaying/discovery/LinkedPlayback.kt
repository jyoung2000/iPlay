package com.nowplaying.discovery

import android.content.Context
import android.os.Handler
import android.os.SystemClock
import androidx.media3.common.util.UnstableApi
import com.nowplaying.discovery.engine.EnginePlayer
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/** One transport for the Media3 player, whether the phone page, the car or
 * Bluetooth is controlling it. List restoration and all I/O stay independent. */
@UnstableApi
internal class LinkedPlayback(
  private val context:Context, private val player:EnginePlayer, private val main:Handler
):AutoCloseable {
  private val worker=Executors.newSingleThreadExecutor()
  private val preparation=Executors.newSingleThreadExecutor()
  private var last:HubLink.Session?=null
  private var lease=HubLease()
  private var pending:HubPoint?=null
  private var lastPriority:Pair<String?,String?>?=null
  private var priorityAt=0L
  private var retryAt=0L
  @Volatile private var closed=false
  @Volatile private var preparing=false

  /** Only the confirmed next match is read speculatively, one block in memory.
   * Uncached rows merely request a new priority on the server's existing queue. */
  private fun prioritize(link:HubLink.Session, now:Long) {
    if (!link.preload || preparing) return
    val (song,next)=player.linkedSources()
    if (song==null) { lastPriority=null; return }
    val held=next?.takeUnless { it.ready }?.let { HubLink.cachedSource(it.id) }
    val urls=listOfNotNull(song,next).filter { !it.ready && HubLink.cachedSource(it.id)==null }
      .mapNotNull { it.source }.filter(Downloads::urlAllowed).distinct()
    val priority=urls.joinToString("|") to held
    if ((held==null && urls.isEmpty()) || (priority==lastPriority && now-priorityAt < 90000)) return
    lastPriority=priority
    priorityAt=now
    preparing=true
    preparation.execute {
      try {
        if (closed || link!=HubLink.session(context)) return@execute
        if (held!=null) HubLink.warm(context,held)
        if (urls.isNotEmpty() && !closed) HubLink.exchange(context,link,"preload",JSONObject().put("urls",JSONArray(urls)))
      } catch (_:Exception) { /* A cache miss never blocks a transport action. */ }
      finally { preparing=false }
    }
  }

  private fun schedule(delay:Long) {
    if (!closed) main.postDelayed(tick,delay)
  }

  private val tick=Runnable { sample() }

  fun start() {
    player.linkedStop = { lease.stop(); pending=null }
    worker.execute {
      HubLink.restore(context)
      main.post { if (!closed) sample() }
    }
  }

  private fun sample() {
    if (closed) return
    val link=HubLink.session(context)
    if (link?.client!=last?.client || link?.library!=last?.library) {
      pending=null
      lease=HubLease()
      lastPriority=null
      retryAt=0L
    }
    last=link
    if (link==null || MusicPause.shared.updating) { schedule(2500); return }
    if (link.preload) player.reconsiderLinked()
    pending?.let {
      if (player.playWhenReady) pending=null
      else if (player.follow(it)) { pending=null; HubLink.acceptSession(context,link,it.session) }
    }
    val now=SystemClock.elapsedRealtime()
    prioritize(link,now)
    if (retryAt>now) { schedule(1000); return }
    val request=lease.next(player.linkedPoint(link.id),now)
    if (request==null) { schedule(1000); return }
    val revision=player.transportRevision
    worker.execute {
      val result=runCatching {
        val body=JSONObject().put("library",link.library).put("client",link.client).put("action",request.action).put("compact",true)
        if (request.action=="claim" || request.action=="update") body.put("point",request.point!!.json())
        HubLink.exchange(context,link,"playhead",body)
      }
      main.post {
        if (closed) return@post
        val current=HubLink.session(context)
        if (current?.library==link.library && current.client==link.client) {
          try {
            val data=result.getOrThrow()
            val answer=lease.receive(request,data)
            if (player.transportRevision==revision) {
              if (answer.pause) player.pagePlay(false)
              if (answer.restore!=null && !player.playWhenReady) {
                lease.followed(data.getLong("revision"))
                pending=answer.restore.takeUnless {
                  data.optBoolean("own") && player.restoredAt > it.updatedAt
                }
              }
            }
          } catch (_:Exception) {
            lease.failed(request)
            retryAt=SystemClock.elapsedRealtime()+8000
          }
        }
        schedule(if (pending!=null) 0 else 750)
      }
    }
  }

  override fun close() {
    closed=true
    player.linkedStop=null
    main.removeCallbacks(tick)
    worker.shutdownNow()
    preparation.shutdownNow()
    HubLink.discardWarm()
  }
}
