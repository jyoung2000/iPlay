package com.nowplaying.discovery.engine

import android.os.Handler
import android.content.Context
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.util.UnstableApi
import com.nowplaying.discovery.Downloads
import com.nowplaying.discovery.HubLink
import com.nowplaying.discovery.CarQueueView
import com.nowplaying.discovery.MediaHub
import com.nowplaying.discovery.NativeLibraryState
import com.nowplaying.discovery.NativeStateCodec
import com.nowplaying.discovery.Streams
import com.nowplaying.discovery.CarVolume
import com.nowplaying.discovery.CarSettings
import com.nowplaying.discovery.SpeakerQuiet
import org.json.JSONObject

/**
 * Where the page (through the Activity's JavaScript bridge) meets the service's [EnginePlayer].
 * The service registers its player; the Activity registers the page. Commands from the page may
 * arrive before the service exists (the Activity starts it), so they wait, in order, until it does.
 * Everything runs on the main thread.
 *
 * Page -> engine, one JSON object per call (`AirwaveNative.engine(json)`):
 *   {op:"load", song, mediaId?, positionMs?, play, rev} the page chose this song
 *   {op:"cue", song|null}                               what the page will play after it
 *   (a song is {id, title, artist, album?, artwork?, durationMs, ready, source}; source is the
 *   download link Downloads.localFile resolves to the complete local file, sent even before the
 *   file is here so the engine can start the song when it lands)
 *   {op:"play"} {op:"pause"} {op:"seek", positionMs}
 *   {op:"settings", eq?, mix?, playThrough?, volume?}  the sound, as the page's controls set it
 *   {op:"ack", seq}                                     service-made changes the page has handled
 *   {op:"hello"}                                        the page (re)started: send everything
 * Engine -> page: `window.__awEngine(json)`, the state (see EnginePlayer.stateJson), with "event"
 * for a change the service made, and "pending" after hello.
 */
@UnstableApi
object EngineHub {
  private val main = Handler(Looper.getMainLooper())
  private var player: EnginePlayer? = null
  private val waiting = ArrayDeque<JSONObject>()
  private var page: EnginePlayer.Page? = null

  /** The last settings the page sent, re-applied to a new player (the service can be recreated). */
  private var settings = JSONObject()

  /** NATIVE-STATE-OBSERVER-001: service-side watchers of the native player's state (JSON strings). */
  private val observers = java.util.concurrent.CopyOnWriteArrayList<(String) -> Unit>()
  private var delivering = false
  private var lastSaved: Long? = null
  private val throttle = NativeStateCodec.PositionThrottle(POSITION_SAVE_MS)

  /**
   * NATIVE-COLD-STATE-001: open the saved state and take the saved sound as the settings a new player
   * starts with. Call on the main thread before the player is created; settings the page already
   * sent in this process win over saved ones.
   */
  fun init(context: Context) {
    NativeLibraryState.init(context)
    NativeLibraryState.settings()?.let { saved -> for (k in saved.keys()) if (!settings.has(k)) settings.put(k, saved.get(k)) }
  }

  /** A copy of the settings a new player starts with (the page's, else the saved ones); main thread. */
  internal fun settingsSnapshot(): JSONObject = JSONObject(settings.toString())

  /* ---------------------------------------------------------------- VOLUME-BOOST-001 */
  private val carVolume = CarVolume.Owed()

  /** Told whenever the volume changes, from the page's slider or the car's button, so the car's Volume button reads
   *  the level actually playing (seen on the emulator: the slider set 200% and the car still said 80%). Main thread. */
  @Volatile var onCarLabels: (() -> Unit)? = null

  /** The volume the engine plays at, 0..2 (past 1 is the boost). Main thread. */
  fun volume(): Double = settings.optDouble("volume", 1.0).let { if (it.isFinite()) it.coerceIn(0.0, 2.0) else 1.0 }

  /** The car's Volume button: the next level, applied now and told to the page's slider. Main thread. */
  fun carVolumeStep(): Double {
    val next = CarVolume.next(volume())
    carVolume.carSet(next)
    mergeSettings(JSONObject().put("volume", next))
    applyVolume()
    Log.i(TAG, "car volume ${CarVolume.percent(next)}%")
    resendCarVolume()
    return next
  }

  /* ---------------------------------------------------------------- SPEAKER-QUIET-001
   * The owner (2026-12-08): "the app on Android plays volume at 95% less volume when no Bluetooth or headphones are
   * plugged in and not on android auto". The level the listener chose is kept — the car's button and the page's slider
   * still read it — and only what reaches the mixer is reduced while the phone's own speaker is the way out. */
  /* "Reduced until told otherwise": the service reports the way out on start and on every device change, but a car
   * can start playback in the same breath as the service (autoplay) — a first moment at full volume on a phone
   * sitting on a desk is exactly what the owner asked to avoid. So a cold start reduces, and the first report
   * raises it again if a headset or Bluetooth is really attached. The same default covers a device whose audio
   * service never answers, which is the answer [AudioRoute] gives in that case too. */
  private var speakerOnly = true
  private var carListening = false

  /** Told by the service when the way out changes: a headset plugged in, a Bluetooth speaker joining, the car arriving. */
  fun routeChanged(speakerOnly: Boolean) = main.post {
    if (this.speakerOnly == speakerOnly) return@post
    this.speakerOnly = speakerOnly
    Log.i(TAG, if (speakerOnly) "the phone's own speaker is the way out" else "a headset or Bluetooth is the way out")
    applyVolume()
  }

  /** Told by the service when Android Auto's own controller connects or goes, so the car never inherits the reduction. */
  fun carAttached(on: Boolean) = main.post {
    if (carListening == on) return@post
    carListening = on
    Log.i(TAG, if (on) "Android Auto is listening" else "Android Auto has gone")
    applyVolume()
  }

  /** SPEAKER-QUIET-002: the Settings switch for the reduction, saved with the engine's settings so a car start with no
   *  phone page open obeys it too. On unless the page said a real `false`. Main thread. */
  fun speakerQuietOn(): Boolean = SpeakerQuiet.enabled(settings.opt("speakerQuiet"))

  /** SPEAKER-SILENT-001: the phone's own speaker plays nothing at all. Off unless the page saved a real `true`. */
  fun speakerSilentOn(): Boolean = SpeakerQuiet.silent(settings.opt("speakerSilent"))

  /** What the engine is playing at, against the level the listener asked for. Main thread. */
  fun effectiveVolume(): Double = SpeakerQuiet.effective(volume(), speakerOnly, carListening, speakerQuietOn(), speakerSilentOn())

  private fun applyVolume() {
    val v = effectiveVolume()
    player?.setVolume(v)
    if (v != volume()) Log.i(TAG, "playing at ${CarVolume.percent(v)}% of the ${CarVolume.percent(volume())}% asked for")
  }

  private fun resendCarVolume() {
    val v = carVolume.value ?: return
    page?.let { if (it.live) it.command(JSONObject().put("type", "volume").put("value", v)) }
  }

  /* ---------------------------------------------------------------- CAR-SETTINGS-001
   * The car's EQ and discovery choices: applied to the engine at once, saved with the engine's settings, and told to
   * the page (which owns the stored settings). Until the page echoes a choice back, an older value it sends (a page
   * waking with yesterday's settings) is ignored, as for the car's volume. Main thread. */
  private var owedEq: String? = null
  private var owedLevel: Double? = null
  private var owedMood: Boolean? = null

  fun carEq(): String = CarSettings.presetOf(settings.optJSONObject("eq"))
  fun carLevel(): Double = settings.optDouble("adventurous", 0.5).let { if (it.isFinite()) it.coerceIn(0.0, 1.0) else 0.5 }
  fun carMood(): Boolean = settings.optBoolean("mood_queue", true)

  fun carSettings(c: CarSettings.Change) {
    val out = JSONObject()
    c.eq?.let { out.put("eq", CarSettings.eqWith(settings.optJSONObject("eq"), it)); owedEq = it }
    c.adventurous?.let { out.put("adventurous", it); owedLevel = it }
    c.mood?.let { out.put("mood_queue", it); owedMood = it }
    if (out.length() == 0) return
    mergeSettings(out)
    player?.let { applySettings(it, out) }
    Log.i(TAG, "car settings eq=${c.eq} adventurous=${c.adventurous} mood=${c.mood}")
    resendCarSettings()
  }

  private fun resendCarSettings() {
    val cmd = JSONObject().put("type", "carSettings")
    owedEq?.let { cmd.put("eq", settings.optJSONObject("eq")) }
    owedLevel?.let { cmd.put("adventurous", it) }
    owedMood?.let { cmd.put("mood", it) }
    if (cmd.length() > 1) page?.let { if (it.live) it.command(cmd) }
  }

  /** Drop what a page sends that contradicts a car choice it has not applied yet; clear a choice it echoes. */
  private fun withoutStale(cmd: JSONObject) {
    owedEq?.let { want -> if (cmd.has("eq")) { if (CarSettings.presetOf(cmd.optJSONObject("eq")) == want) owedEq = null else cmd.remove("eq") } }
    owedLevel?.let { want -> if (cmd.has("adventurous")) { if (kotlin.math.abs(cmd.optDouble("adventurous", -1.0) - want) < 1e-6) owedLevel = null else cmd.remove("adventurous") } }
    owedMood?.let { want -> if (cmd.has("mood_queue")) { if (cmd.optBoolean("mood_queue") == want) owedMood = null else cmd.remove("mood_queue") } }
  }

  /** A paused player may not emit another event after the phone screen goes dark. */
  fun visibilityChanged() = main.post {
    player?.let { p ->
      val snapshot = p.snapshotForOwner()
      nativeChanged(p, snapshot)
      if (snapshot.has("queueRev")) page?.takeIf { it.live }?.state(snapshot)
    }
  }

  fun addObserver(listener: (String) -> Unit) = main.post {
    if (listener in observers) return@post
    observers += listener
    player?.let { p -> runCatching { listener(p.snapshotForOwner().toString()) } }
  }

  fun removeObserver(listener: (String) -> Unit) = main.post { observers.remove(listener) }

  /** Every native state: saved (position-only changes at most every POSITION_SAVE_MS), then told to observers. */
  private fun nativeChanged(p: EnginePlayer, json: JSONObject) {
    if (player !== p || delivering) return
    delivering = true
    try {
      saveNative(p, json)
      val s = json.toString()
      for (l in observers) runCatching { l(s) }.onFailure { Log.w(TAG, "native observer failed: ${it.javaClass.simpleName}") }
    } finally { delivering = false }
  }

  private fun saveNative(p: EnginePlayer, json: JSONObject?) {
    val v = p.queueVersion * 4 + (if (json?.optBoolean("playWhenReady") == true) 2 else 0) + (if (json?.optBoolean("waiting") == true) 1 else 0)
    if (json != null && !throttle.shouldWrite(v, SystemClock.elapsedRealtime())) return
    if (json == null || v != lastSaved) {
      NativeLibraryState.saveQueue(p.queueSnapshot())
      lastSaved = v
    } else if (!json.isNull("id")) {
      NativeLibraryState.savePosition(json.getString("id"), json.optLong("positionMs"), p.positionTimestamp())
    }
  }

  fun attachPlayer(p: EnginePlayer) = main.post {
    player = p
    lastSaved = null
    p.page = page
    if (settings.length() > 0) applySettings(p, settings)
    // SPEAKER-QUIET-001: even with nothing saved, the way out decides what may reach the mixer.
    applyVolume()
    // NATIVE-COLD-STATE-001: a cold start (no page list yet) carries on the saved queue, paused.
    if (MediaHub.state.queue.isEmpty() || MediaHub.serviceQueueLink != null)
      NativeLibraryState.nativeState()?.let { runCatching { p.restoreNativeState(it) } }
    p.observer = { json -> nativeChanged(p, json) }
    // CAR-QUEUE-HANDOFF-001: the first library push can precede service attachment. Replay it
    // before a pending phone load so the session gets the whole list, not only the tapped song.
    replayLibrary(p)
    while (waiting.isNotEmpty()) dispatch(p, waiting.removeFirst())
  }

  fun detachPlayer(p: EnginePlayer) = main.post {
    if (player === p) { saveNative(p, null); p.observer = null; p.page = null; player = null }
  }

  fun attachPage(pg: EnginePlayer.Page) = main.post {
    page = pg
    player?.let { p ->
      p.page = pg
      // The service can attach before the page too; libraryChanged only adopts the page's order
      // once it is live. Do not require another incidental JS library update to unlock skips.
      replayLibrary(p)
    }
  }

  private fun replayLibrary(p: EnginePlayer) {
    val s = MediaHub.state
    val source = MediaHub.serviceQueueLink
    if (source != null) {
      if (!p.samePairing(source)) return
      if (page?.live != true) { p.linkedQueue(s.queue, shuffle = MediaHub.serviceShuffle, discover = s.once); return }
    }
    p.libraryChanged(s.queue, s.shuffle, s.repeat, s.once)
  }

  /** Tests only: an empty native queue, so a test that took songs out does not shape the next one. */
  internal fun forgetQueueForTests() { player?.forgetQueueForTests() }

  /** Forget [pg] if it is still the page (a newer Activity may already have attached its own). */
  fun detachPage(pg: EnginePlayer.Page) = main.post { if (page === pg) { page = null; player?.page = null } }

  /** True when the native engine is built into this app (it always is from this version). */
  const val AVAILABLE = true

  fun fromPage(json: String) {
    val cmd = runCatching { JSONObject(json) }.getOrNull() ?: return
    // FAST-PLAY-002: name these songs' files before the listener taps one. It needs no player and
    // must not queue behind one: warming a row is useful exactly while nothing is playing yet.
    // Bounded by the page (a few rows at a time) and by Streams.warm (one run, short queue).
    if (cmd.optString("op") == "warm") {
      val list = cmd.optJSONArray("sources")
      for (i in 0 until minOf(list?.length() ?: 0, 4)) {
        val source=list?.optString(i)?.takeIf { it.isNotEmpty() && it.length <= 2048 } ?: continue
        if (!com.nowplaying.discovery.HubLink.held(source)) Streams.warm(source)
      }
      return
    }
    main.post {
      val p = player
      if (cmd.optString("op") == "clear-playback") {
        // A clear can arrive before the player attaches. Never restore the
        // previous song or replay a queued load after the user's clear.
        forgetDiscovery()
        p?.cancelHead()
        p?.clearMediaItems()
        return@post
      }
      if (p == null) {
        if (cmd.optString("op") == "settings") mergeSettings(cmd) else {
          // Only the latest idle head is useful before Media3 connects.
          if (cmd.optString("op") == "warmHead") waiting.removeAll { it.optString("op") == "warmHead" }
          waiting.addLast(cmd)
          while (waiting.size > 32) waiting.removeFirst()
        }
      } else dispatch(p, cmd)
    }
  }

  /** The page pushed its list/library through MediaHub: let the player follow it. */
  fun libraryChanged() = main.post {
    val s = MediaHub.state
    player?.libraryChanged(s.queue, s.shuffle, s.repeat, s.once)
  }

  private fun dispatch(p: EnginePlayer, cmd: JSONObject) {
    when (cmd.optString("op")) {
      "warmHead" -> p.warmHead(cmd.optString("source"))
      "radio-meta" -> p.pageRadioMetadata(
        cmd.optString("id"), cmd.optString("title"), cmd.optString("artist"),
        song = songFrom(cmd.optJSONObject("song")), track = cmd.optJSONObject("track"),
        startMs = cmd.optDouble("start", Double.NaN).takeIf { it.isFinite() && kotlin.math.abs(it) < 1e7 }?.let { (it * 1000).toLong() },
        lengthMs = cmd.optDouble("duration", Double.NaN).takeIf { it.isFinite() && it > 0 && it < 1e6 }?.let { (it * 1000).toLong() },
      )
      "radio" -> p.pageRadio(cmd.optString("id"), cmd.optString("title"), cmd.optString("station"))
      "radio-shuffle" -> p.radioShuffleChanged()
      "radio-live" -> p.radioToLive()
      "load" -> {
        val song = songFrom(cmd.optJSONObject("song")) ?: run { Log.w(TAG, "load without a usable song"); return }
        val mediaId = cmd.optString("mediaId").takeIf { it.isNotEmpty() && it.length <= 1024 && !cmd.isNull("mediaId") }
        val press = if (cmd.has("press") && !cmd.isNull("press")) cmd.optLong("press", -1).takeIf { it >= 0 } else null
        p.pageLoad(song, mediaId, cmd.optLong("positionMs", 0), cmd.optBoolean("play", true), cmd.optInt("rev", Int.MAX_VALUE), press)
      }
      "cue" -> p.pageCue(songFrom(cmd.optJSONObject("song")))
      "reshuffle" -> p.reshuffle(fromCar = false)
      "play" -> p.pagePlay(true)
      "pause" -> p.pagePlay(false)
      "seek" -> p.pageSeek(cmd.optLong("positionMs", 0))
      "settings" -> {
        // VOLUME-BOOST-001: a page that slept through the car's Volume press sends its stale level first.
        if (cmd.has("volume") && !carVolume.pageSent(cmd.optDouble("volume", 1.0))) cmd.remove("volume")
        withoutStale(cmd)
        mergeSettings(cmd); applySettings(p, cmd)
      }
      "ack" -> p.ack(cmd.optInt("seq", 0))
      "hello" -> { page?.state(p.snapshotForOwner()); p.resendRepeatToPage(); resendCarVolume(); resendCarSettings() }
      else -> Log.w(TAG, "unknown op ${cmd.optString("op").take(40)}")
    }
  }

  /**
   * QUEUE-HEARD-001: songs the service page's listening top-up found while no phone page is open, for the end of the
   * queue (EnginePlayer.appendFound ignores this while a page is open and drops songs already queued). Main thread.
   */
  fun appendFound(songs: List<MediaHub.Song>): Int = player?.appendFound(songs) ?: 0
  private fun forgetDiscovery() {
    waiting.removeAll { it.optString("op") in listOf("load","cue","play","seek","reshuffle","warmHead") }
    MediaHub.clearDiscoveryQueue()
    NativeLibraryState.clearPlayback()
  }
  internal fun linkedQueue(link: HubLink.Session, songs: List<MediaHub.Song>, cleared:Boolean=false, shuffle:Boolean?=null, discover:Boolean=true) {
    if (page?.live == true) { player?.let { page?.state(it.snapshotForOwner()) }; return }
    if (cleared && player?.discoverSession() != false) forgetDiscovery()
    MediaHub.applyServiceQueue(link, songs, shuffle, discover)
    player?.linkedQueue(songs,cleared,shuffle,discover)
  }

  /**
   * CAR-QUEUE-SYNC-001: the engine's queue changed (a top-up, a car pick, a mood rearrangement, a Next). The service
   * tells the car to reload the list it calls the queue.
   */
  var onQueueChanged: (() -> Unit)? = null

  /** CAR-QUEUE-SYNC-001: the queue the car lists — the engine's own, and the page's pushed copy only before it exists. */
  fun queueForCar(): List<MediaHub.Song> = CarQueueView.shown(player?.queueSongs(), MediaHub.songs)

  /** CAR-PICK-IN-PLACE-001: the engine's WHOLE queue as (mediaId, song), for a car tap's plan; empty before the player exists. */
  fun queueEntries(): List<Pair<String, MediaHub.Song>> = player?.queueEntries() ?: emptyList()

  /** A song the page sent. Its file is trusted only through an allowed download link, and only when ready. */
  private fun songFrom(o: JSONObject?): MediaHub.Song? {
    if (o == null) return null
    val id = o.optString("id").takeIf { it.isNotEmpty() && it.length <= 512 } ?: return null
    val ready = o.optBoolean("ready", false)
    // The link may come before its file: it is only ever looked up among files the app downloaded
    // (Downloads.localFile), so a chosen song can wait on it and start when the file lands.
    val source = if (o.isNull("source")) null else o.optString("source").takeIf { it.isNotEmpty() && it.length <= 2048 && Downloads.sourceAllowed(it) }
    val known = MediaHub.findSong(id)
    return MediaHub.Song(
      id = id,
      title = o.optString("title", known?.title ?: "Song").take(200),
      artist = o.optString("artist", known?.artist ?: "").take(200),
      album = (if (o.isNull("album")) null else o.optString("album").takeIf { it.isNotEmpty() })?.take(200) ?: known?.album,
      artwork = (if (o.isNull("artwork")) null else o.optString("artwork").takeIf { it.isNotEmpty() }) ?: known?.artwork,
      durationMs = o.optLong("durationMs", -1).let { if (it > 0) it else known?.durationMs ?: MediaHub.C_TIME_UNSET },
      ready = ready,
      source = source,
    )
  }

  private fun mergeSettings(cmd: JSONObject) {
    for (k in listOf("eq", "mix", "playThrough", "volume", "adventurous", "mood_queue")) if (cmd.has(k)) settings.put(k, cmd.get(k))
    // SPEAKER-QUIET-002: only a real boolean is kept, so a broken value can never switch the reduction off.
    if (cmd.has("speakerQuiet")) cmd.opt("speakerQuiet").let { if (it is Boolean) settings.put("speakerQuiet", it) else cmd.remove("speakerQuiet") }
    if (cmd.has("speakerSilent")) cmd.opt("speakerSilent").let { if (it is Boolean) settings.put("speakerSilent", it) else cmd.remove("speakerSilent") }
    NativeLibraryState.recordSettings(settings)
    if (listOf("volume", "eq", "adventurous", "mood_queue").any(cmd::has)) onCarLabels?.let { runCatching { it() } }
  }

  private fun applySettings(p: EnginePlayer, s: JSONObject) {
    Log.i(TAG, describe(s))
    if (s.has("eq")) p.setEq(EqJson.parse(s.optJSONObject("eq")))
    if (s.has("mix")) p.setMix(s.optDouble("mix", 0.0).let { if (it.isFinite()) Math.round(it).toInt() else 0 })
    if (s.has("playThrough")) p.setPlayThrough(s.optDouble("playThrough", 95.0).let { if (it.isFinite()) Math.round(it).toInt() else 95 })
    // SPEAKER-QUIET-001: the volume the page sent is the level asked for; the engine is told what may reach the mixer.
    // SPEAKER-QUIET-002: turning the Settings switch changes what may reach it, so it re-applies the level too.
    if (s.has("volume") || s.has("speakerQuiet") || s.has("speakerSilent")) p.setVolume(effectiveVolume())
  }

  /** One line per settings change, so a device log shows what the engine was told and when. */
  private fun describe(s: JSONObject): String = buildString {
    append("settings")
    s.optJSONObject("eq")?.let { e ->
      append(if (e.opt("on") == true) " eq=on ${e.optString("presetId")} gains=${e.optJSONArray("gains")} tone=${e.opt("toneHz")}" else " eq=off")
    }
    if (s.has("mix")) append(" mix=${s.opt("mix")}")
    if (s.has("playThrough")) append(" playThrough=${s.opt("playThrough")}")
    if (s.has("volume")) append(" volume=${s.opt("volume")}")
    if (s.has("speakerQuiet")) append(" speakerQuiet=${s.opt("speakerQuiet")}")
    if (s.has("speakerSilent")) append(" speakerSilent=${s.opt("speakerSilent")}")
    if (TapOutput.frames > 0) append(" tapFrame=${TapOutput.frames}")
  }

  private const val TAG = "AirwaveEngineHub"
  private const val POSITION_SAVE_MS = 2000L
}
