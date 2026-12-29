package com.nowplaying.discovery

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * NATIVE-COLD-STATE-001: the library, native queue and audio settings, kept in the app's own private
 * preferences so a car can cold-start the service (no Activity, no page) with the saved playlists,
 * queue and exactly the sound the listener chose. Restoring never plays: see EnginePlayer.restoreNativeState.
 * The rules (versions, bounds, corruption) live in [NativeStateCodec]. Call [init] before reading;
 * until then reads are null and records are dropped. Synchronized: the engine page's bridge reads
 * the library off the main thread.
 */
// ANDROID-MAIN-001: start disk reads before either the activity or media service asks for state.
class JPlayApplication : android.app.Application() {
  override fun onCreate() {
    super.onCreate()
    NativeLibraryState.writer.execute { NativeLibraryState.init(this); NativeLibraryState.settings() }
  }
}

/** A per-key migration. A tombstone must not resurrect a deleted value from the old file. */
internal class SplitStateIo(
  private val legacy: (String) -> String?,
  private val migrated: (String) -> Boolean,
  private val current: NativeStateCodec.Io,
) : NativeStateCodec.Io {
  override fun get(key: String): String? {
    if (migrated(key)) return current.get(key)
    return legacy(key).also { current.put(key, it) }
  }
  override fun put(key: String, value: String?) = current.put(key, value)
}

object NativeLibraryState {
  internal val writer = java.util.concurrent.Executors.newSingleThreadExecutor()
  private var positionPrefs: android.content.SharedPreferences? = null
  private const val PREFS = "airwave_native_state"
  @Volatile private var store: NativeStateCodec.Store? = null

  @Synchronized fun init(context: Context) {
    if (store != null) return
    val app = context.applicationContext
    fun prefs(key: String) = app.getSharedPreferences(PREFS + "_" + key, Context.MODE_PRIVATE)
    positionPrefs = prefs("position")
    store = NativeStateCodec.Store(SplitStateIo(
      { key -> app.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(key, null) },
      { key -> prefs(key).getBoolean("migrated", false) },
      object : NativeStateCodec.Io {
        override fun get(key: String): String? = prefs(key).getString(key, null)
        override fun put(key: String, value: String?) {
          prefs(key).edit().putBoolean("migrated", true).putString(key, value).apply()
        }
      }
    ))
  }

  @Volatile private var queueGeneration=0L
  fun saveQueue(snapshot: NativeStateCodec.NativeQueue) {
    val generation=queueGeneration
    writer.execute {
      val state=NativeStateCodec.nativeJson(snapshot)
      synchronized(this) { if (generation==queueGeneration) recordNativeState(state) }
    }
  }

  /** Invalidate queued writes before a cold Media3 restore can see a cleared queue. */
  @Synchronized internal fun clearPlayback() {
    queueGeneration++
    positionPrefs?.edit()?.remove("last")?.apply()
    recordNativeState(JSONObject().put("queue",JSONArray()).put("index",-1).put("positionMs",0))
  }

  fun savePosition(id: String, ms: Long, at: Long) {
    val generation=queueGeneration
    writer.execute {
      val json = JSONObject().put("id", id).put("positionMs", ms).put("savedAt", at)
      synchronized(this) {
        if (generation==queueGeneration) positionPrefs?.edit()?.putString("last", json.toString())?.apply()
      }
    }
  }

  /** For JVM tests: the same store over injected key/value IO. */
  @Synchronized internal fun initForTest(io: NativeStateCodec.Io?) { positionPrefs = null; store = io?.let { NativeStateCodec.Store(it) } }

  // INPUT-FIRST-001: the live library has already been published. Only its
  // cold-start mirror is replaceable. At most one pending write can wait
  // behind the current one; enqueue never waits on JSON or SharedPreferences.
  private val pendingSongs = java.util.concurrent.atomic.AtomicReference<JSONObject?>()
  internal fun saveLibrarySongs(snapshot: JSONObject) {
    require(snapshot.has("songs") && !snapshot.has("playlists"))
    if (pendingSongs.getAndSet(snapshot) != null) return
    writer.execute {
      synchronized(this) {
        pendingSongs.getAndSet(null)?.let { newest ->
          runCatching { store?.recordLibrary(newest) }
        }
      }
    }
  }
  @Synchronized fun library(): JSONObject? = store?.library()
  @Synchronized fun recordLibrary(snapshot: JSONObject): Boolean {
    // A synchronous clear/replacement supersedes an older pending song list.
    if (snapshot.has("songs")) pendingSongs.set(null)
    return store?.recordLibrary(snapshot) == true
  }
  @Synchronized fun addToPlaylist(listId: String, song: JSONObject, startAs: String?): Boolean = store?.addToPlaylist(listId, song, startAs) == true
  @Synchronized fun nativeState(): JSONObject? = store?.nativeState()?.let { saved ->
    val position = runCatching { positionPrefs?.getString("last", null)?.let { JSONObject(it) } }.getOrNull()
    mergePosition(saved, saved.optString("id"), position)
  }
  @Synchronized fun recordNativeState(state: JSONObject) { store?.recordNativeState(state) }
  @Synchronized fun settings(): JSONObject? = store?.settings()
  @Synchronized fun recordSettings(settings: JSONObject) { store?.recordSettings(settings) }
  @Synchronized fun rememberTrack(track: JSONObject): Boolean = store?.rememberTrack(track) == true
  @Synchronized fun rememberTracks(list: JSONArray): Int = store?.rememberTracks(list) ?: 0
  @Synchronized fun rawTrack(key: String): JSONObject? = store?.rawTrack(key)
  @Synchronized fun tracks(): JSONArray? = store?.tracks()
}
