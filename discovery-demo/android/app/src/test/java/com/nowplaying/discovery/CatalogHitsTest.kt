package com.nowplaying.discovery

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CatalogHitsTest {
  @Test fun keepsOnlyBoundedRecentPublicIds() {
    var time = 12L
    val hits = CatalogHits { time }
    fun add(id: String) = hits.remember(JSONArray().put(JSONObject().put("id", id)))
    add("invalid")
    assertFalse(hits.recent("invalid"))
    for (i in 0..128) add(i.toString().padStart(11, '0'))
    assertFalse(hits.recent("00000000000"))
    assertTrue(hits.recent("00000000128"))
    assertFalse(hits.recent("00000000129"))
    time += 600000
    assertFalse(hits.recent("00000000128"))
  }
}
