package com.nowplaying.discovery

import com.nowplaying.discovery.engine.PlayQueue
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

/** Only track keys and player controls cross devices. No URLs or local media IDs. */
internal data class HubPoint(
  val key: String, val positionMs: Long, val durationMs: Long, val playing: Boolean,
  val session: String, val shuffle: Boolean, val repeat: PlayQueue.Repeat,
  val order: List<String>, val heard: List<String>, val updatedAt: Long = 0, val track:JSONObject?=null,
) {
  fun json() = JSONObject().put("key", key).put("positionMs", positionMs).put("durationMs", durationMs)
    .put("playing", playing).put("session", session).put("shuffle", shuffle)
    .put("repeat", repeat.name.lowercase()).put("order", JSONArray(order)).put("heard", JSONArray(heard))
    .apply { if (updatedAt > 0) put("updatedAt", updatedAt); if (track!=null) put("track",track) }

  fun song():MediaHub.Song? {
    val row=track ?: return null
    if (row.optString("key")!=key || row.optString("title").isBlank()) return null
    val id=row.optString("platform_id")
    val source=if (row.optString("provider")=="ytmusic" && Regex("[A-Za-z0-9_-]{11}").matches(id))
      "https://music.youtube.com/watch?v=$id" else null
    return MediaHub.Song(key,row.optString("title").take(200),row.optString("artist").take(200),
      null,null,durationMs,false,source)
  }

  /** The account keeps paused progress for explicit resume. Match the server's
   * Discover cursor when deciding whether a passive client should take it over. */
  fun staleForDiscover(serverTime: Long): Boolean = !playing && (
    NativeStateCodec.isNewSession(updatedAt, serverTime) ||
      (repeat == PlayQueue.Repeat.OFF && durationMs > 0 && positionMs >= durationMs)
    )

  /** A previous client may have persisted a passive handoff as a selection.
   * Never replace newer local progress or a different manual choice. */
  fun matchesPausedRestore(key: String?, position: Long, stoppedAt: Long): Boolean =
    !playing && this.key == key && positionMs == position && stoppedAt in 1..updatedAt

  fun controls(previous: PlayQueue.Control, keys: List<String>, sameSession: Boolean = true): PlayQueue.Control? {
    val index = keys.indexOf(key)
    if (index < 0) return null
    val valid = keys.toHashSet()
    val local = previous.takeIf { sameSession }
    val round = (local?.heard.orEmpty() + heard.filter { it in valid } + key).distinct()
    // A heard set carries no playback order. Only an intentional Previous
    // should create forward history for Next or gapless playback.
    val trail = local?.trail.orEmpty().takeWhile { it != key } + key
    return previous.copy(index = index, repeat = repeat, shuffle = shuffle,
      order = order.filter { it in valid }.ifEmpty { previous.order }, nextRound = emptyList(),
      heard = round, played = (local?.played.orEmpty() + round).distinct(), trail = trail, staged = false,
      peerHeard = local?.peerHeard.orEmpty())
  }

  companion object {
    val idPattern = Regex("[A-Za-z0-9_-]{1,96}")
    private val privateKey=Regex("^(?:imported|content|https?|file):",RegexOption.IGNORE_CASE)
    fun safeKey(key:String) = key.isNotBlank() && key.length<=512 && key.none { it.code<32 } && !privateKey.containsMatchIn(key)
    fun keys(rows: JSONArray?): List<String> = if (rows == null) emptyList() else
      (0 until minOf(500,rows.length())).mapNotNull { rows.opt(it) as? String }
        .filter(::safeKey).distinct()
    fun read(o: JSONObject?): HubPoint? {
      val key = o?.opt("key") as? String ?: return null
      val session = o.optString("session","")
      val duration = o.optLong("durationMs",0L)
      val position = o.optLong("positionMs",-1L)
      val stamp = o.optLong("updatedAt",0L)
      if (!safeKey(key) || !idPattern.matches(session) || stamp <= 0 ||
          duration !in 0..86400000L || position !in 0..86400000L) return null
      val repeat = PlayQueue.Repeat.entries.firstOrNull { it.name.equals(o.optString("repeat"),true) } ?: PlayQueue.Repeat.OFF
      val track=o.optJSONObject("track")?.takeIf {
        it.optString("key")==key && it.optString("title").isNotBlank() && it.optString("provider")!="imported"
      }?.let { raw ->
        JSONObject().put("key",key).put("title",raw.optString("title").take(200)).put("artist",raw.optString("artist").take(200))
          .put("artists",JSONArray(keys(raw.optJSONArray("artists")).take(30)))
          .put("duration",raw.optInt("duration").coerceIn(0,86400)).put("provider",raw.optString("provider").take(40))
          .put("platform_id",raw.optString("platform_id").take(256))
      }
      return HubPoint(key, if (duration>0) minOf(position,duration) else position, duration, o.optBoolean("playing"),
        session,o.optBoolean("shuffle"), repeat,keys(o.optJSONArray("order")),keys(o.optJSONArray("heard")),stamp,track)
    }
  }
}

/** A passive or restored service never claims a paused point. Only starting local
 * playback takes ownership. Once lost, even a delayed update cannot steal it back. */
internal class HubLease {
  data class Request(val action: String, val point: HubPoint?, val at: Long)
  data class Reply(val pause: Boolean, val restore: HubPoint?)
  private var active = false
  private var own = false
  private var stopped = false
  private var previous: HubPoint? = null
  private var sentAt = -1L
  private var adopted = -1L
  private var confirmed = -1L
  private var notified = -1L

  fun changed(revision: Long) { notified=maxOf(notified,revision) }

  fun stop() { stopped = true }
  fun followed(revision: Long) { adopted = revision }

  fun next(point: HubPoint?, now: Long): Request? {
    val wasActive = active
    active = point?.playing == true
    val prior = previous
    val interval = now - sentAt
    val action = when {
      stopped && !active && (own || wasActive) -> "clear"
      active && !wasActive -> "claim"
      notified > confirmed -> "poll"
      active && !own -> "poll"
      own && point != null && (wasActive != active || prior?.key != point.key ||
        (active && interval >= 8000) ||
        abs(point.positionMs - (prior.positionMs + if (active) interval else 0L)) >= 2000 ||
        prior.shuffle != point.shuffle || prior.repeat != point.repeat || prior.order != point.order) -> "update"
      sentAt < 0 || interval >= 12000 -> "poll"
      else -> return null
    }
    stopped = false
    return Request(action, point, now)
  }

  /** Do not turn a transient network failure into a secondary playback owner. */
  fun failed(r: Request) {
    sentAt = r.at
    // An ambiguous claim must be retried as an update. Never reclaim from
    // another device just because the response was lost.
    if (r.action == "claim" || r.action == "update") { own=true; previous=null }
    if (r.action == "clear") stopped = true
  }

  fun receive(r: Request, data: JSONObject): Reply {
    check(data.optBoolean("ok"))
    val revision = data.getLong("revision")
    confirmed = revision
    val lost = !data.optBoolean("own") && own && active
    own = data.optBoolean("own") && r.action != "clear" && (own || r.action == "claim")
    if (lost) active = false
    sentAt = r.at
    if (r.action != "poll") previous = r.point
    if (r.action == "clear") { previous = null; adopted = revision }
    val point = if (!own && !active && revision != adopted) HubPoint.read(data.optJSONObject("point"))?.let {
      val drift=if (it.playing) (data.optLong("serverTime",it.updatedAt)-it.updatedAt).coerceIn(0L,10000L) else 0L
      it.copy(positionMs=(it.positionMs+drift).coerceAtMost(it.durationMs.takeIf { d->d>0 } ?: 86400000L))
    } else null
    return Reply(lost,point)
  }
}

/** Never send track details on a held request. Only a normal lease exchange
 * can apply a playback point. Each pairing starts with a new cursor. */
internal data class QueueWatchCursor(val revision:Long=0,val order:Long=0,val playback:Long=0,val sync:Long=0) {
  fun json()=JSONObject().put("rev",revision).put("order",order).put("playback",playback).put("sync",sync)
  companion object {
    fun from(data:JSONObject):QueueWatchCursor? {
      if(!data.optBoolean("ok"))return null
      val rev=data.optLong("queueRev",-1L)
      val order=data.optLong("queueOrderVersion",-1L)
      val playback=data.optLong("revision",-1L)
      val sync=data.optLong("syncVersion",0L)
      if(rev<0 || order<0 || playback<0 || sync<0)return null
      return QueueWatchCursor(maxOf(rev,data.optLong("queueResetRev",0L)),order,playback,sync)
    }
  }
}
