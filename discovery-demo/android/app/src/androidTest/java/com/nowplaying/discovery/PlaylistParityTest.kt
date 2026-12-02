package com.nowplaying.discovery

import android.content.ComponentName
import android.content.Context
import android.net.Uri
import androidx.media3.session.legacy.MediaBrowserCompat
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Real shared database -> service bridge -> Android Auto's legacy browse protocol. No fake library push. */
@RunWith(AndroidJUnit4::class)
class PlaylistParityTest {
  private val instr get() = InstrumentationRegistry.getInstrumentation()
  private val ctx: Context get() = ApplicationProvider.getApplicationContext()
  private var requestId = 70_000
  private fun request(method: String, path: String, body: JSONObject? = null): JSONObject {
    val id = ++requestId
    val done = CountDownLatch(1)
    val result = AtomicReference<String>()
    var previous: ((Int, String) -> Unit)? = null
    instr.runOnMainSync {
      previous = ServiceApi.core.toUi
      ServiceApi.core.toUi = { gotId, json -> if (gotId == id) { result.set(json); done.countDown() } else previous?.invoke(gotId, json) }
      ServiceApi.core.fromUi(id, JSONObject().put("method", method).put("path", path).put("body", body ?: JSONObject.NULL).toString())
    }
    try { assertTrue("$method $path answered", done.await(45, TimeUnit.SECONDS)) }
    finally { instr.runOnMainSync { ServiceApi.core.toUi = previous } }
    val reply = JSONObject(result.get())
    assertEquals("$method $path: $reply", 200, reply.getInt("status"))
    return reply.getJSONObject("body")
  }
  private fun track(key: String) = JSONObject().put("key", key).put("title", "Parity $key").put("provider", "deezer")
    .put("platform_id", key).put("artists", JSONArray().put("Parity Artist")).put("duration", 180)
  private fun keys(list: JSONObject) = list.getJSONArray("items").let { a -> (0 until a.length()).map { a.getJSONObject(it).getString("key") } }
  private fun list(id: String) = request("GET", "/api/playlists").getJSONArray("lists").let { a -> (0 until a.length()).map { a.getJSONObject(it) }.first { it.getString("id") == id } }
  private fun await(label: String, check: () -> Boolean) {
    val until = System.currentTimeMillis() + 20_000
    do { if (check()) return; Thread.sleep(100) } while (System.currentTimeMillis() < until)
    assertTrue(label, check())
  }

  @Test fun phoneAndCarShareExactListsAndEditsWithoutOpeningAnActivity() {
    assertFalse("no phone Activity is answering", MediaHub.hasPage())
    val connected = CountDownLatch(1)
    var browser: MediaBrowserCompat? = null
    val created = ArrayList<String>()
    try {
      instr.runOnMainSync {
        browser = MediaBrowserCompat(ctx, ComponentName(ctx, PlaybackService::class.java), object : MediaBrowserCompat.ConnectionCallback() {
          override fun onConnected() { connected.countDown() }
        }, null).also { it.connect() }
      }
      assertTrue("Android Auto browse protocol connected", connected.await(20, TimeUnit.SECONDS))
      // The database owner, not a phone component, creates the playlist.
      val name = "Parity / café ${System.currentTimeMillis()}"
      val made = request("POST", "/api/playlists", JSONObject().put("action", "create").put("name", name)
        .put("tracks", JSONArray().put(track("parity-b")).put(track("parity-a"))))
      val rows = made.getJSONArray("lists")
      val id = (0 until rows.length()).map { rows.getJSONObject(it) }.first { it.getString("name") == name }.getString("id")
      created += id
      val seenFolders = AtomicReference<List<MediaBrowserCompat.MediaItem>>(emptyList())
      val seenSongs = AtomicReference<List<MediaBrowserCompat.MediaItem>>(emptyList())
      fun subscribe(parent: String, target: AtomicReference<List<MediaBrowserCompat.MediaItem>>) {
        instr.runOnMainSync { browser!!.subscribe(parent, android.os.Bundle(), object : MediaBrowserCompat.SubscriptionCallback() {
          override fun onChildrenLoaded(parentId: String?, children: MutableList<MediaBrowserCompat.MediaItem>?) { target.set(children.orEmpty().toList()) }
          override fun onChildrenLoaded(parentId: String?, children: MutableList<MediaBrowserCompat.MediaItem>?, options: android.os.Bundle?) { target.set(children.orEmpty().toList()) }
        }) }
      }
      subscribe("playlists", seenFolders)
      val parent = "playlist/${Uri.encode(id)}"
      subscribe(parent, seenSongs)
      fun folderName() = seenFolders.get().firstOrNull { it.mediaId == parent }?.description?.title?.toString()
      fun carKeys() = seenSongs.get().map { Uri.decode(it.mediaId!!.substringAfter("/track/")) }
      await("same playlist name and order on Android Auto") { folderName() == name && carKeys() == listOf("parity-b", "parity-a") }
      assertEquals(keys(list(id)), carKeys())
      request("POST", "/api/playlists", JSONObject().put("action", "rename").put("id", id).put("name", "Parity renamed"))
      await("an already-open car list gets the phone rename") { folderName() == "Parity renamed" }
      request("POST", "/api/playlists", JSONObject().put("action", "remove").put("ids", JSONArray().put(id)).put("key", "parity-b"))
      await("an already-open car playlist gets the removal") { carKeys() == listOf("parity-a") }
      request("POST", "/api/playlists", JSONObject().put("action", "add").put("ids", JSONArray().put(id)).put("key", "parity-c").put("tracks", JSONArray().put(track("parity-c"))))
      await("an already-open car playlist gets the addition in order") { carKeys() == listOf("parity-a", "parity-c") }
      // Cold-start playback context must be refreshed too, not just the browse labels.
      val context = request("POST", "/_native/context", JSONObject().put("id", "$parent/track/parity-c"))
      assertEquals(1, context.getInt("index"))
      assertEquals(listOf("parity-a", "parity-c"), context.getJSONArray("tracks").let { a -> (0 until a.length()).map { a.getJSONObject(it).getString("key") } })
      // Car picker uses the very same database; it must not resurrect the removed song or duplicate this add.
      val other = request("POST", "/api/playlists", JSONObject().put("action", "create").put("name", "Parity empty ${System.currentTimeMillis()}"))
      val empty = other.getJSONArray("lists").let { a -> (0 until a.length()).map { a.getJSONObject(it) }.first { it.getString("name").startsWith("Parity empty ") }.getString("id") }
      created += empty
      await("empty phone playlist appears in car") { MediaHub.savedLists().any { it.id == empty && it.songs.isEmpty() } }
      instr.runOnMainSync { CarFeedback.addToPlaylist("parity-c", empty) }
      await("car addition persists to the phone's same playlist") { keys(list(empty)) == listOf("parity-c") }
      assertFalse("service library updates must not claim a phone Activity exists", MediaHub.hasPage())
      request("POST", "/api/playlists", JSONObject().put("action", "delete").put("id", id))
      created.remove(id)
      await("phone deletion removes the playlist from already-open car browse") { seenFolders.get().none { it.mediaId == parent } && seenSongs.get().isEmpty() }
    } finally {
      for (id in created) request("POST", "/api/playlists", JSONObject().put("action", "delete").put("id", id))
      instr.runOnMainSync { browser?.disconnect() }
    }
  }
}
