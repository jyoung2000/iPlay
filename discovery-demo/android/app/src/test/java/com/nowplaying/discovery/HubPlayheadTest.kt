package com.nowplaying.discovery

import com.nowplaying.discovery.engine.PlayQueue
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class HubPlayheadTest {
  private val local=HubPoint("b",12000,210000,true,"abc123",true,PlayQueue.Repeat.ONCE,listOf("b","a"),listOf("b"))
  @Test fun passiveDiscoverRespectsTheServerExpiryBoundaryAndActiveHandoffs() {
    val paused = local.copy(playing=false, updatedAt=1000, repeat=PlayQueue.Repeat.OFF)
    val boundary = paused.updatedAt + 3_600_000
    assertFalse(paused.staleForDiscover(boundary - 1))
    assertTrue(paused.staleForDiscover(boundary))
    assertFalse(paused.copy(playing=true).staleForDiscover(boundary))
    assertFalse(paused.copy(durationMs=0).staleForDiscover(2000))
    val ended = paused.copy(positionMs=paused.durationMs)
    assertTrue(ended.staleForDiscover(2000))
    assertFalse(ended.copy(repeat=PlayQueue.Repeat.ALL).staleForDiscover(2000))
    assertFalse(ended.copy(playing=true).staleForDiscover(2000))
  }
  @Test fun oldProgressRemainsAvailableButCannotReplaceALocalChoice() {
    val lease = HubLease()
    val response = response(false, 1, local.copy(playing=false)).put("serverTime", 9L*86_400_000)
    val pause = lease.receive(lease.next(null, 1000)!!, response).restore!!
    assertTrue(pause.staleForDiscover(response.getLong("serverTime")))
    assertEquals(12000L, pause.positionMs)
    assertTrue(pause.matchesPausedRestore("b", 12000, 999))
    assertFalse(pause.matchesPausedRestore("a", 12000, 999))
    assertFalse(pause.matchesPausedRestore("b", 12001, 999))
    assertFalse(pause.matchesPausedRestore("b", 12000, 1001))
    assertFalse(pause.matchesPausedRestore("b", 12000, 0))
  }
  private fun response(own:Boolean, revision:Long,point:HubPoint=local) = JSONObject()
    .put("ok",true).put("own",own).put("accepted",own).put("revision",revision)
    .put("point",point.json().put("updatedAt",1000)).put("serverTime",2000)
  private fun claim(lease:HubLease) {
    val start=lease.next(local,1000)!!
    assertEquals("claim",start.action)
    assertNull(lease.receive(start,response(true,1)).restore)
  }
  @Test fun pausedFollowerAdoptsOnlyOnceAndNeverReclaimsUntilUserPlays() {
    val lease=HubLease()
    val req=lease.next(null,1000)!!
    assertEquals("poll",req.action)
    val received=lease.receive(req,response(false,5))
    assertFalse(received.pause)
    assertEquals(13000L,received.restore!!.positionMs)
    lease.followed(5)
    val paused=received.restore.copy(playing=false)
    assertNull(lease.next(paused,3000))
    val next=lease.next(paused,14000)!!
    assertEquals("poll",next.action)
    assertNull(lease.receive(next,response(false,5)).restore)
    assertEquals("claim",lease.next(local,14100)!!.action)
  }
  @Test fun watchWakesFollowerBeforeNextHeartbeatWithoutStealingPlayback() {
    val lease=HubLease()
    lease.receive(lease.next(null,1000)!!,response(false,5))
    lease.changed(5)
    assertNull(lease.next(null,1100))
    lease.changed(6)
    val poll=lease.next(null,1150)!!
    assertEquals("poll",poll.action)
    assertEquals("next",lease.receive(poll,response(false,6,local.copy(key="next"))).restore!!.key)
    assertNull(lease.next(null,1200))
    lease.changed(7)
    assertEquals("claim",lease.next(local,1300)!!.action)
  }
  @Test fun watchUsesOnlyBoundedRevisionFieldsAndAcceptsClearedQueue() {
    val data=response(false,9)
    assertNull(QueueWatchCursor.from(data))
    data.put("queueRev",0).put("queueResetRev",21L).put("queueOrderVersion",7)
    val cursor=QueueWatchCursor.from(data)!!
    assertEquals(QueueWatchCursor(21,7,9),cursor)
    assertEquals(4,cursor.json().length())
    assertEquals(0L,cursor.json().getLong("sync"))
    assertEquals(45L,QueueWatchCursor.from(data.put("syncVersion",45))!!.json().getLong("sync"))
    assertNull(QueueWatchCursor.from(data.put("syncVersion",-1)))
    data.remove("syncVersion")
    assertFalse(cursor.json().has("point"))
    assertNull(QueueWatchCursor.from(data.put("queueOrderVersion",-1)))
  }
  @Test fun activeUpdatesOnHeartbeatSkipSeekPauseAndExplicitStopOnly() {
    val lease=HubLease()
    claim(lease)
    assertNull(lease.next(local.copy(positionMs=18000),7000))
    var revision=1L
    fun update(p:HubPoint,time:Long) {
      val next=lease.next(p,time)!!
      assertEquals("update",next.action)
      lease.receive(next,response(true,++revision,p))
    }
    update(local.copy(positionMs=20000),9000)
    update(local.copy(positionMs=80000),9100)
    update(local.copy(key="a",positionMs=100),9500)
    update(local.copy(key="a",positionMs=500,playing=false),9900)
    assertNull(lease.next(local.copy(key="a",positionMs=500,playing=false),10000))
    lease.stop()
    assertEquals("clear",lease.next(null,11000)!!.action)
  }
  @Test fun takeoverPausesPlaybackAndNoReclaimAfterLostResponse() {
    val lease=HubLease()
    val start=lease.next(local,0)!!
    lease.failed(start)
    val retry=lease.next(local,8000)!!
    assertEquals("update",retry.action)
    val result=lease.receive(retry,response(false,9,local.copy(key="a")))
    assertTrue(result.pause)
    assertEquals("a",result.restore!!.key)
    assertNull(lease.next(result.restore.copy(playing=false),8200))
  }
  @Test fun onlyPreviouslyKnownTrackKeysCanParticipateInTheRestoredRound() {
    val old=PlayQueue.Control(0,PlayQueue.Repeat.OFF,false,listOf("a"),emptyList(),emptyList(),staged=true)
    val remote=local.copy(order=listOf("b","bogus","a"),heard=listOf("gone","a"))
    assertNull(remote.controls(old,listOf("a")))
    val restored=remote.controls(old,listOf("a","b"))!!
    assertEquals(1,restored.index)
    assertFalse(restored.staged)
    assertEquals(listOf("b","a"),restored.order)
    assertEquals(listOf("a","b"),restored.heard)
    assertEquals(PlayQueue.Repeat.ONCE,restored.repeat)
    assertTrue(restored.shuffle)
  }
  @Test fun aHandoffHeardSetCannotInventForwardPlaybackAfterTheCurrentSong() {
    val rows = listOf("a", "b", "c", "d")
    val queue = PlayQueue<String>({ it }, { true })
    queue.stage(rows)
    val point = local.copy(repeat = PlayQueue.Repeat.OFF, order = rows, heard = listOf("b", "a", "c"))
    queue.restore(rows, point.controls(queue.control(), rows)!!)
    assertEquals("b", queue.current)
    assertEquals("d", queue.peekNextPressed()?.let(rows::get))
    assertEquals("d", queue.advance(false)?.let(rows::get))
    assertNull(queue.advance(true))
  }
  @Test fun aPartialHandoffKeepsTheRoundAcrossAServiceRestart() {
    val rows = listOf("a", "b", "c", "d")
    val queue = PlayQueue<String>({ it }, { true }).apply { playsOnce = true; shuffle = true }
    queue.set(rows, 0)
    queue.advance(true)
    val point = local.copy(key = "c", repeat = PlayQueue.Repeat.OFF, order = rows, heard = emptyList())
    queue.restore(rows, point.controls(queue.control(), rows)!!)
    assertEquals(listOf("a", "b", "c"), queue.playedForPage())
    assertEquals("d", queue.advance(true)?.let(rows::get))
    assertNull(queue.advance(false))
  }
  @Test fun aNewListeningSessionDoesNotInheritAPreviousRound() {
    val q = PlayQueue<String>({ it }, { true })
    q.set(listOf("a", "b"), 0)
    val restored = local.controls(q.control(), listOf("a", "b"), sameSession = false)!!
    assertEquals(listOf("b"), restored.heard)
    assertEquals(listOf("b"), restored.trail)
  }
  @Test fun malformedPointsOrUntrustedTrackAddressesAreIgnored() {
    val data=local.json().put("updatedAt",1000)
    for (key in listOf("","imported:content://secret","https://private", "a".repeat(513))) {
      assertNull(HubPoint.read(data.put("key",key)))
    }
    val fallback=JSONObject().put("key","b").put("title","Synthetic fixture").put("artist","Test")
      .put("provider","ytmusic").put("platform_id","fixture0011").put("source","content://private").put("token","private")
    val point=HubPoint.read(data.put("key","b").put("track",fallback))!!
    assertFalse(point.json().toString().contains("private"))
    assertEquals("https://music.youtube.com/watch?v=fixture0011",point.song()!!.source)
    assertFalse(point.song()!!.ready)
    assertNull(HubPoint.read(data.put("session","bad id")))
  }
  @Test fun guestPointExpiresAtTwoHoursButAutomaticLinkHasNoIdleDeadline() {
    val start=10000L
    val deadline=start+7200000L
    assertEquals(25000L,NativeStateCodec.resumePosition(start,25000,deadline-1,false))
    assertEquals(0L,NativeStateCodec.resumePosition(start,25000,deadline,false))
    assertEquals(25000L,NativeStateCodec.resumePosition(start,25000,deadline+100000000L,true))
  }
}
