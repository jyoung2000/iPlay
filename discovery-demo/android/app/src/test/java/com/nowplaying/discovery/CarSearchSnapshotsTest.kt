package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CarSearchSnapshotsTest {
  @Test fun announcedResultsStayIdenticalAcrossPagesEvenWhenSourceChanges() {
    val snapshots = CarSearchSnapshots<String>()
    val run = snapshots.start("driver", "summer")
    val sourceNow = mutableListOf("one", "two", "three")
    assertEquals(3, snapshots.complete("driver", "summer", sourceNow, run))
    sourceNow.clear()
    sourceNow.add("different")
    assertEquals(listOf("one", "two"), snapshots.result("driver", "summer")!!.drop(0).take(2))
    assertEquals(listOf("three"), snapshots.result("driver", "summer")!!.drop(2).take(2))
  }

  @Test fun repeatingTheSameQueryDoesNotAllowAnOldRunToReplaceANewSnapshot() {
    val snapshots = CarSearchSnapshots<String>()
    val old = snapshots.start("driver", "cafe")
    val newer = snapshots.start("driver", "cafe")
    assertNull(snapshots.complete("driver", "cafe", listOf("old"), old))
    assertEquals(1, snapshots.complete("driver", "cafe", listOf("new"), newer))
    assertEquals(listOf("new"), snapshots.result("driver", "cafe"))
  }

  @Test fun newerSearchAndOtherClientsCannotReceiveStaleResults() {
    val snapshots = CarSearchSnapshots<String>()
    val old = snapshots.start("driver", "ca")
    val other = snapshots.start("other", "ca")
    val newer = snapshots.start("driver", "cafe")
    assertNull(snapshots.complete("driver", "ca", listOf("old"), old))
    assertNull(snapshots.result("driver", "ca"))
    assertEquals(1, snapshots.complete("other", "ca", listOf("theirs"), other))
    assertEquals(2, snapshots.complete("driver", "cafe", listOf("new", "fresh"), newer))
    assertEquals(listOf("theirs"), snapshots.result("other", "ca"))
    assertEquals(listOf("new", "fresh"), snapshots.result("driver", "cafe"))
    snapshots.start("driver", "next")
    assertEquals("already announced pages remain stable after a new search", listOf("new", "fresh"), snapshots.result("driver", "cafe"))
    assertNull(snapshots.result("driver", "next"))
  }
}
