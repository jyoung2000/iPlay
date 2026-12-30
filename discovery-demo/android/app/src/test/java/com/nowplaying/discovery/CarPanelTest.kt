package com.nowplaying.discovery

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class CarPanelTest {
  @Test fun incompleteGridBackfillsOnSubsequentBrowseButDoesNotRefetchInALoop() {
    assertTrue(CarPanel.gridDue(0,null,100L))
    assertFalse(CarPanel.gridDue(0,1000L,1001L))
    assertTrue(CarPanel.gridDue(8,1000L,9000L))
    assertFalse(CarPanel.gridDue(9,1000L,9000L))
    assertTrue(CarPanel.gridDue(9,1000L,301000L))
  }

  @Test fun eachGridHasItsOwnSingleUseRefresh() {
    val panel = CarPanel()
    val quick = panel.refreshRow(CarPanel.QUICK)
    val releases = panel.refreshRow(CarPanel.STARRED)
    assertEquals(CarPanel.QUICK, CarPanel.gridOf(quick.id))
    assertEquals(CarPanel.STARRED, CarPanel.gridOf(releases.id))
    assertTrue(panel.consumeRefresh(quick.id))
    assertFalse(panel.consumeRefresh(quick.id))
    assertTrue(panel.consumeRefresh(releases.id))
    assertNull(CarPanel.gridOf(CarPanel.HISTORY))
  }

  @Test fun searchAndGridChoicesKeepTheirOrderAsPlaybackAdvances() {
    val requests = CarQueue.Requests()
    val ids = setOf("current", "one", "two", "three", "later")
    assertEquals("current", requests.after("current", "one", ids))
    assertEquals("one", requests.after("current", "two", ids))
    assertEquals("one", requests.next("current", ids))
    assertEquals("two", requests.after("one", "three", ids))
    assertEquals("two", requests.next("one", ids))
    assertEquals("three", requests.next("two", ids))
    assertNull(requests.after(null, "later", ids))
    assertNull(requests.next("later", ids))
  }
  @Test fun showsTheMoodAndAdjustsEachLevel() {
    val panel = CarPanel()
    val state = JSONObject("""{"adventurous":0.8,"popularity":0.1,"newness":0.4,"locked":true,"leading":["Soul","Jazz"]}""")
    val rows = panel.rows(CarPanel.ROOT, state)
    assertEquals("Soul · Jazz", rows.first().subtitle)
    assertTrue(rows.first().title.contains("Locked"))
    assertEquals(listOf("80%", "10%", "40%"), rows.drop(1).take(3).map { it.subtitle })
    listOf("adventurous", "popularity", "newness").forEachIndexed { i, dial ->
      val levels = panel.rows(rows[i + 1].id, state)
      assertEquals(11, levels.size)
      assertEquals(1, levels.count { it.subtitle == "Current level" })
      assertEquals("$dial/70", panel.action(levels[7].id))
    }
    assertEquals("unlock", panel.action(rows.single { it.title == "Unlock mood" }.id))
    assertEquals("clear-mood", panel.action(rows.single { it.title == "Clear mood" }.id))
    assertEquals("lock", panel.action(panel.rows(CarPanel.ROOT, JSONObject()).single { it.title == "Lock mood" }.id))
    assertEquals("history", panel.action(CarPanel.HISTORY))
  }

  @Test fun algorithmPickerIsBesideTheDialsAndOnlyExplicitChoicesChangeIt() {
    val panel = CarPanel()
    val state = JSONObject("""{"algorithms":[{"id":"airwave-default","name":"bob's default","active":true},{"id":"night","name":"Night drive"}]}""")
    val controls = panel.rows(CarPanel.ROOT, state)
    assertEquals(CarPanel.ROOT_COUNT, controls.size)
    assertEquals(CarPanel.Row(CarPanel.ALGORITHMS, "Current algorithm", "bob's default"), controls[4])
    val choices = panel.rows(controls[4].id, state)
    assertEquals(listOf("bob's default", "Night drive"), choices.map { it.title })
    assertEquals("read", panel.action(choices.first().id))
    assertEquals("algorithm/night", panel.action(choices.last().id))
    assertEquals("read", panel.action(choices.last().id))
    assertEquals("read", panel.action("car/controls/apply/algorithm/night"))
    assertTrue(controls.any { it.id == CarPanel.CONFIRM })
    assertTrue(controls.any { it.title == "Clear mood" })
  }

  @Test fun clearingRequiresConfirmationAndBrowserReloadCannotRepeatIt() {
    val panel = CarPanel()
    assertEquals("read", panel.action(CarPanel.CONFIRM))
    assertEquals("read", panel.action("car/controls/apply/clear-queue"))
    val choices = panel.rows(CarPanel.CONFIRM, JSONObject())
    assertEquals("read", panel.action(choices.first().id))
    assertEquals("clear-queue", panel.action(choices.last().id))
    assertEquals("read", panel.action(choices.last().id))
  }
}

class MusicPauseTest {
  @Test fun updaterInterruptsOnlyActiveWorkAndReleasesWaitingDownloads() {
    val gate = MusicPause()
    val calls = mutableListOf<String>()
    val ended = gate.begin { calls.add("finished") }!!
    gate.end(ended)
    val music = gate.begin { calls.add("music") }!!
    val search = gate.begin { calls.add("search") }!!
    gate.startUpdate()
    val waiting = CountDownLatch(1)
    val ready = CountDownLatch(1)
    val worker = thread {
      gate.awaitDownload { waiting.countDown(); false }
      ready.countDown()
    }
    try {
      assertTrue(waiting.await(2, TimeUnit.SECONDS))
      assertEquals(1L, ready.count)
      assertNull(gate.begin {})
      assertEquals(listOf("music", "search"), calls)
      assertTrue(music.paused && search.paused && !ended.paused)
      gate.end(music)
      gate.end(search)
    } finally { gate.finishUpdate() }
    assertTrue(ready.await(2, TimeUnit.SECONDS))
    worker.join(1000)
    assertFalse(gate.begin {}!!.paused)
  }
  @Test fun stopDoesNotWaitForTheUpdater() {
    val gate = MusicPause()
    gate.startUpdate()
    gate.awaitDownload { true }
    assertTrue(gate.updating)
    gate.finishUpdate()
  }
}
