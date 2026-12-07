package com.nowplaying.discovery

/**
 * CAR-PAGE-001 (audit item 9): the queue, playlist and album branches of the car's browse tree name the
 * whole collection, so building a row for every entry only to hand the car one screen wastes the work —
 * 20 of a 5,000-song playlist built 5,000 rows. The page is chosen against the logical list first, with
 * the star picker's prepended row counted as its first entry, and only the returned slice is built.
 */
object CarBrowsePage {
  /**
   * The rows the requested page covers. The logical list is the [count] source entries, preceded by
   * [pickerRow] when it is non-null; [build] is called once per source entry the page holds, with that
   * entry's source index, and never for an entry outside the page. [pickerRow] itself is only invoked when
   * the page actually holds it (index 0), so a middle or last page never pays for the picker. An
   * out-of-range page, a negative page or a non-positive [pageSize] is empty, matching the service's own
   * `page`.
   */
  fun <T> slice(count: Int, page: Int, pageSize: Int, pickerRow: (() -> T)?, build: (Int) -> T): List<T> {
    if (page < 0 || pageSize <= 0) return emptyList()
    val logical = count.toLong() + if (pickerRow != null) 1 else 0
    val from = page.toLong() * pageSize
    if (from >= logical) return emptyList()
    val to = (from + pageSize).coerceAtMost(logical).toInt()
    val offset = if (pickerRow != null) 1 else 0
    return (from.toInt() until to).map { i ->
      if (i == 0 && pickerRow != null) pickerRow.invoke() else build(i - offset)
    }
  }
}
