package com.nowplaying.discovery

import android.content.Context

import android.os.Looper
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.nowplaying.discovery.engine.EngineHub
import com.nowplaying.discovery.engine.EnginePlayer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** CAR-QUEUE-HANDOFF-001: a phone snapshot can precede player or page attachment. */
@UnstableApi
@RunWith(AndroidJUnit4::class)
class CarTransportPolicyTest {
  private val ctx: Context get() = ApplicationProvider.getApplicationContext()
  private val instr get() = InstrumentationRegistry.getInstrumentation()
  private lateinit var player: EnginePlayer
  private var previousPlayer: EnginePlayer? = null
  private var previousPage: EnginePlayer.Page? = null
  private val page = object : EnginePlayer.Page {
    override val live = true
    override fun command(cmd: JSONObject) {}
    override fun state(json: JSONObject) {}
  }
  private val songs = (1..3).map { i -> JSONObject().put("id", "handoff$i").put("title", "Queue handoff fixture $i")
    .put("artist", "Instrumentation fixture").put("durationMs", 180000).put("ready", false) }

  @Before fun setUp() {
    // Borrow the bridge, not the service lifecycle. Stopping an in-flight Media3 foreground start
    // from a prior test can trip Android's promotion deadline. Leave that service intact and
    // temporarily detach its player so it cannot consume this fixture's pending phone load.
    instr.runOnMainSync {
      val field = EngineHub::class.java.getDeclaredField("player").apply { isAccessible = true }
      val pageField = EngineHub::class.java.getDeclaredField("page").apply { isAccessible = true }
      previousPlayer = field.get(EngineHub) as? EnginePlayer
      previousPage = pageField.get(EngineHub) as? EnginePlayer.Page
      previousPage?.let { EngineHub.detachPage(it) }
      previousPlayer?.let { EngineHub.detachPlayer(it) }
    }
    // EngineHub posts to the main handler. Drain those posts without waiting for a busy
    // service/WebView to reach global idle (which may never happen during a full suite).
    instr.runOnMainSync { }
    instr.runOnMainSync {
      player = EnginePlayer(ctx, Looper.getMainLooper(), resolve = { null }, stream = { null }, manageFocus = false)
      // The page's initial snapshot arrives before a player exists; do not rely on another push.
      val list = JSONArray(songs)
      MediaHub.apply(JSONObject().put("state", JSONObject().put("queue", list)).put("library", JSONObject().put("songs", list)))
    }
    instr.runOnMainSync { }
  }
  @After fun tearDown() {
    EngineHub.detachPage(page)
    EngineHub.detachPlayer(player)
    instr.runOnMainSync { }
    instr.runOnMainSync { player.release() }
    previousPage?.let { EngineHub.attachPage(it) }
    previousPlayer?.let { EngineHub.attachPlayer(it) }
    instr.runOnMainSync { }
  }
  private fun loadMiddle() = EngineHub.fromPage(JSONObject().put("op", "load").put("song", songs[1])
    .put("play", false).put("rev", Int.MAX_VALUE).toString())
  private fun assertFullTimeline() {
    instr.runOnMainSync { }
    instr.runOnMainSync {
      assertEquals("the full phone queue survives initialization", 3, player.mediaItemCount)
      assertEquals("the phone's chosen song stays current", "handoff2", player.currentMediaItem?.mediaId)
      assertEquals(1, player.currentMediaItemIndex)
      assertTrue(player.hasNextMediaItem())
      assertTrue(player.hasPreviousMediaItem())
      assertTrue(player.isCommandAvailable(Player.COMMAND_SEEK_TO_NEXT))
      assertTrue(player.isCommandAvailable(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM))
      assertTrue(player.isCommandAvailable(Player.COMMAND_SEEK_TO_PREVIOUS))
      assertTrue(player.isCommandAvailable(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM))
      assertFalse("music controls must not offer timed forward jumps", player.isCommandAvailable(Player.COMMAND_SEEK_FORWARD))
      assertFalse("music controls must not offer timed back jumps", player.isCommandAvailable(Player.COMMAND_SEEK_BACK))
    }
  }
  @Test fun pageAndPendingLoadBeforeTheServiceStillRestoreTheFullPhoneQueue() {
    EngineHub.attachPage(page)
    loadMiddle()
    EngineHub.attachPlayer(player)
    assertFullTimeline()
  }
  @Test fun aPageAttachingAfterTheServiceReplaysItsAlreadyPublishedQueue() {
    EngineHub.attachPlayer(player)
    EngineHub.attachPage(page)
    loadMiddle()
    assertFullTimeline()
  }
  @Test fun idleRefillStagesEachBatchWithoutCountingTheFirstSongAsPlayed() {
    instr.runOnMainSync {
      val fresh = MediaHub.songsOf(JSONArray(songs))
      MediaHub.retireIdleQueue()
      assertTrue(MediaHub.state.queue.isEmpty())
      assertTrue(MediaHub.songs.isEmpty())
      assertEquals(1, player.appendFound(fresh.take(1)))
      assertEquals(2, player.appendFound(fresh))
      assertEquals(fresh.map { it.id }, player.queueEntries().map { it.first })
      assertTrue(player.queueSnapshot().control.played.isEmpty())
      assertFalse(player.playWhenReady)
    }
  }

  @Test fun aPausedHandoffCannotReinsertASongRemovedByDocker() {
    instr.runOnMainSync {
      val rows = MediaHub.songsOf(JSONArray(songs))
      player.linkedQueue(rows)
      val point = HubPoint(rows.first().id, 2300, 180000, false, "fixture", false,
        com.nowplaying.discovery.engine.PlayQueue.Repeat.OFF, rows.map { it.id }, emptyList())
      assertTrue(player.follow(point))
      player.linkedQueue(rows.drop(1).reversed())
      assertEquals(listOf("handoff3", "handoff2"), player.queueSongs().map { it.id })
      assertTrue(player.queueSnapshot().control.staged)
      assertTrue(player.queueSnapshot().control.heard.isEmpty())
      assertFalse(player.follow(point))
      assertEquals(null, player.linkedPoint("fixture"))
      assertFalse(player.playWhenReady)
      player.linkedQueue(emptyList(), cleared = true)
      assertFalse(player.follow(point))
      assertTrue(player.queueSongs().isEmpty())
    }
  }

  @Test fun aCarOnlyRefreshUsesTheSharedModeAndSkipsHeardRowsWithoutRestarting() {
    instr.runOnMainSync {
      val rows = MediaHub.songsOf(JSONArray(songs)).mapIndexed { i, song -> song.copy(heard = i == 0) }
      player.linkedQueue(rows, shuffle = true)
      assertTrue(player.shuffleModeEnabled)
      assertEquals("handoff2", player.currentMediaItem?.mediaId)
      assertTrue(player.queueSnapshot().control.staged)
      assertTrue(player.queueSnapshot().control.played.isEmpty())
      val point = HubPoint("handoff2", 29000, 180000, false, "fixture", true,
        com.nowplaying.discovery.engine.PlayQueue.Repeat.OFF, rows.map { it.id }, listOf("handoff2", "handoff1"))
      assertTrue(player.follow(point))
      player.linkedQueue(rows.reversed())
      assertTrue(player.shuffleModeEnabled)
      assertEquals("handoff2", player.currentMediaItem?.mediaId)
      assertEquals(29000L, player.queueSnapshot().positionMs)
      assertFalse(player.playWhenReady)
      player.linkedQueue(rows, shuffle = false)
      assertFalse(player.shuffleModeEnabled)
      assertEquals("handoff2", player.currentMediaItem?.mediaId)
      assertFalse(player.playWhenReady)
    }
  }

  @Test fun theServiceUpdatesTheQueueReplayedToThePhoneBeforePlayerAttachment() {
    val rows = MediaHub.songsOf(JSONArray(songs)).drop(1).reversed()
    instr.runOnMainSync {
      EngineHub.linkedQueue(HubLink.Session("fixture", "device", "session", false), rows, shuffle = true)
      assertTrue(MediaHub.state.shuffle)
      assertEquals(true, MediaHub.serviceShuffle)
      assertEquals(rows, MediaHub.state.queue)
      assertEquals(rows, EngineHub.queueForCar())
    }
  }

  @Test fun aDryCarNextSurvivesOldDockerCopiesAndPlaysOnlyFreshArrivals() {
    instr.runOnMainSync {
      val prefix = "dry${System.nanoTime()}-"
      val rows = MediaHub.songsOf(JSONArray(songs)).mapIndexed { i, song ->
        song.copy(id = prefix + i, ready = true, source = "https://music.youtube.com/watch?v=fixture123$i")
      }
      val (old, now, fresh) = rows
      var requests = 0
      player.onQueueDry = { requests++ }
      player.linkedQueue(listOf(old.copy(heard = true), now), shuffle = true)
      assertEquals(now.id, player.currentMediaItem?.mediaId)
      player.pagePlay(true)
      player.pagePlay(false)
      assertEquals(listOf(now.id), player.queueSnapshot().control.played)
      assertTrue(player.hasNextMediaItem())
      player.seekToNext()
      player.seekToNext()
      assertEquals("overlapping dry requests share one discovery job", 1, requests)
      player.linkedQueue(listOf(old), shuffle = true)
      assertEquals(now.id, player.currentMediaItem?.mediaId)
      player.linkedQueue(listOf(old, fresh), shuffle = true)
      assertEquals(fresh.id, player.currentMediaItem?.mediaId)
      assertEquals(listOf(now.id, fresh.id), player.queueSnapshot().control.played)
      assertFalse("skipping when paused must leave the car paused", player.playWhenReady)
      player.linkedQueue(listOf(old, now, fresh), shuffle = true)
      assertEquals("jplay:find-more", player.getMediaItemAt(player.nextMediaItemIndex).mediaId)
      player.seekToNext()
      assertEquals(2, requests)
      assertEquals(fresh.id, player.currentMediaItem?.mediaId)
      player.clearMediaItems()
      assertTrue("clearing the short projected timeline clears hidden songs too", player.queueSongs().isEmpty())
    }
  }

  @Test fun genericPlayOnAnAllHeardPreviewWaitsForTheFirstFreshRow() {
    instr.runOnMainSync {
      var requests = 0
      player.onQueueDry = { requests++ }
      val old = MediaHub.songsOf(JSONArray(songs)).first().copy(heard = true)
      player.linkedQueue(listOf(old), shuffle = true)
      player.pagePlay(true)
      assertTrue(player.queueSnapshot().control.staged)
      assertTrue(player.queueSnapshot().control.played.isEmpty())
      assertEquals(1, requests)
      val new = old.copy(id = "fresh${System.nanoTime()}", heard = false, ready = true,
        source = "https://music.youtube.com/watch?v=fixture1234")
      player.linkedQueue(listOf(old.copy(heard = false), new), shuffle = true)
      assertEquals(new.id, player.currentMediaItem?.mediaId)
      assertEquals(listOf(new.id), player.queueSnapshot().control.played)
      player.pagePlay(false)
    }
  }

  @Test fun clearingAPopulatedCarQueueDoesNotCrashTheSession() {
    EngineHub.attachPage(page)
    EngineHub.attachPlayer(player)
    loadMiddle()
    assertFullTimeline()
    instr.runOnMainSync {
      player.clearMediaItems()
      assertEquals(0, player.mediaItemCount)
      assertFalse(player.playWhenReady)
    }
  }
  @Test fun removingTheCurrentItemKeepsTheRemainingQueueNavigable() {
    EngineHub.attachPage(page)
    EngineHub.attachPlayer(player)
    loadMiddle()
    assertFullTimeline()
    instr.runOnMainSync {
      player.removeMediaItem(1)
      assertEquals(2, player.mediaItemCount)
      assertEquals("handoff3", player.currentMediaItem?.mediaId)
      assertEquals(1, player.currentMediaItemIndex)
    }
  }
}
