package com.nowplaying.discovery

import org.json.JSONObject
import java.util.UUID

/** Android Auto renders browse rows, so each slider has a list of absolute levels. */
internal class CarPanel {
  data class Row(val id: String, val title: String, val subtitle: String = "")
  private val actions = linkedMapOf<String, String>()
  private val refreshes = linkedMapOf<String, String>()
  fun refreshRow(grid: String): Row {
    val id = "$grid/refresh/${UUID.randomUUID()}"
    refreshes[id] = grid
    while (refreshes.size > 48) refreshes.remove(refreshes.keys.first())
    return Row(id, "Refresh " + grids.getValue(grid))
  }
  fun consumeRefresh(id: String) = refreshes.remove(id) != null
  private val dials = linkedMapOf(
    "adventurous" to ("Familiar" to "Adventurous"),
    "popularity" to ("Underground" to "Mainstream"),
    "newness" to ("Older" to "Newer"),
  )

  // Hosts can reload an opened folder on reconnect. Never perform a mutation twice.
  private fun choice(action: String, title: String, subtitle: String = ""): Row {
    val id = "$ROOT/apply/${UUID.randomUUID()}"
    actions[id] = action
    while (actions.size > 128) actions.remove(actions.keys.first())
    return Row(id, title, subtitle)
  }

  fun action(id: String) = if (id == HISTORY) "history" else actions.remove(id) ?: "read"

  fun rows(id: String, state: JSONObject): List<Row> {
    val algorithms = state.optJSONArray("algorithms")
    val options = (0 until (algorithms?.length() ?: 0)).mapNotNull { i ->
      algorithms?.optJSONObject(i)?.takeIf { it.optString("id").isNotBlank() && it.optString("name").isNotBlank() }
    }
    val currentAlgorithm = options.firstOrNull { it.optBoolean("active") }
    if (id == ALGORITHMS) return options.map { option ->
      val name = option.getString("name")
      if (option === currentAlgorithm) Row(ROOT, name, "Current algorithm")
      else choice("algorithm/" + option.getString("id"), name, "Switch algorithm")
    }
    val dial = id.removePrefix("$ROOT/")
    dials[dial]?.let { (low, high) ->
      val current = percent(state, dial)
      return (0..100 step 10).map { n ->
        val label = when (n) { 0 -> low; 100 -> high; 50 -> "Balanced"; else -> if (n < 50) low else high }
        choice("$dial/$n", "$n% · $label", if (current == n) "Current level" else "Set to $n%")
      }
    }
    if (id == CONFIRM) return listOf(Row(ROOT, "Cancel"), choice("clear-queue", "Clear queue and find new songs", "Keeps your history and saved music"))
    val locked = state.optBoolean("locked")
    val leading = state.optJSONArray("leading")
    val mood = (0 until (leading?.length() ?: 0)).map { leading!!.optString(it) }.filter { it.isNotBlank() }.joinToString(" · ")
    val status = when { !state.optBoolean("following", true) -> "Off"; locked -> "Locked"; else -> "Following" }
    return listOf(Row(CarSettings.ROOT, "Listening mood · $status", mood.ifBlank { "No mood yet" })) +
      dials.map { (key, ends) -> Row("$ROOT/$key", "${ends.first} to ${ends.second}", "${percent(state, key)}%") } +
      listOfNotNull(currentAlgorithm?.let { Row(ALGORITHMS, "Current algorithm", it.getString("name")) }) +
      listOf(
        choice("reset", "Reset sliders"),
        if (locked) choice("unlock", "Unlock mood") else choice("lock", "Lock mood"),
        choice("clear-mood", "Clear mood", "Learn from your next plays"),
        Row(CONFIRM, "Clear queue", "Review before clearing"),
      )
  }

  private fun percent(s: JSONObject, key: String) =
    Math.round(s.optDouble(key, 0.5).coerceIn(0.0, 1.0) * 100).toInt()

  companion object {
    const val QUICK = "car/picks/quick"
    const val STARRED = "car/picks/starred"
    val grids = linkedMapOf(QUICK to "Quick Picks", STARRED to "New from favorite artists")
    /** Keep complete grids stable. A cold grid may be short until inventory
     * arrives, so a later browse can backfill without a five-minute wait. */
    fun gridDue(count:Int,loaded:Long?,now:Long) =
      loaded==null || now-loaded >= (if (count<9) 8000L else 300000L)
    fun gridOf(id: String) = grids.keys.firstOrNull { id == it || id.startsWith("$it/refresh/") }
    const val PICK = "jpick/"
    const val HISTORY = "car/history"
    const val LIST = "jplay-history-7d"
    const val ROOT = "car/controls"
    const val ALGORITHMS = "$ROOT/algorithms"
    const val ROOT_COUNT = 9
    const val CONFIRM = "$ROOT/confirm"
    fun handles(id: String) = id == HISTORY || id == ROOT || id.startsWith("$ROOT/")
  }
}
