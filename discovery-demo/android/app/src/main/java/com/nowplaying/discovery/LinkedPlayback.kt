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
  private val watcher=Executors.newSingleThreadExecutor()
  private var cursor=QueueWatchCursor()
  private var watchAfter=0L
  private var watching=false
  private var exchanging=false
  private var expedited=false
  private var last:HubLink.Session?=null
  private var lease=HubLease()
  private var pending:HubPoint?=null
  private var priority=LinkedPreloadPlan()
  private var retryAt=0L
  @Volatile private var closed=false
  private var preparing=false

  /** Uncached rows request priority on the server. For confirmed files keep
   * just the first block, one request at a time on the background worker. */
  private fun prioritize(link:HubLink.Session, now:Long) {
    if (!link.preload || preparing) return
    val (song,next)=player.linkedSources()
    val plan=priority
    val (urls,held)=plan.window(now,song,next,HubLink::cachedSource) ?: return
    preparing=true
    preparation.execute {
      try {
        if (closed || link!=HubLink.session(context)) return@execute
        // Give a missing current song first claim on the server. A failed
        // request must not prevent the already held next file from warming.
        if (urls.isNotEmpty()) runCatching {
          val reply=HubLink.exchange(context,link,"preload",JSONObject().put("urls",JSONArray(urls)))
          val count=reply.optInt("count",0)
          main.post { if (!closed && priority === plan) plan.admitted(SystemClock.elapsedRealtime(),urls,count) }
        }
        for (source in held) {
          if (closed || MusicPause.shared.updating || link != HubLink.session(context)) break
          runCatching { HubLink.warm(context,source) }
        }
      } catch (_:Exception) { /* A cache miss never blocks a transport action. */ }
      finally {
        // Re-read the latest queue after each small batch. A fast listener
        // may have passed the entire old window while a range was in flight.
        // The plan's cooldown ends the chain when the new window is covered.
        main.post {
          preparing=false
          if (!closed && !MusicPause.shared.updating && link==HubLink.session(context) && priority===plan)
            prioritize(link,SystemClock.elapsedRealtime())
        }
      }
    }
  }

  private fun schedule(delay:Long) {
    if (closed) return
    if (exchanging) { expedited=true;return }
    main.removeCallbacks(tick)
    main.postDelayed(tick,if(expedited) 0 else delay)
    expedited=false
  }

  private val tick=Runnable { sample() }
  private val refill=Runnable {
    val link=last
    if (!closed && !MusicPause.shared.updating && link!=null && link==HubLink.session(context))
      prioritize(link,SystemClock.elapsedRealtime())
  }

  fun start() {
    player.linkedStop = { lease.stop(); pending=null; schedule(0) }
    player.linkedChange = {
      // A slow playhead sync must not defer a new preload window. Coalesce
      // changes in one looper turn without retaining a backlog of old queues.
      if (exchanging && !preparing) {
        main.removeCallbacks(refill)
        main.post(refill)
      }
      schedule(0)
    }
    worker.execute {
      HubLink.restore(context)
      main.post { if (!closed) sample() }
    }
  }

  private fun noteReset(link:HubLink.Session,data:JSONObject):Boolean {
    val reset=data.optLong("queueResetRev",0L)
    if(reset<=HubLink.knownReset(link))return false
    pending=null
    player.notifyQueueReset(reset)
    return true
  }

  // A blocked watch cannot hold up Play, Pause, a new selection or the
  // separate cache-priority worker. Only the main thread updates the cursor.
  private fun watch(link:HubLink.Session,now:Long) {
    if(watching || now<watchAfter)return
    val previous=cursor
    watching=true
    watcher.execute {
      val result=runCatching {
        val body=JSONObject().put("library",link.library).put("client",link.client)
          .put("action","poll").put("compact",true).put("watchQueue",previous.json())
        HubLink.exchange(context,link,"playhead",body)
      }
      main.post {
        watching=false
        if(closed)return@post
        val current=HubLink.session(context)
        if(current?.library!=link.library || current.client!=link.client || MusicPause.shared.updating)return@post
        val data=result.getOrNull()
        val next=data?.let { QueueWatchCursor.from(it) }
        val at=SystemClock.elapsedRealtime()
        if(next==null){
          watchAfter=at+if(data==null)8000L else 60000L
          return@post
        }
        cursor=next
        watchAfter=at+200L
        noteReset(current,data)
        if(next.revision!=previous.revision || next.order!=previous.order || next.sync!=previous.sync)
          player.notifyQueueRevision(current,next.revision,next.order,next.sync!=previous.sync)
        if(next.playback!=previous.playback && !data.optBoolean("own")){
          lease.changed(next.playback)
          schedule(0)
        } else schedule(200)
      }
    }
  }

  private fun sample() {
    if (closed) return
    val link=HubLink.session(context)
    if (link?.client!=last?.client || link?.library!=last?.library || link?.preload!=last?.preload) {
      pending=null
      lease=HubLease()
      cursor=QueueWatchCursor()
      watchAfter=0L
      priority=LinkedPreloadPlan()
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
    watch(link,now)
    prioritize(link,now)
    if (retryAt>now) { schedule(1000); return }
    val request=lease.next(player.linkedPoint(link.id),now)
    if (request==null) { schedule(1000); return }
    val revision=player.transportRevision
    exchanging=true
    worker.execute {
      val result=runCatching {
        val body=JSONObject().put("library",link.library).put("client",link.client).put("action",request.action).put("compact",true)
        if (request.action=="claim" || request.action=="update") body.put("point",request.point!!.json())
        HubLink.exchange(context,link,"playhead",body)
      }
      main.post {
        exchanging=false
        if (closed) return@post
        val current=HubLink.session(context)
        if (current?.library==link.library && current.client==link.client) {
          try {
            val data=result.getOrThrow()
            val reset=noteReset(current,data)
            val answer=lease.receive(request,data)
            if (!reset && !data.optBoolean("own") && answer.restore?.playing == true)
              ListeningIdle.remotePlayback()
            if (player.transportRevision==revision) {
              if (answer.pause) player.pagePlay(false)
              if (!reset && answer.restore!=null && !player.playWhenReady) {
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
    player.linkedChange=null
    main.removeCallbacks(tick)
    main.removeCallbacks(refill)
    worker.shutdownNow()
    watcher.shutdownNow()
    preparation.shutdownNow()
    HubLink.discardWarm()
  }
}
