package com.nowplaying.discovery.engine

/** One slot per current queue position, never an unbounded metadata map.
 * The UID depends on position. A new source, metadata, scoped ID or real
 * decoder duration replaces only that row. The current order is never cached. */
internal class TimelineRows<T : Any, V : Any> {
  private class Slot<T,V>(val entry: T, val duration: Long, val value: V)
  private val slots = ArrayList<Slot<T,V>?>()

  fun size(count: Int) {
    if (count < slots.size) slots.subList(count, slots.size).clear()
    while (slots.size < count) slots.add(null)
  }

  fun get(index: Int, entry: T, durationUs: Long, build: () -> V): V {
    val old = slots[index]
    if (old != null && old.duration == durationUs && old.entry == entry) return old.value
    return build().also { slots[index] = Slot(entry, durationUs, it) }
  }
}
