package com.nowplaying.discovery

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PlaylistSnapshotTest {
  private fun list(id: String, vararg songs: String, append: Boolean = false) = JSONObject().put("id", id).put("title", id)
    .put("songs", JSONArray().apply { songs.forEach { put(JSONObject().put("id", it).put("title", it)) } }).put("append", append)
  private fun part(rev: Long, index: Int, count: Int, vararg lists: JSONObject) = JSONObject().put("revision", rev).put("index", index).put("count", count).put("playlists", JSONArray(lists.toList()))
  @Test fun commitsOnlyCompleteSnapshotsAndKeepsSongAndPlaylistOrder() {
    val receiver = PlaylistSnapshot()
    assertNull(receiver.accept(part(1, 0, 2, list("road", "b", "a"))))
    val result = receiver.accept(part(1, 1, 2, list("road", "c", append = true), list("empty")))!!
    assertEquals(listOf("road", "empty"), (0 until result.length()).map { result.getJSONObject(it).getString("id") })
    val songs = result.getJSONObject(0).getJSONArray("songs")
    assertEquals(listOf("b", "a", "c"), (0 until songs.length()).map { songs.getJSONObject(it).getString("id") })
    assertEquals(0, result.getJSONObject(1).getJSONArray("songs").length())
  }
  @Test fun staleAndOutOfOrderPartsCannotReplaceTheCommittedLibrary() {
    val receiver = PlaylistSnapshot()
    assertNotNull(receiver.accept(part(4, 0, 1, list("new", "a"))))
    assertNull(receiver.accept(part(3, 0, 1, list("stale", "b"))))
    assertNull(receiver.accept(part(5, 1, 2, list("late", "c"))))
    assertNull(receiver.accept(part(5, 0, 2, list("first", "a"))))
    assertNull(receiver.accept(part(5, 1, 3, list("bad", "b"))))
    assertNotNull(receiver.accept(part(6, 0, 1, list("recovered", "c"))))
  }
  @Test fun aKnownEmptySnapshotClearsAllLists() {
    val receiver = PlaylistSnapshot()
    assertNotNull(receiver.accept(part(1, 0, 1, list("old", "a"))))
    assertEquals(0, receiver.accept(part(2, 0, 1))!!.length())
  }
  @Test fun anAppendNeedsAnExistingMatchingListAndCannotExceedThePhoneLimit() {
    val receiver = PlaylistSnapshot()
    assertNull(receiver.accept(part(1, 0, 1, list("missing", "a", append = true))))
    val tooMany = list("large", *(0..500).map { "s$it" }.toTypedArray())
    assertNull(receiver.accept(part(2, 0, 1, tooMany)))
    assertNotNull(receiver.accept(part(3, 0, 1, list("good", "a"))))
  }
}
