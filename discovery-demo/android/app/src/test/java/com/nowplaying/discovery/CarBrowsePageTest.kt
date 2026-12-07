package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * CAR-PAGE-001 (audit item 9): the queue, playlist and album branches name the whole collection, so the
 * car's page is chosen against the logical list — the star picker's prepended row counted as its first
 * entry — and only the rows the page returns are built. First, middle and last pages are checked with the
 * picker open and closed, and the builder is watched to prove the rest of the collection is never touched.
 */
class CarBrowsePageTest {
  private val built = ArrayList<Int>()
  private fun source(i: Int): String { built.add(i); return "s$i" }

  @Test fun firstMiddleAndLastPagesOfAClosedPickerBuildOnlyTheirSlice() {
    built.clear()
    assertEquals((0 until 20).map { "s$it" }, CarBrowsePage.slice(5000, 0, 20, null) { source(it) })
    assertEquals("the first page of 5,000 builds only its 20 rows", 20, built.size)

    built.clear()
    assertEquals((4980 until 5000).map { "s$it" }, CarBrowsePage.slice(5000, 249, 20, null) { source(it) })
    assertEquals((4980 until 5000).toList(), built)

    built.clear()
    assertTrue("the page after the last is empty", CarBrowsePage.slice(5000, 250, 20, null) { source(it) }.isEmpty())
    assertEquals("and builds nothing", 0, built.size)
  }

  @Test fun apartialLastPageHoldsOnlyTheRemainingRows() {
    built.clear()
    assertEquals((4940 until 4953).map { "s$it" }, CarBrowsePage.slice(4953, 247, 20, null) { source(it) })
    assertEquals(13, built.size)
    assertTrue(CarBrowsePage.slice(4953, 248, 20, null) { source(it) }.isEmpty())
  }

  @Test fun withThePickerOpenItsRowIsTheFirstEntryAndThePageShiftsByOne() {
    var picker = 0
    val pickerRow: () -> String = { picker++; "picker" }

    built.clear(); picker = 0
    val first = CarBrowsePage.slice(5000, 0, 20, pickerRow) { source(it) }
    assertEquals("picker", first.first())
    assertEquals((0 until 19).map { "s$it" }, first.drop(1))
    assertEquals("the first page builds 19 songs and one picker row", 19, built.size)
    assertEquals(1, picker)

    built.clear(); picker = 0
    assertEquals((4979 until 4999).map { "s$it" }, CarBrowsePage.slice(5000, 249, 20, pickerRow) { source(it) })
    assertEquals("a middle page never builds the picker row", 0, picker)

    built.clear(); picker = 0
    assertEquals(listOf("s4999"), CarBrowsePage.slice(5000, 250, 20, pickerRow) { source(it) })
    assertEquals("nor does the last page", 0, picker)
  }

  @Test fun anEmptyListStillShowsThePickerRowAndAnOutOfRangePageIsEmpty() {
    assertEquals(listOf("picker"), CarBrowsePage.slice(0, 0, 20, { "picker" }) { source(it) })
    assertTrue(CarBrowsePage.slice(0, 1, 20, { "picker" }) { source(it) }.isEmpty())
    assertTrue(CarBrowsePage.slice(0, 0, 20, null) { source(it) }.isEmpty())
    assertTrue("a negative page is empty", CarBrowsePage.slice(10, -1, 20, null) { source(it) }.isEmpty())
    assertTrue("a non-positive page size is empty", CarBrowsePage.slice(10, 0, 0, null) { source(it) }.isEmpty())
  }
}
