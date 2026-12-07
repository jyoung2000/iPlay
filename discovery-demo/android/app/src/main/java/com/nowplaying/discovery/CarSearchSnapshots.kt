package com.nowplaying.discovery

/** Bounded, immutable announced search results per car browser and query. */
internal class CarSearchSnapshots<T> {
  private val latest = HashMap<String, String>()
  private val byClient = HashMap<String, LinkedHashMap<String, List<T>?>>()
  private var generation = 0L
  private val currentGeneration = HashMap<String, Long>()

  @Synchronized fun start(client: String, query: String): Long {
    latest[client] = query
    val run = ++generation
    currentGeneration[client] = run
    val snapshots = byClient.getOrPut(client) { LinkedHashMap() }
    snapshots.remove(query)
    snapshots[query] = null
    if (snapshots.size > 4) snapshots.remove(snapshots.keys.first())
    return run
  }

  /** Returns the count to announce, or null if a newer search superseded this callback. */
  @Synchronized fun complete(client: String, query: String, items: List<T>, run: Long): Int? {
    if (latest[client] != query || currentGeneration[client] != run) return null
    val copy = items.toList()
    byClient[client]?.set(query, copy)
    return copy.size
  }

  @Synchronized fun result(client: String, query: String): List<T>? = byClient[client]?.get(query)
}
