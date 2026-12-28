package com.nowplaying.discovery

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MediaFramesTest {
  @Test fun repeatTicksAndRotatedLibraryReuseValidatedSongsUntilAReplacement() {
    var parses = 0
    val cache = FrameRows { song -> parses++; song.getString("id") }
    val base = org.json.JSONArray()
    repeat(1020) { base.put(JSONObject().put("id", "s$it")) }
    assertEquals(1020, cache.queue(base).size)
    val tick = cache.queue(base)
    assertEquals("s0", tick.first())
    val moved = org.json.JSONArray().put(base[1]).put(base[0])
    assertEquals(listOf("s1", "s0"), cache.library(moved))
    val patched = org.json.JSONArray().put(base[0]).put(JSONObject().put("id", "new"))
    assertEquals(listOf("s0", "new"), cache.queue(patched))
    assertEquals(1021, parses)
    assertEquals("s1", tick[1])
  }

  @Test fun deltaIsAtomicAndNewPagesNeedAFullQueue() {
    val f = MediaFrames()
    fun read(json: String) = f.expand(JSONObject(json))
    val first = read("""{"state":{"queue":[{"id":"a"},{"id":"b"}]},"rev":1}""")!!
    val next = read("""{"state":{"queueIndex":1},"base":1,"rev":2,"patch":[[0,{"id":"a","heard":true}]],"order":[1,0]}""")!!
    assertFalse(first.getJSONObject("state").getJSONArray("queue").getJSONObject(0).has("heard"))
    assertTrue(next.getJSONObject("state").getJSONArray("queue").getJSONObject(0).getBoolean("heard"))
    assertEquals("b", next.getJSONObject("library").getJSONArray("songs").getJSONObject(0).getString("id"))
    assertNull(read("""{"state":{},"rev":3,"base":1}"""))
    assertNull(read("""{"state":{},"rev":3,"base":2,"patch":[[999,{}]]}"""))
    assertNull(read("""{"state":{},"rev":3,"base":2,"order":[-1]}"""))
    val tick = """{"state":{"positionMs":100},"rev":3,"base":2}"""
    assertNull(MediaFrames().expand(JSONObject(tick)))
    assertEquals(2, read(tick)!!.getJSONObject("state").getJSONArray("queue").length())
    val empty=read("""{"state":{"queue":[]},"rev":4,"order":[]}""")!!
    assertEquals(0,empty.getJSONObject("library").getJSONArray("songs").length())
  }
}
