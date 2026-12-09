package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** CAR-QUEUE-SYNC-001 (owner, 2026-12-09): which list the car shows as its queue. */
class CarQueueViewTest {
  @Test fun theEngineQueueWinsOverAStaleCopyThePagePushed() {
    val pushed = listOf("old-1", "old-2")
    val engine = listOf("old-1", "new-1", "new-2")
    assertEquals("the car lists what the app plays", engine, CarQueueView.shown(engine, pushed))
  }

  @Test fun aClearedQueueDoesNotResurrectTheOldList() {
    assertTrue("an empty queue is a queue, not a reason to show something else",
      CarQueueView.shown(emptyList<String>(), listOf("old-1", "old-2")).isEmpty())
  }

  @Test fun aCarColdStartFallsBackToTheCopyUntilTheProviderIsUp() {
    val pushed = listOf("a", "b")
    assertEquals(pushed, CarQueueView.shown<String>(null, pushed))
  }

  @Test fun theCopyIsOnlyASeedWhenThereIsNothingElse() {
    assertEquals(emptyList<String>(), CarQueueView.shown<String>(null, emptyList()))
  }
}
