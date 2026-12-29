package com.nowplaying.discovery.engine

import org.junit.Assert.*
import org.junit.Test

class TimelineRowsTest {
  @Test fun metadataBuildsFollowChangedRowsNotClockTicks() {
    val rows = TimelineRows<String,Any>()
    var builds = 0
    fun at(i: Int, entry: String = "track$i", duration: Long = 100L) = rows.get(i,entry,duration) { builds++; Any() }
    rows.size(1020)
    val published = List(1020) { at(it) }
    repeat(5) { for (i in 1019 downTo 0) at(i) }
    assertEquals(1020, builds)
    assertNotSame(published[0], at(0, duration = 103L))
    assertNotSame(published[1], at(1, "newTitle"))
    assertNotSame(published[2], at(3, "track2"))
    assertSame(published[4], at(4))
    rows.size(0); rows.size(1020)
    assertNotSame(published[4], at(4))
  }
}
