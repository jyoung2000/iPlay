package com.nowplaying.discovery.engine

import com.nowplaying.discovery.BuildConfig
import com.nowplaying.discovery.RadioArt

import android.content.BroadcastReceiver
import android.content.Context
import com.nowplaying.discovery.RadioCatalog
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.nowplaying.discovery.Downloads
import com.nowplaying.discovery.CarQueue
import com.nowplaying.discovery.CarPanel
import com.nowplaying.discovery.ListeningIdle
import com.nowplaying.discovery.MediaHub
import com.nowplaying.discovery.HubPoint
import com.nowplaying.discovery.HubLink
import com.nowplaying.discovery.LinkedWindow
import com.nowplaying.discovery.HostedYouTube
import com.nowplaying.discovery.heldForPlayback
import com.nowplaying.discovery.deckSource
import com.nowplaying.discovery.NEXT_TRACKS
import com.nowplaying.discovery.NativeStateCodec
import com.nowplaying.discovery.NowPlayingLabel
import com.nowplaying.discovery.ScHls
import com.nowplaying.discovery.Streams
import com.nowplaying.discovery.streamIdentity
import java.util.concurrent.CompletableFuture
import com.nowplaying.discovery.StreamResult
import com.nowplaying.discovery.FailReason
import com.nowplaying.discovery.WebPlayer
import com.nowplaying.discovery.dsp.EqConfig
import com.nowplaying.discovery.dsp.EqMath
import com.nowplaying.discovery.dsp.TransitionStyle
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * The service's own player: the [AudioEngine] (two decks, the app's EQ/crossfade/mixer, one
 * output) and a [PlayQueue], behind the standard Media3 [Player] interface, so the lock screen,
 * Bluetooth, the notification and Android Auto all control audio the service renders itself. Nothing
 * here needs the Activity or the WebView to be alive.
 *
 * Who decides what plays (plan ruling 2026-11-08, Task 2):
 * - While the page is awake ([Page.live]) it is the authority on order, as on Windows: it loads the
 *   song it chose ([pageLoad]) and cues the one it will play next ([pageCue]). The service plays,
 *   blends into the cue and hands over to it at the end without waiting for the page. Next, Previous
 *   and song choices from the car or lock screen are passed to the page, which answers with a load.
 * - With no page awake the service carries on alone on its queue (the page's last list, or the folder
 *   the car chose), and keeps a log of what played and how much was heard, so the page can still
 *   learn from it later ([pending], [ack]).
 * Play, pause and seek are always handled here, at once.
 *
 * [resolve] checks for a complete local file. A streamable selection can start from its source while
 * the download finishes, whether the listener picked it or the queue advanced to it.
 */
@UnstableApi
class EnginePlayer(
  private val context: Context,
  looper: Looper,
  planner: BlendPlanner = CrossfadePlanner,
  /** DJ-XFADE-001: plans a blend from what was measured of the two songs. */
  cuePlanner: CuePlanner? = CrossfadeCuePlanner,
  /** Measures a downloaded song's cues; runs off the main thread. Null in tests without real files. */
  private val measure: ((Uri) -> TrackCues?)? = { uri -> CueReader.read(context, uri) },
  private val resolve: (MediaHub.Song) -> Uri? = { song -> song.source?.let { Downloads.playbackUri(context, it) } },
  private val lookup: (String) -> MediaHub.Song? = { id -> MediaHub.findSong(id) },
  output: AudioOutput = TrackOutput(),
  initialEq: EqConfig = EqConfig.DEFAULTS,
  /** Off in tests that drive the player without a real audio route. */
  private val manageFocus: Boolean = true,
  /** Subscribes to "this link's file is now held"; returns the unsubscribe. */
  landed: ((String) -> Unit) -> () -> Unit = Downloads::onLanded,
  /** STREAM-DL-001: the song's audio file at its source, for playing while the download runs. */
  private val stream: ((MediaHub.Song) -> Streams.Stream?)? = null,
  /** Typed production resolver; the older nullable injection remains compatible with file/stream tests. */
  private val streamResult: ((MediaHub.Song) -> StreamResult)? = null,
  /** SC-STREAM-001: opens a SoundCloud song page as a decoded network source. Null (tests): the old path only. */
  private val scStream: ((String) -> PcmSource)? = null,
  /** An optional paired cache. Only consulted after the selected song fails to open locally. */
  private val hubStream: ((String, () -> java.io.File?) -> PcmSource?)? = null,
  private val hostedFallback: Boolean = false,
  private val hubSource: (String) -> String? = { null },
  private val hubWarm: (String) -> Boolean = { false },
) : SimpleBasePlayer(looper) {

  /** The page, when there is one. All calls are made on the player's looper. */
  interface Page {
    /** True while the page's script is running and can answer. */
    val live: Boolean
    /** A request from the car, lock screen or Bluetooth that the page decides (Next, Previous, a song choice). */
    fun command(cmd: JSONObject)
    /** The engine's state, for the page to mirror. */
    fun state(json: JSONObject)
  }

  var page: Page? = null

  /** NATIVE-STATE-OBSERVER-001: every state the page would get, page or not, as a copy (EngineHub saves it). */
  var observer: ((JSONObject) -> Unit)? = null
  /** Changes whenever the queue, its round, its modes or the current song change. */
  val queueVersion: Long get() = queue.version
  /** NATIVE-COLD-STATE-001: restored from storage and not opened yet: paused, nothing decoded, streamed or downloaded. */
  private var restored = false
  private var handoff: HubPoint? = null
  internal var restoredAt = 0L
    private set
  internal var linkedStop: (() -> Unit)? = null
  internal var linkedChange: (() -> Unit)? = null
  private var lastLinkedKey:String?=null
  private var lastLinkedIntent=false
  internal var transportRevision = 0L
    private set

  private fun tookControl() { transportRevision++; handoff = null }

  private val main = Handler(looper)
  // A slow file/codec open from an old selection must not hold up a tap or car command.
  private val opener = SelectionOpens(2, "AirwaveOpen")
  // Speculation must never hold a tapped cached file behind the next song's open.
  private val preparer = Executors.newSingleThreadExecutor { r -> Thread(r, "AirwavePrepare").apply { isDaemon = true } }
  // Keep two workers available for confirmed Docker playback. A burst can borrow
  // idle provider capacity even when every prefix needs another range for decoding.
  private val streamer = SelectionOpens(2, "AirwaveStream")
  private val hubOpens = SelectionOpens(2, "AirwaveHub")
  /** The song now playing from its source rather than from a file (STREAM-DL-001). */
  private var resolvingStream = -1
  private var streamingHosted = false
  private enum class Origin { FILE, HUB, PROVIDER, HOSTED }
  private var preparedOrigin = Origin.FILE
  private var streamingKey: String? = null
  private var streamingFromHub = false
  private var radioLive = false
  /** CAR-RADIO-NOWPLAYING-001: the station playing, kept on the car's screen beside the song and album. */
  private var radioStation = ""

  /**
   * CAR-RADIO-CONTROLS-001: where the item on air began on the ring clock (ms) and how long it is, as
   * the page measured or the broadcaster published them; null when not known, and then the car is
   * shown no elapsed time or length rather than the time since tuning in.
   */
  private var radioStartMs: Long? = null
  private var radioLengthMs: Long? = null

  private fun forgetRadioItem() {
    radioStartMs = null; radioLengthMs = null
    MediaHub.setRadioSong(null, null)
  }

  /** RADIO-001: the same native engine and EQ, fed by a bounded live PCM source. */
  fun pageRadioMetadata(
    id: String, title: String, artist: String,
    song: MediaHub.Song? = null, track: JSONObject? = null, startMs: Long? = null, lengthMs: Long? = null,
  ) {
    if (!radioLive || loadedKey != "radio:$id" || title.isBlank()) return
    val old = queue.current ?: return
    radioStartMs = startMs; radioLengthMs = lengthMs
    MediaHub.setRadioSong(song, track)
    val album = song?.album ?: track?.optString("album")?.takeIf { it.isNotBlank() && it != "null" }
    queue.set(listOf(Entry(old.song.copy(title = title.take(200), artist = NowPlayingLabel.radioArtist(artist, radioStation).take(200),
      album = NowPlayingLabel.radioAlbum(radioStation, album).take(300), artwork = RadioArt.nowPlayingArt(BuildConfig.APPLICATION_ID, track?.optString("artwork"), song?.artwork), durationMs = lengthMs ?: -1L))), 0)
    invalidateState(); emitSoon()
  }

  fun pageRadio(id: String, title: String, station: String) {
    cancelHead()
    val live = com.nowplaying.discovery.RadioNative.session?.takeIf { it.id == id } ?: return
    loadGeneration++; restored = false; stopLanded()
    radioLive = true; loadedKey = "radio:$id"; waitingFor = null; streamingKey = null
    forgetRadioItem()
    radioStation = station.trim().take(200)
    val song = MediaHub.Song("radio:$id", title, NowPlayingLabel.radioArtist(station, radioStation), NowPlayingLabel.radioAlbum(radioStation, null), null, -1, true, null)
    queue.set(listOf(Entry(song)), 0); queue.shuffle = false; queue.repeat = PlayQueue.Repeat.OFF
    cue = null; cueFor = null; preparedNextKey = null; ended = false; error = null
    engine.setNext(null, null); engine.setRepeatOne(false)
    if (!requestFocus()) return
    playWhenReady = true; holdWake(true)
    engine.load(song.id, live.ring, 0, true); engine.play()
    invalidateState(); emitSoon()
  }

  /** A queue entry: the song, and the id it was chosen under (a playlist-scoped car id keeps its context). */
  data class Entry(val song: MediaHub.Song, val mediaId: String = song.id)

  // AA-SHUFFLE-ONCE-001: addressed by mediaId (media3, page commands), counted as played by the song itself,
  // so the same song arriving scoped from a car browse and plain from a page push is one play, not two.
  /**
   * SHUFFLE-WINDOW-001 (owner, 2026-12-09): "Once a song has played by shuffle ensure that song can't be played again
   * for atleast 20-30 minutes, even if the app is closed or restarted or on android auto." Twenty-five minutes, kept
   * beside the queue state so the page, the car and a restarted app all read one record.
   */
  private val playedWindow = PlayedWindow().apply { restore(loadPlayedWindow()) }

  private val queue = PlayQueue<Entry>(
    keyOf = { it.mediaId }, isPlayable = { it.song.heldForPlayback(hubSource) }, heardBefore = { it.song.heard },
    artistOf = { it.song.artist }, identityOf = { it.song.id },
    // PLAY-IN-ORDER-001: in order, a song still downloading plays in its turn, streamed from its platform.
    canStream = { Streams.streamable(it.song.source) },
    keepDiscoverOrder = { HubLink.session(context)?.preload == true },
    // SHUFFLE-WINDOW-001: what played under shuffle in the last twenty-five minutes, and where that is recorded.
    shuffledAt = { playedWindow.lastAt(it.song.id) },
    onShuffled = { playedWindow.mark(it.song.id); savePlayedWindow() },
    shuffleWindowMs = PlayedWindow.WINDOW_MS,
  )
  private val repeatSync = RepeatSync()
  private var repeatFromPage = false
  private var playWhenReady = false
  /** Wall-clock ms audio last stopped (0 while it plays or never stopped); a long gap starts a new session. */
  private var idleSince = 0L
  private fun savedAtMs(): Long = NativeStateCodec.stopTimeToSave(idleSince, System.currentTimeMillis())
  private var ended = false
  private var error: PlaybackException? = null
  private val sourceFailures = SourceFailures()
  /** Bumped whenever the current song changes, so a slow open for an old song is dropped. */
  @Volatile private var loadGeneration = 0
  private var loadedKey: String? = null
  /** A chosen song whose file is not on the phone yet; it starts when the file is reported. */
  @Volatile private var waitingFor: String? = null
  private var waitingSource: String? = null
  private var fileProbeBusy = false

  private fun checkWaitingFile() { main.removeCallbacks(fileWatch); main.post(fileWatch) }
  private var preparedNextKey: String? = null
  private var preparedSource: String? = null
  private var preparedDecoder: PcmSource? = null
  // A provider URL can become a confirmed or locally primed Docker source
  // without changing its string. Track what the current open actually used.
  private var selectedHubAttempt: Pair<String, Boolean>? = null
  private var primingStream: PcmSource? = null
  private var openingGeneration = -1
  private var mix = 0
  private var pendingStartMs = 0L

  /** The page's cue: what it will play after [cueFor]. */
  private var cue: MediaHub.Song? = null
  private var cueFor: String? = null

  /** Bumped on every change of song the service made itself; a page load older than this is stale. */
  var rev = 0
    private set
  private var seq = 0
  private val unacked = ArrayDeque<JSONObject>()

  private val engine = AudioEngine(output, planner, object : AudioEngine.Listener {
    override fun onStarted(key: String) {
      main.post {
        if (key == loadedKey && key == queue.current?.song?.id && !radioLive) {
          refresh()
          emit(null)
        }
      }
    }
    override fun onEnded(key: String, heard: AudioEngine.Heard) { main.post { songEnded(key, heard) } }
    override fun onAdvanced(key: String, outgoing: AudioEngine.Heard) { main.post { blendPromoted(key, outgoing) } }
    override fun onRepeated(key: String, heard: AudioEngine.Heard) { main.post { repeated(heard) } }
    override fun onBlendStarted(key: String, seconds: Double, style: TransitionStyle) {
      Log.i(TAG, "blend into $key, ${"%.1f".format(seconds)} s ${style.id}" + if (TapOutput.frames > 0) " tapFrame=${TapOutput.frames}" else "")
    }
    override fun onBlendPlanned(key: String, plan: BlendPlan) {
      Log.i(TAG, "blend plan ${plan.beat.id} rate=${"%.4f".format(plan.rate)} from=${"%.2f".format(plan.startAt)} to=${"%.2f".format(plan.endAt)} in=${"%.2f".format(plan.inStart)} swap=${plan.swapAt?.let { "%.2f".format(it) } ?: "-"}")
    }
    override fun onError(key: String, error: Throwable) { main.post { songFailed(key, error) } }
  }, initialEq, cuePlanner).also { it.start() }

  /** Reads cues one song at a time, apart from [opener] so measuring never delays opening a file. */
  private val analyst = Executors.newSingleThreadExecutor { r -> Thread(r, "AirwaveCues").apply { isDaemon = true; priority = Thread.MIN_PRIORITY } }
  /** Songs whose cues are measured or being measured, newest last. */
  private val measured = LinkedHashSet<String>()

  /**
   * DJ-XFADE-001: measure [song]'s audio once, in the background, and give the result to the engine
   * so its blends sit on the music. Only files on the phone are read; a stream is never fetched twice.
   */
  private fun measureCues(song: MediaHub.Song) {
    val reader = measure ?: return
    if (mix <= 0 || !measured.add(song.id)) return
    while (measured.size > 8) measured.remove(measured.first())
    analyst.execute {
      val t0 = SystemClock.elapsedRealtime()
      val cues = runCatching { resolve(song)?.let(reader) }.getOrNull()
      if (cues == null) {
        main.post { measured.remove(song.id) }
        return@execute
      }
      Log.i(TAG, "cues ${song.id.take(40)} end=${"%.2f".format(cues.end)}/${"%.2f".format(cues.duration)} level-to=${"%.2f".format(cues.fullEnd)} start=${"%.2f".format(cues.start)}" +
        " head=${cues.head?.let { "${"%.1f".format(it.bpm)}@${"%.1f".format(it.confidence)}" } ?: "-"} tail=${cues.tail?.let { "${"%.1f".format(it.bpm)}@${"%.1f".format(it.confidence)}" } ?: "-"}" +
        " in ${SystemClock.elapsedRealtime() - t0} ms")
      engine.setCues(song.id, cues)
    }
  }

  /* -------------------------------------------------------------- settings (from the page) */

  fun setEq(config: EqConfig) = engine.setEq(config)
  fun setPlayThrough(percent: Int) = engine.setPlayThrough(percent)
  /** 0..2: past 1 is the VOLUME-BOOST-001 boost, carried by the mix bus before its limiter. */
  fun setVolume(v: Double) = engine.setVolume(v.coerceIn(0.0, EqMath.VOLUME_MAX))
  fun setMix(slider: Int) {
    mix = slider.coerceIn(0, 100)
    engine.setMix(mix)
    prepareNext()
  }

  /* -------------------------------------------------------------- the page's side */

  /**
   * The page chose [song] (a tap, its own Next/Previous, a resume). Loading the song already playing
   * is a no-op, which is what makes the page's adoption of a service-made change safe. [pageRev] is
   * the newest [rev] the page had seen; a load from before a change the service made is stale.
   */
  fun pageLoad(song: MediaHub.Song, mediaId: String?, positionMs: Long, play: Boolean, pageRev: Int, press: Long? = null) {
    val id = mediaId ?: song.id
    val current = queue.current
    Log.i(TAG, "page load ${song.id.take(60)} link=${song.source != null} play=$play rev=$pageRev/$rev" + (press?.let { " press=$it" } ?: ""))
    if (pageRev < rev) {
      Log.i(TAG, "ignoring a stale page load of ${song.id} (page rev $pageRev < $rev)")
      emit(null)
      return
    }
    // AA-SHUFFLE-NO-REPEAT-001: the answer to a press the queue already answered itself (the page was too slow).
    if (!pageTransport.accepts(press)) {
      // AA-NEXT-DRY-001: unless the queue's own answer found nothing and that Next is still owed (phone, 2026-12-04: a
      // late answer naming a song never played was dropped, and the car's Next then waited minutes for discovery while
      // the phone page held unplayed songs). An answer that has not played is the owed answer.
      val owedHere = owedNextFrom != null && owedNextFrom == current?.song?.id && song.id != current?.song?.id &&
        !alreadyHeard(song)
      if (!owedHere) {
        Log.i(TAG, "ignoring a late page answer ${song.id.take(60)} to press $press")
        emit(null)
        return
      }
      Log.i(TAG, "late page answer ${song.id.take(60)} takes the owed Next")
      owedNextFrom = null
    }
    // AA-SHUFFLE-NO-REPEAT-001 (phone, 2026-12-04): a page a few songs behind answered a car's Next in time with a song
    // the queue had already played. Under shuffle a Next never replays one; the queue picks the next song itself.
    if (press != null && pageTransport.isForward(press) && alreadyHeard(song)) {
      Log.i(TAG, "refusing a page answer that already played: ${song.id.take(60)} (press $press)")
      pageTransport.refuse(press)
      emit(null)
      return
    }
    leaveRadio()
    // A paused restore is display-only. A UI echo cannot turn it into a new
    // decoder open, nor interrupt the car's currently playing track.
    if (!play && handoff != null) { emit(null); return }
    if (play) tookControl()
    if (current != null && current.song.id == song.id) {
      // Same song: keep it playing where it is; only pick up a file that arrived for it.
      if (loadedKey != song.id) replaceCurrent(Entry(song, mediaId ?: current.mediaId))
      // Reconsider the file not only while waiting: a stream attempt that failed leaves an error with
      // no loaded file, and the completed download (or a replacement link) must revive this song.
      val needFile = song.source != null && (waitingFor == song.id || error != null || loadedKey == null)
      if (needFile && !(openingGeneration == loadGeneration && waitingSource == song.source)) {
        // A server alias may differ from the page's original URL. An echo of
        // that URL must not restart the same network request on every sync.
        if (waitingSource != song.withLinkedSource().source || waitingFor != song.id || error != null) {
          playWhenReady = play
          loadCurrent(pendingStartMs, chosen = true)
        } else checkWaitingFile() // metadata/ready echoes do not cancel the stream or reset a seek
      }
      changePlayWhenReady(play)
      return
    }
    pageTransport.answered()
    // The list itself follows the page's pushes (libraryChanged); the chosen song is placed in it now.
    val items = queue.items
    val at = items.indexOfFirst { it.song.id == song.id }
    if (play && at >= 0 && at < queue.index && queue.alreadyPlayed(song.id)) queue.beginWalk(at)
    if (at >= 0) queue.set(items.toMutableList().also { it[at] = Entry(song, mediaId ?: items[at].mediaId) }, at)
    else queue.set(items + Entry(song, id), items.size)
    if (play && !requestFocus()) return
    playWhenReady = play
    holdWake(play)
    loadCurrent(positionMs.coerceAtLeast(0), chosen = true)
  }

  /** Ends a live broadcast (the song player takes over). Nothing when no radio plays. */
  private fun leaveRadio() {
    if (!radioLive) return
    radioLive = false; forgetRadioItem(); com.nowplaying.discovery.RadioNative.stop(); com.nowplaying.discovery.RadioNative.shuffle = false
  }

  /** What the page will play after the current song; null for nothing (end of list, repeat-one). */
  fun pageCue(song: MediaHub.Song?) {
    if (radioLive) return
    val now = queue.current?.song?.id
    // AA-SHUFFLE-NO-REPEAT-001: a page that is behind may cue a song the engine already played; shuffle never replays it.
    val wanted = song?.takeIf { canFetch(Entry(it)) && it.id != now && !alreadyHeard(it) }
    if (wanted?.id == cue?.id && wanted?.source == cue?.source && cueFor == now) return
    cue = wanted
    cueFor = now
    if (preparedNextKey != null && preparedNextKey != cue?.id) { engine.setNext(null, null); preparedNextKey = null }
    prepareNext()
    if (queue.shuffle) invalidateState()
  }

  fun pagePlay(play: Boolean) = changePlayWhenReady(play)
  fun pageSeek(positionMs: Long) {
    if (queue.current == null) return
    tookControl()
    if (restored || loadedKey != queue.current?.song?.id) {
      pendingStartMs = positionMs.coerceAtLeast(0); invalidateState(); emit(null); return
    }
    engine.seekTo(positionMs.coerceAtLeast(0) * SAMPLE_RATE / 1000)
    ended = false
    invalidateState()
    emitSoon()
  }
  fun pageRepeat(mode: Int) = applyRepeat(mode, fromPage = true)
  fun pageShuffle(on: Boolean) { queue.shuffle = on }

  /** SHUFFLE-STABLE-001: whether the queue is shuffled right now. */
  fun shuffleOn(): Boolean = queue.shuffle

  /** RADIO-GO-LIVE-001: the listener asked for the live edge of the station playing. */
  fun radioToLive() {
    if (!radioLive) return
    engine.seekWith { (it as? com.nowplaying.discovery.RadioRing)?.toLive() }
    invalidateState()
    emitSoon()
  }

  /** RADIO-SHUFFLE-001: a radio op changed the station-shuffle flag; the session must mirror it. */
  fun radioShuffleChanged() { if (radioLive) { invalidateState(); emitSoon() } }

  /**
   * The page pushed its list or library (a new queue, a download finished, a song was evicted).
   * While the page is the authority its list is the queue — the current song stays current, kept
   * as an extra entry if it is not in the list (a search result) — and a chosen song that was
   * waiting for its file starts once the file is here.
   */
  fun libraryChanged(list: List<MediaHub.Song>, shuffle: Boolean, repeat: Int, once: Boolean = false) {
    if (radioLive) return
    if (pageLive && list.isNotEmpty()) {
      queue.playsOnce = once
      val current = queue.current
      val mediaIds = queue.items.associate { it.song.id to it.mediaId }
      val entries = list.map { s -> Entry(s, mediaIds[s.id] ?: s.id) }
      val at = if (current == null) -1 else entries.indexOfFirst { it.song.id == current.song.id }
      val removed = at < 0 && current != null && !queue.staged && discoverSession() && HubLink.automatic(context)
      if (current == null || queue.staged) queue.shuffle = shuffle
      when {
        // Receiving the library is not a play. Keep the first row eligible until a song is chosen.
        current == null || queue.staged -> if (shuffle) queue.stageLinked(entries) else queue.stage(entries)
        at >= 0 -> queue.mirror(entries, at)
        removed && !playingSelection() && !waitingForFresh() -> stageReplacement(entries)
        removed -> queue.set(listOf(current) + entries, 0)
        else -> queue.set(entries + current, entries.size)
      }
      detachedKey = current?.song?.id?.takeIf { removed && (playingSelection() || waitingForFresh()) }
      queue.shuffle = shuffle
      // Use the phone's actual deal, including any explicit play-next requests.
      if (shuffle && once) queue.arrangeRound(entries.map { it.mediaId })
      val chosen = repeatSync.fromPage(repeat)
      if (chosen != null) { if (chosen != repeatMode()) applyRepeat(chosen, fromPage = true) }
      else resendRepeatToPage() // it still shows a value the service has since changed: say so again
      invalidateState()
      // AA-NEXT-DRY-001: a car's Next still owed (nothing unplayed was left) moves on once the page's list brings new songs.
      if (answerOwed()) return
    } else if (queue.items.isNotEmpty()) {
      // Carrying on alone (or with no page list at all: a car cold start): keep the native order and
      // context, but take newer copies of its own songs (a file that just landed), from the page's
      // list first, else the library. The playing song is only re-described here, never reopened.
      val byId = list.associateBy { it.id }
      val items = queue.items.map { e ->
        // AA-TOPUP-FETCH-001: a file the service cache now holds (applySourceUpdates) is applied here too.
        (byId[e.song.id] ?: lookup(e.mediaId)?.takeIf { it.id == e.song.id } ?: lookup(e.song.id)?.takeIf { it.id == e.song.id })
          ?.let { Entry(MediaHub.sourced(it), e.mediaId) } ?: e
      }
      if (items != queue.items) queue.refresh(items)
      // AA-TOPUP-FETCH-001: a Next press (or a song's end) still owed an answer moves on once a found song can play.
      if (answerOwed()) return
    }
    // An earlier row becoming ready can change the next song even if the
    // previously prepared track has not been heard. Drop that stale deck.
    if (preparedNextKey != null || !pageLive) prepareNext()
    val waiting = waitingFor ?: return
    val fresh = lookup(waiting) ?: return
    // A metadata-only car row may have gained a Docker file since selection.
    val playableSource = fresh.withLinkedSource().source ?: return
    val changedSource = waitingSource != playableSource
    queue.current?.let { replaceCurrent(Entry(fresh, it.mediaId)) }
    if (changedSource) loadCurrent(pendingStartMs, chosen = true, automatic = automaticWait) else checkWaitingFile()
  }

  /** Wire modes: 0 off, 1 infinite, 3 one extra, 4 two extra. 2 was repeat-list (retired). */
  private fun repeatMode() = when (queue.repeat) {
    PlayQueue.Repeat.ONE -> 1
    PlayQueue.Repeat.ONCE -> 3
    PlayQueue.Repeat.TWICE -> 4
    else -> 0
  }

  /** Current repeat-song selection (wire mode) for the car's button: 0 off, 3 one extra, 4 two extra, 1 infinite. */
  val repeatSelection: Int get() = repeatMode()
  /** The selection changed, by anyone: the phone, the car, a replay counted down, a song left. */
  var onRepeatSelectionChanged: (() -> Unit)? = null

  /** The car's repeat button: the same four-state cycle as the phone's. */
  fun cycleSongRepeat(): Int {
    val next = when (repeatMode()) { 0 -> 3; 3 -> 4; 4 -> 1; else -> 0 }
    applyRepeat(next)
    return next
  }

  /** A page that just woke: tell it a repeat change it slept through (the car's button, a countdown). */
  fun resendRepeatToPage() {
    if (repeatSync.owed != null && pageLive) page?.command(JSONObject().put("type", "repeat").put("mode", repeatMode()))
  }

  /** The page handled service-made changes up to [upTo]; forget them. */
  fun ack(upTo: Int) { while (unacked.isNotEmpty() && unacked.first().optInt("seq") <= upTo) unacked.removeFirst() }

  /** Changes the page has not acknowledged (played while it slept), oldest first. */
  fun pending(): JSONArray = JSONArray().apply { unacked.forEach { put(it) } }

  /** The full state for a page that just woke up: where things are, and what it missed. */
  fun snapshotForPage(): JSONObject = stateJson(null).put("pending", pending())
    // AA-SHUFFLE-NO-REPEAT-001: a page that wakes learns every song the engine played meanwhile, so it never replays one.
    .put("played", JSONArray(queue.playedForPage().takeLast(NativeStateCodec.MAX_QUEUE)))
    .apply { handoff?.let { put("handoff", it.json()) } }

  /** Snapshot taken on the player looper, never query Media3 from a network thread. */
  internal fun linkedPoint(session: String): HubPoint? {
    val song = queue.current?.song ?: return null
    if (radioLive || queue.staged || song.id == detachedKey || !HubPoint.safeKey(song.id)) return null
    val snap = engine.snapshot
    val control = queue.control()
    val phone = HubLink.phoneControls()?.takeIf { pageLive && it.optString("session")==session }
    val order = HubPoint.keys(phone?.optJSONArray("order")).takeIf { song.id in it }
    val repeat = PlayQueue.Repeat.entries.firstOrNull { it.name.equals(phone?.optString("repeat"),true) }
    return HubPoint(song.id, positionMs(snap).coerceIn(0L,86400000L), (durationUs(song,snap) / 1000).coerceIn(0L,86400000L),
      playWhenReady && !ended && error == null, session, phone?.optBoolean("shuffle") ?: control.shuffle,repeat ?: control.repeat,
      order ?: control.order.filter(HubPoint::safeKey).take(500),
      (queue.playedForPage()+HubPoint.keys(phone?.optJSONArray("heard"))).filter(HubPoint::safeKey).distinct().takeLast(500))
  }

  /** A historic pause cannot choose the head of an idle linked Discover queue.
   * The playhead poll can win the race with service sync. Wait for the matching
   * committed rows before migrating an untouched, previously adopted pause. */
  internal fun keepDiscoverIdle(point: HubPoint): Boolean {
    if (!restored || queue.staged || playWhenReady || pageLive || !discoverSession() ||
        transportRevision != 0L || !point.matchesPausedRestore(queue.current?.song?.id, pendingStartMs, idleSince))
      return true
    val window = HubLink.preloadWindow() ?: return false
    if (window.current != null) return true
    if (!queue.orderedDiscover || window.keys.isEmpty() ||
        queue.items.take(window.keys.size).map { it.song.id } != window.keys) return false
    stageReplacement(queue.items.toList(), window.keys)
    nativeChange()
    invalidateState()
    emit(null)
    return true
  }

  /** A foreign selection is never allowed to inject media. Wait for the
   * corresponding library row, then move the pointer paused without opening it. */
  internal fun follow(point: HubPoint): Boolean {
    if (radioLive || playWhenReady) return false
    // A playhead can arrive before its queue, or long after a removal. Never
    // manufacture a Discover row from a historic lookup or a stale point.
    if (discoverSession() && (point.key == detachedKey || queue.items.none { it.song.id == point.key })) return false
    val entries = if (queue.items.any { it.song.id==point.key }) queue.items else {
      val missing=lookup(point.key)?.takeIf { it.id==point.key } ?: point.song() ?: return false
      listOf(Entry(missing)) + queue.items
    }
    val next = point.controls(queue.control(), entries.map { it.song.id },
      sameSession = HubLink.session(context)?.id == point.session) ?: return false
    ++loadGeneration
    main.removeCallbacks(fileWatch)
    pageTransport.clear()
    loadedKey = null; waitingFor = null; streamingKey = null
    preparedNextKey = null; cue = null; cueFor = null
    engine.pause()
    engine.setNext(null,null)
    queue.restore(entries,next)
    engine.setRepeatOne(queue.repeatsSong)
    pendingStartMs = point.positionMs
    ended = false; error = null; restored = true; handoff = point
    nativeChange()
    invalidateState()
    observer?.invoke(snapshotForPage())
    page?.takeIf { it.live }?.state(snapshotForPage())
    return true
  }

  /** Idle refresh retires upcoming items, not the user's progress. The
   * explicit clear command still removes the whole queue and its playhead. */
  internal fun retireUpcoming() {
    val current=queue.current
    if (current==null || queue.staged) { queue.stage(emptyList()); invalidateState(); return }
    if (playWhenReady || radioLive) return
    queue.restore(listOf(current), queue.control().copy(index=0))
    cue=null; cueFor=null; preparedNextKey=null; engine.setNext(null,null)
    nativeChange()
    invalidateState()
    emit(null)
  }

  private var windowVersion = -1L
  private var windowCue: String? = null
  private var sharedWindow: LinkedWindow? = null
  private var windowRows = emptyList<MediaHub.Song>()

  /** The service loader and the paired cache must follow the same playhead.
   * Reuse the projection across player heartbeats, including a long shuffle. */
  private fun preloadWindow(includeIdle: Boolean = false): List<MediaHub.Song> {
    val current = queue.current?.song ?: return emptyList()
    if (radioLive || (!playWhenReady && !includeIdle) || ended ||
        (error != null && !(includeIdle && queue.orderedDiscover))) return emptyList()
    val next = preparedNextKey ?: cue?.id
    val shared = if (!queue.orderedDiscover) null else HubLink.preloadWindow()?.takeIf {
      watchedLink?.let(::samePairing) != true ||
        (it.queueRev >= watchedRevision && it.orderVersion >= watchedOrder)
    }
    if (windowVersion != queue.version || windowCue != next || sharedWindow != shared ||
        (windowRows.isNotEmpty() && windowRows.first().id != current.id)) {
      windowVersion = queue.version
      windowCue = next
      sharedWindow = shared
      val upcoming = upcoming()
      windowRows = shared?.project(current.id, queue.staged, upcoming?.id, queue.items.map { it.song })
        ?: (listOf(current) + queue.preloadAhead(NEXT_TRACKS, upcoming?.let { Entry(it) }).map { it.song })
    }
    return windowRows
  }

  internal val orderedDiscover get() = queue.orderedDiscover
  internal val linkedSpare get() = preparedLinked?.takeIf { preparedNextKey != null && preparedSource == it }

  internal fun linkedSources(): Pair<MediaHub.Song?, List<MediaHub.Song>> {
    // An idle library can retain bounded server ranges. It never claims playback
    // or starts the service page's download work (preloadKeys stays empty).
    val window = preloadWindow(includeIdle = true)
    val current = window.firstOrNull() ?: return null to emptyList()
    val next = upcoming()
    if (loadedKey != null && next?.let { hubSource(it.id) } != preparedLinked) prepareNext()
    // Preserve the complete shared window. The scheduler skips only the
    // spare's range request, without dropping its position from this list.
    return current to window.drop(1)
  }

  /** A sync may complete after the user taps a row without a stream URL.
   * Adopt the matching file immediately, even on a car with no phone UI. */
  internal fun reconsiderLinked() {
    val song = queue.current?.song ?: return
    if (radioLive || !playWhenReady) return
    if (loadedKey!=null) return
    val match = hubSource(song.id) ?: return
    val previous = selectedHubAttempt
    if (previous?.first == match && (previous.second || !hubWarm(match))) return
    // The foreground wait may have ended before a delayed cache update.
    // Only retry the same still-requested recording, never a paused player.
    if (waitingFor!=song.id) {
      if (error?.errorCode == PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND &&
          queue.orderedDiscover) {
        error = null
        loadCurrent(pendingStartMs, chosen = true, automatic = automaticWait)
      }
      return
    }
    if (hubStream == null) return
    waitingSource = match
    playFromSource(song.copy(source=match), ++loadGeneration)
  }

  // Send a sync hint to the active UI and the service that owns the store.
  // They choose one sync owner from pageLive. Never enqueue a transport
  // command or replay old events just to wake a sync.
  private fun linkedHint(add:JSONObject.()->Unit) {
    val json=stateJson(null).apply(add)
    observer?.invoke(json)
    page?.takeIf { it.live }?.state(json)
  }

  internal fun notifyQueueReset(revision:Long) {
    if (revision>0L) linkedHint { put("queueResetRev",revision) }
  }

  private var watchedLink: HubLink.Session? = null
  private var watchedRevision = 0L
  private var watchedOrder = 0L

  internal fun samePairing(link: HubLink.Session): Boolean {
    val current = HubLink.session(context) ?: return false
    return current.library == link.library && current.client == link.client
  }

  /** Replay the last watch hint to a new owner. Ordinary player ticks must not wake sync. */
  internal fun snapshotForOwner(): JSONObject = snapshotForPage().apply {
    if (watchedLink?.let(::samePairing) == true) {
      put("queueRev", watchedRevision)
      put("queueOrderVersion", watchedOrder)
    }
  }

  internal fun notifyQueueRevision(link: HubLink.Session, rev:Long,order:Long,refresh:Boolean=false) {
    watchedLink = link
    watchedRevision = rev
    watchedOrder = order
    linkedHint { put("queueRev",rev); put("queueOrderVersion",order); if(refresh) put("syncRefresh",true) }
  }

  private fun publishCarShuffle() {
    linkedChange?.invoke()
    if (pageLive || radioLive || queue.items.isEmpty() || queue.items.any { it.mediaId != it.song.id }) return
    val keys=if (queue.shuffle) queue.control().order else emptyList()
    linkedHint { put("linkedShuffleKeys",JSONArray(keys.take(500)));put("linkedShuffle",queue.shuffle) }
  }

  /** The foreground page and explicitly playing playlist keep their own order.
   * For a background Discover session, include a playing selection even if the
   * synced queue has moved on. Never open or restart the decoder here. */
  internal fun discoverSession() = !radioLive && queue.current?.let { it.mediaId != it.song.id } != true

  // A removed song may finish, but is no longer part of the shared browser list.
  private var detachedKey: String? = null
  private fun playingSelection() = playWhenReady && !ended && error == null

  private fun stageReplacement(rows: List<Entry>, committed: List<String> = emptyList()) {
    tookControl()
    ++loadGeneration
    main.removeCallbacks(fileWatch)
    pageTransport.clear()
    loadedKey = null; waitingFor = null; waitingSource = null; streamingKey = null
    preparedNextKey = null; cue = null; cueFor = null; owedNextFrom = null
    engine.pause()
    engine.setNext(null, null)
    if (playWhenReady) { playWhenReady = false; holdWake(false) }
    restored = false; pendingStartMs = 0; ended = false; error = null
    queue.stageLinked(rows, committed)
    engine.setRepeatOne(queue.repeatsSong)
  }

  internal fun linkedQueue(songs: List<MediaHub.Song>, cleared:Boolean = false, shuffle:Boolean? = null, discover:Boolean = true) {
    if (!discoverSession() || pageLive) return
    detachedKey = null
    if (cleared) {
      clearMediaItems()
      if (songs.isEmpty()) return
    }
    if (shuffle != null) {
      queue.shuffle = shuffle
    }
    queue.playsOnce = discover
    MediaHub.rememberQueueFound(songs)
    val rows = songs.map { Entry(MediaHub.sourced(it)) }
    val committed = HubLink.preloadWindow()?.takeIf {
      it.current == null && (watchedLink?.let(::samePairing) != true ||
        (it.queueRev >= watchedRevision && it.orderVersion >= watchedOrder))
    }?.keys.orEmpty()
    val current = queue.current
    if (current == null || queue.staged) queue.stageLinked(rows, committed)
    else {
      val index = rows.indexOfFirst { it.song.id == current.song.id }
      if (index < 0 && !playingSelection() && !waitingForFresh()) stageReplacement(rows, committed)
      else {
        if (index < 0) detachedKey = current.song.id
        val matching = if (index < 0) listOf(current) + rows else rows
        queue.restore(matching,queue.control().copy(index=index.coerceAtLeast(0)))
      }
    }
    // The service already applied the linked order. Keep heard songs behind us
    // and replace any old gapless cue before the next automatic transition.
    if (queue.shuffle) queue.arrangeRound(rows.map { it.mediaId })
    cue = null; cueFor = null
    if (answerOwed()) return
    prepareNext()
    nativeChange()
    invalidateState()
    emit(null)
  }

  /** NATIVE-COLD-STATE-001: the queue, its shuffle round and the native millisecond position, to save. */
  internal fun queueSnapshot() = NativeStateCodec.NativeQueue(
    queue.items.map { it.mediaId to it.song }, queue.control(), positionMs(engine.snapshot), savedAtMs(),
    wasPlaying = playWhenReady && !ended && error == null && !radioLive,
  )

  fun nativeState(): JSONObject = NativeStateCodec.nativeJson(queueSnapshot())
  internal fun positionTimestamp(): Long = savedAtMs()

  /**
   * Put back a saved queue (every entry, the current song, repeat, shuffle and its round), paused and
   * unopened: nothing is decoded, streamed or downloaded until an explicit prepare or play, which
   * opens the remembered position through [loadCurrent]. Only into a player with no queue yet.
   */
  fun restoreNativeState(saved: JSONObject, sourceAllowed: (String) -> Boolean = Downloads::sourceAllowed): Boolean {
    if (queue.items.isNotEmpty() || loadedKey != null || waitingFor != null) return false
    val q = NativeStateCodec.nativeOf(saved, sourceAllowed)?.takeIf { it.entries.isNotEmpty() } ?: return false
    queue.restore(q.entries.map { (m, s) -> Entry(s, m) }, q.control)
    // SESSION-PLAYED-001: a restore long after the audio stopped is a new session.
    val now = System.currentTimeMillis()
    restoredAt=q.savedAtMs
    // A process that disappeared during playback never recorded a deliberate stop.
    // Keep its round and position, then start the normal idle timer on recovery.
    idleSince = if (q.wasPlaying) now else q.savedAtMs
    val autoClear = ListeningIdle.queueAutoClear(context)
    if (NativeStateCodec.isNewSession(idleSince, now, autoClear)) queue.newSession()
    engine.setRepeatOne(queue.repeatsSong)
    // SESSION-RESET-001: a new session opens the song paused at its beginning, not where it stopped.
    playWhenReady = false
    pendingStartMs = if (queue.staged) 0 else NativeStateCodec.resumePosition(q.savedAtMs,q.positionMs,now,HubLink.automatic(context))
    ended = false
    error = null
    restored = !queue.staged
    invalidateState()
    emit(null)
    return true
  }

  /* -------------------------------------------------------------- Player state */

  /** RADIO-ART-CAR-001: the bundled radio icon is app-owned, so it travels as bytes, never as a URI the car must open. */
  private fun nowPlayingMetadata(song: MediaHub.Song): MediaMetadata {
    val md = WebPlayer.metadataOf(song, playable = true, nowPlaying = true)
    if (song.artwork != RadioArt.artString(BuildConfig.APPLICATION_ID)) return md
    return md.buildUpon().setArtworkData(RadioArt.bytes(context), MediaMetadata.PICTURE_TYPE_FRONT_COVER).build()
  }

  /**
   * CAR-SKIP-002: the order the session publishes. Shuffled, that is the round's play order
   * ([PlayQueue.roundTimeline]), so Android Auto sees a window after the song playing exactly while
   * this app can really move on. In the list's own order (shuffle off) the list is the play order
   * already, and the car shows the queue as the listener wrote it.
   *
   * CAR-SKIP-003: with the round played through, a press is still answerable — the mood top-up finds
   * more songs and plays the first one — so one window stays published rather than letting the car
   * decide for itself that this app is finished. [canOfferRefill] controls this extra window.
   */
  private fun shownOrder(): List<Int> =
    if (queue.playsOnce && !queue.shuffle && !radioLive) {
      queue.sequentialTimeline()
    } else if (queue.shuffle && !radioLive) {
      // AA-SHUFFLE-ONCE-001: Android Auto is a Media3 controller and shuffles whatever timeline it is
      // given. A timeline that also carries the songs already played this round therefore lets the
      // controller pick one of them again — which is how the car replayed songs the queue had already
      // played. Under shuffle the published timeline is the song playing and the songs still to come,
      // in the round's own order, so everything the controller can reach is unplayed this round. The
      // played songs stay in the queue itself (SHUFFLE-STAY-001) — they are simply not offered to a
      // controller that will shuffle them.
      val round = queue.roundTimeline(::canFetch, cued = (requestedSong() ?: currentCue())?.id)
      val at = round.indexOf(queue.index)
      if (at <= 0) round else round.drop(at)
    }
    // Shuffle off, the list IS the play order and the car shows it as the listener wrote it; the car
    // only runs out of a next window on the list's very last row, which is not what hours of Discover
    // listening reaches (Discover shuffles). Re-ordering it here would move played songs above the
    // song playing, so the list is published untouched.
    else queue.items.indices.toList()

  /**
   * CAR-SKIP-003: whether a Next press this app cannot play from the queue can still be answered by
   * finding more songs (AA-NEXT-DRY-001). Only then may the published timeline promise the car a
   * window it has no song for yet. With a live page the promise is kept by the fallback in [skip]:
   * a press the page does not answer is answered by the queue, top-up included.
   */
  private fun canOfferRefill(shown: List<Int>): Boolean =
    !radioLive && (queue.shuffle || queue.playsOnce) && onQueueDry != null && shown.size == 1 && shown.first() == queue.index

  private val timelineRows = TimelineRows<Entry, MediaItemData>()

  override fun getState(): State {
    val snap = engine.snapshot
    val shown = shownOrder()
    timelineRows.size(queue.items.size)
    val playlist = shown.mapTo(mutableListOf()) { i ->
      val e = queue.items[i]
      // The uid stays the song's place in the queue, not its place in this order, so a reshuffle
      // of what is published does not read as a different song to the controller.
      val duration = durationUs(e.song, snap)
      timelineRows.get(i, e, duration) {
        val metadata = nowPlayingMetadata(e.song)
        MediaItemData.Builder("${e.mediaId}#$i")
          .setMediaItem(MediaItem.Builder().setMediaId(e.mediaId).setMediaMetadata(metadata).build())
          .setMediaMetadata(metadata)
          .setDurationUs(duration)
          .setIsSeekable(true)
          .build()
      }
    }
    // Media3 drops Next without a subsequent window, even when the service
    // can find more music. Never advertise a played song as that window.
    if (canOfferRefill(shown)) {
      val meta = MediaMetadata.Builder().setTitle("Find more songs").build()
      playlist += MediaItemData.Builder(REFILL_ID)
        .setMediaItem(MediaItem.Builder().setMediaId(REFILL_ID).setMediaMetadata(meta).build())
        .setMediaMetadata(meta).build()
    }
    val positionMs = positionMs(snap)
    val state = playbackState(snap)
    publishedState = state
    val playing = playWhenReady && state == Player.STATE_READY
    return State.Builder()
      .setAvailableCommands(if (radioLive) radioCommands() else COMMANDS)
      .setPlaybackState(state)
      .setPlayerError(error)
      .setPlayWhenReady(playWhenReady, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
      .setPlaylist(playlist)
      .setCurrentMediaItemIndex(shown.indexOf(queue.index).let { if (it >= 0) it else 0 })
      // CAR-RADIO-CLOCK-002: live radio with no known song start has no clock; a running count from zero would be invented.
      .setContentPositionMs(if (playing && !(radioLive && radioStartMs == null)) PositionSupplier.getExtrapolating(positionMs, 1f) else PositionSupplier.getConstant(positionMs))
      .setShuffleModeEnabled(if (radioLive) com.nowplaying.discovery.RadioNative.shuffle else queue.shuffle)
      .setRepeatMode(
        when (queue.repeat) {
          PlayQueue.Repeat.ONE -> Player.REPEAT_MODE_ONE
          PlayQueue.Repeat.ALL -> Player.REPEAT_MODE_OFF // legacy list mode is no longer offered
          PlayQueue.Repeat.OFF, PlayQueue.Repeat.ONCE, PlayQueue.Repeat.TWICE -> Player.REPEAT_MODE_OFF
        },
      )
      .build()
  }

  private fun playbackState(snap: AudioEngine.Snapshot): Int {
    val current = queue.current
    return when {
      error != null || current == null || restored || queue.staged -> Player.STATE_IDLE
      ended -> Player.STATE_ENDED
      loadedKey != current.song.id || snap.key != current.song.id || snap.buffering -> Player.STATE_BUFFERING
      else -> Player.STATE_READY
    }
  }

  private fun positionMs(snap: AudioEngine.Snapshot): Long {
    val current = queue.current ?: return 0
    if (radioLive) {
      // CAR-RADIO-CONTROLS-001: the item's own elapsed time, from where it began on the ring.
      val start = radioStartMs ?: return 0
      val ring = if (snap.key == current.song.id) snap.positionFrames * 1000 / SAMPLE_RATE else 0
      val elapsed = (ring - start).coerceAtLeast(0)
      return radioLengthMs?.let { elapsed.coerceAtMost(it) } ?: elapsed
    }
    val position = if (!restored && loadedKey == current.song.id && snap.key == current.song.id) snap.positionFrames * 1000 / SAMPLE_RATE else pendingStartMs
    previousPress.observe(current.song.id, position)
    return position
  }

  private fun durationUs(song: MediaHub.Song, snap: AudioEngine.Snapshot): Long = when {
    snap.key == song.id && snap.durationFrames > 0 -> snap.durationFrames * 1_000_000 / SAMPLE_RATE
    song.durationMs > 0 -> song.durationMs * 1000
    else -> C.TIME_UNSET
  }

  /* -------------------------------------------------------------- commands from controllers (car, lock screen, BT) */

  private val pageLive: Boolean get() = page?.live == true

  /** CAR-RESUME-001: the songs a car resume handed over, found here before the library has loaded. */
  private val resumed = HashMap<String, MediaHub.Song>()
  fun offerResumed(entries: List<Pair<String, MediaHub.Song>>) { resumed.clear(); for ((m, s) in entries) resumed[m] = s }
  private fun find(id: String): MediaHub.Song? = lookup(id) ?: resumed[id]

  private val requests = CarQueue.Requests()
  private fun requestedSong(): MediaHub.Song? {
    if (pageLive) return null
    val key = requests.next(queue.current?.song?.id, queue.items.mapTo(hashSetOf()) { it.song.id }) ?: return null
    return queue.items.firstOrNull { it.song.id == key }?.song
  }

  private fun pickSingle(key: String) {
    val song = find(key) ?: return
    val track = MediaHub.pickTrack(key)
    if (pageLive) {
      page?.command(JSONObject().put("type", "pickSong").put("id", key).put("track", track))
      return
    }
    val current = queue.current?.takeIf {
      playWhenReady && !ended && !queue.staged && !CarQueue.collectionScoped(it.mediaId)
    }
    val after = requests.after(current?.song?.id, key, queue.items.mapTo(hashSetOf()) { it.song.id })
    if (after == key) return
    val rows = queue.items.filterNot { it.song.id == key || it.mediaId.startsWith("radio/") }.toMutableList()
    val index = if (after == null) 0 else rows.indexOfFirst { it.song.id == after } + 1
    rows.add(index, Entry(song))
    queue.set(rows, if (current == null) 0 else rows.indexOf(current))
    MediaHub.rememberQueueFound(listOf(song))
    MediaHub.carPanel("queue-pick", key, after, track)
    nativeChange()
    if (current == null) loadCurrent(0, chosen = true)
    else {
      prepareNext()
      invalidateState()
      emitSoon()
    }
  }

  override fun handleSetMediaItems(mediaItems: MutableList<MediaItem>, startIndex: Int, startPositionMs: Long): ListenableFuture<*> {
    val start = if (startIndex == C.INDEX_UNSET) 0 else startIndex.coerceIn(0, (mediaItems.size - 1).coerceAtLeast(0))
    val chosen = mediaItems.getOrNull(start)?.mediaId
    if (chosen == REFILL_ID) { skip(forward = true); return Futures.immediateVoidFuture() }
    // CAR-CONTROLS-001: a pick in the car's playlist picker hands back the queue as it is. The song
    // stays loaded where it is (Media3 then only resumes it); the page would restart it and drop a
    // repeat count, so it is not asked.
    if (chosen != null && chosen == queue.current?.mediaId && mediaItems[start].requestMetadata.extras?.getBoolean(KEEP_PLAYING) == true) return Futures.immediateVoidFuture()
    // Radio is native even with a live page: never send station ids through music lookup/playId.
    if (chosen != null && RadioCatalog.stationId(chosen) != null) return RadioCatalog.play(context, chosen)
    // CAR-RADIO-TO-QUEUE-001 (owner, 2026-11-22): "on android auto playing radio and switching to now playing queue just
    // takes the user back to the radio queue". A song chosen in the car while the radio plays ends the broadcast first;
    // before, the native path loaded the song under a still-live radio session, so the car stayed on the station.
    // A playlist pick (KEEP_PLAYING) changes nothing that plays, the radio included.
    if (chosen != null && mediaItems[start].requestMetadata.extras?.getBoolean(KEEP_PLAYING) != true) leaveRadio()
    if (chosen != null && chosen.startsWith(CarPanel.PICK)) {
      pickSingle(chosen.removePrefix(CarPanel.PICK))
      return Futures.immediateVoidFuture()
    }
    requests.clear()
    if (pageLive && chosen != null) {
      // The page knows the playlist context, the shuffle round and how to fetch a song it lacks.
      page?.command(JSONObject().put("type", "playId").put("id", chosen))
      return Futures.immediateVoidFuture()
    }
    // CAR-PICK-IN-PLACE-001: a row of the queue tapped in the car selects that song where it is; the queue, its
    // played songs and its round are untouched. Only a list with a song the queue lacks replaces the queue.
    val inPlace = CarQueue.pickInPlace(chosen, queue.items.map { it.mediaId }, mediaItems.map { it.mediaId })
    if (inPlace != null) {
      queue.select(inPlace)
      nativeChange()
      loadCurrent(if (startPositionMs == C.TIME_UNSET) 0 else startPositionMs, chosen = true)
      return Futures.immediateVoidFuture()
    }
    val entries = mediaItems.mapNotNull { item -> find(item.mediaId)?.let { Entry(it, item.mediaId) } }
    // A chosen song the library cannot resolve must not make the first row play in its place.
    if (chosen != null && entries.none { it.mediaId == chosen }) {
      Log.w(TAG, "car chose ${chosen.take(60)}, which is not a song this phone knows; nothing changed")
      return Futures.immediateVoidFuture()
    }
    queue.set(entries, entries.indexOfFirst { it.mediaId == chosen }.coerceAtLeast(0))
    nativeChange()
    loadCurrent(if (startPositionMs == C.TIME_UNSET) 0 else startPositionMs, chosen = true)
    return Futures.immediateVoidFuture()
  }

  override fun handleAddMediaItems(index: Int, mediaItems: MutableList<MediaItem>): ListenableFuture<*> {
    val add = mediaItems.mapNotNull { item -> find(item.mediaId)?.let { Entry(it, item.mediaId) } }
    if (add.isEmpty()) return Futures.immediateVoidFuture()
    val keep = queue.current?.mediaId
    val next = queue.items.toMutableList().apply { addAll(index.coerceIn(0, size), add) }
    queue.set(next, next.indexOfFirst { it.mediaId == keep }.coerceAtLeast(0))
    if (keep == null) loadCurrent(0, chosen = true) else if (!answerOwed()) prepareNext()
    return Futures.immediateVoidFuture()
  }

  /**
   * CAR-SIMILAR-001: songs the car's Find similar added go to the end of the queue, after the song
   * playing, which carries on. A live page owns the queue and sends its own list, so nothing here.
   */
  fun appendFound(songs: List<MediaHub.Song>): Int {
    // CAR-SKIP-003: a press the page did not answer became the queue's own (it owes a Next), so the songs found for it
    // must reach the queue even with the page live — otherwise that press is dropped after all.
    if (pageLive && owedNextFrom == null) return 0
    // AA-TOPUP-FETCH-001: known to the hub, so the files the service downloads for them reach this queue.
    MediaHub.rememberQueueFound(songs)
    val have = queue.items.mapTo(HashSet()) { it.song.id }
    val add = songs.filter { have.add(it.id) }.map { Entry(MediaHub.sourced(it)) }
    if (add.isEmpty()) return 0
    // A refill after an idle clear is still unplayed. Keep the first song eligible
    // as later batches arrive, just as the phone's first library push does.
    if (queue.items.isEmpty() || queue.staged) {
      if (queue.shuffle) queue.stageLinked(queue.items + add) else queue.stage(queue.items + add)
    }
    else queue.insertSpaced(add)
    nativeChange()
    // AA-NEXT-DRY-001: a Next press (or a song's end) that found nothing is answered by the first new song.
    if (answerOwed()) return add.size
    prepareNext()
    invalidateState(); emitSoon()
    return add.size
  }

  /**
   * CAR-MOOD-001: the song playing and the songs the listening mood may re-arrange, or null. Only with
   * the phone app closed (a live page arranges its own queue, MOOD-QUEUE-001) and never on the radio.
   * In order: Discover queue songs after the current one. Shuffle: the rest of this round, any list.
   */
  fun moodCandidates(): Pair<String?, List<String>>? {
    if (pageLive || radioLive) return null
    val ids = if (queue.shuffle) queue.roundAhead().filterNot { it.startsWith("radio") }
      else com.nowplaying.discovery.CarMood.movable(queue.items.map { it.mediaId }, queue.index, shuffle = false)
    return if (ids.size < 2) null else queue.current?.mediaId to ids
  }

  /** CAR-MOOD-001: play the movable songs in [order] (media ids). True when the queue changed. */
  fun applyMood(order: List<String>): Boolean {
    if (pageLive || radioLive) return false
    val changed = if (queue.shuffle) queue.arrangeRound(order) else {
      val ids = queue.items.map { it.mediaId }
      val next = com.nowplaying.discovery.CarMood.apply(ids, queue.index, false, order) ?: return false
      val pool = queue.items.groupBy { it.mediaId }.mapValues { ArrayDeque(it.value) }
      queue.set(next.map { pool.getValue(it).removeFirst() }, queue.index)
      true
    }
    if (!changed) return false
    nativeChange()
    prepareNext()
    invalidateState(); emitSoon()
    return true
  }

  /** A car/controller may clear or remove queue entries between playback requests. Advertising
   * CHANGE_MEDIA_ITEMS without this handler crashed the entire media service on a non-empty clear. */
  override fun handleRemoveMediaItems(fromIndex: Int, toIndex: Int): ListenableFuture<*> {
    val current = queue.current
    // Controller indices refer to the published timeline, which hides played
    // rows and can have a final refill action. Clearing still clears the lot.
    val shown = shownOrder()
    val clear = fromIndex == 0 && toIndex >= shown.size + (if (canOfferRefill(shown)) 1 else 0)
    val removed = shown.filterIndexed { i, _ -> i in fromIndex until toIndex }.toSet()
    if (!clear && removed.isEmpty()) return Futures.immediateVoidFuture()
    val next = if (clear) emptyList() else queue.items.filterIndexed { i, _ -> i !in removed }
    val keptAt = next.indexOfFirst { it.mediaId == current?.mediaId }
    if (keptAt < 0 && next.isNotEmpty() && queue.shuffle) {
      val resume = playWhenReady
      stageReplacement(next)
      nativeChange()
      if (resume) changePlayWhenReady(true) else { invalidateState(); emit(null) }
      return Futures.immediateVoidFuture()
    }
    queue.set(next, if (keptAt >= 0) keptAt else fromIndex.coerceAtMost((next.size - 1).coerceAtLeast(0)))
    cue = null
    cueFor = null
    preparedNextKey = null
    engine.setNext(null, null)
    nativeChange()
    if (next.isEmpty()) {
      tookControl()
      detachedKey = null
      linkedStop?.invoke()
      ++loadGeneration // a decoder/stream lookup in flight must not resurrect the old song
      restored = false
      waitingFor = null
      loadedKey = null
      streamingKey = null
      pendingStartMs = 0
      ended = false
      error = null
      changePlayWhenReady(false)
    } else if (keptAt < 0) {
      loadCurrent(0, chosen = true)
    } else {
      prepareNext()
    }
    invalidateState()
    emit(null)
    return Futures.immediateVoidFuture()
  }

  /**
   * CAR-WARM-001 (owner, 2026-12-06): "when android auto opens jplay the app should silently open on my phone in the
   * background so it can start loading tracks". A car connecting is a listener about to press play, so the restored
   * current song is opened now — decoded, streamed or downloaded, still paused, exactly what the first press would do
   * (and the follower is prepared behind it, as always). True when the queue is open or opening; false while there is
   * nothing restored yet to open, so the caller knows to ask again once the restore has landed.
   */
  fun warmRestored(): Boolean {
    if (queue.current == null) return false
    if (restored) loadCurrent(pendingStartMs, chosen = true)
    return true
  }

  override fun handlePrepare(): ListenableFuture<*> {
    if (restored) loadCurrent(pendingStartMs, chosen = true)
    else if (error != null) { error = null; loadCurrent(0, chosen = true) }
    return Futures.immediateVoidFuture()
  }

  /**
   * START-PAUSED-001 (owner, 2026-12-06: "Unless actively playing music already the app should start with music
   * paused"). A playback-resumption answer on a cold start shows the queue at its song but must not start sound:
   * the play Media3 sends right behind that answer is consumed here, once. The listener's own next press is an
   * ordinary play and starts at once (CAR-WARM-001 has the file open already). Any pause clears the hold.
   */
  private var holdResumptionPlay = false
  fun holdNextResumptionPlay() { holdResumptionPlay = true }

  override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
    if (playWhenReady && holdResumptionPlay) {
      holdResumptionPlay = false
      Log.i(TAG, "resumption play held: a cold start opens the song paused (START-PAUSED-001)")
      // The song still opens (paused) so the first real press answers at once.
      if (restored) loadCurrent(pendingStartMs, chosen = true)
      invalidateState()
      emit(null)
      return Futures.immediateVoidFuture()
    }
    if (!playWhenReady) holdResumptionPlay = false
    // Media3 can still send Play after an empty car resumption fails. There
    // is nothing to resume, so don't take audio focus from a sounding session.
    if (playWhenReady && !radioLive && !pageLive && queue.items.isEmpty()) return Futures.immediateVoidFuture()
    changePlayWhenReady(playWhenReady)
    return Futures.immediateVoidFuture()
  }

  override fun handleStop(): ListenableFuture<*> {
    pageTransport.clear()
    if (!radioLive) { tookControl(); linkedStop?.invoke() }
    changePlayWhenReady(false)
    return Futures.immediateVoidFuture()
  }

  /**
   * RADIO-001: live radio keeps Previous/Next, which SWITCH STATIONS in the station list the
   * listener is browsing (owner: "skipping back and forth should let you skip and progress
   * stations"). Seeking forward inside the broadcast stays impossible; rewinding into the retained
   * five minutes is the separate Rewind control. Repeat means nothing for a broadcast; shuffle
   * stays and makes Previous/Next tune a RANDOM other station of the list (RADIO-SHUFFLE-001).
   */
  private fun radioCommands(): Player.Commands {
    val station = com.nowplaying.discovery.RadioNative.session?.station
    val builder = COMMANDS.buildUpon().removeAll(Player.COMMAND_SEEK_FORWARD, Player.COMMAND_SET_REPEAT_MODE)
    if (station == null || !RadioCatalog.canSkip(station, com.nowplaying.discovery.RadioNative.shuffle)) {
      builder.removeAll(Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
    }
    return builder.build()
  }

  /** SHUFFLE-STAY-001: the index the controller guessed for its last seek (diagnostics only). */
  @Volatile private var lastSeekIndex = -1
  override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
    if (radioLive) {
      when (seekCommand) {
        Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> return RadioCatalog.skip(context, 1)
        Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> return RadioCatalog.skip(context, -1)
        Player.COMMAND_SEEK_BACK -> pageSeek((engine.snapshot.positionFrames * 1000 / SAMPLE_RATE - 15000).coerceAtLeast(0))
        // The car's bar shows the item's own time: a drag lands that far into the item on the ring.
        Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM -> radioStartMs?.let { pageSeek((it + positionMs).coerceAtLeast(0)) }
      }
      return Futures.immediateVoidFuture()
    }
    lastSeekIndex = mediaItemIndex
    when (seekCommand) {
      Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> skip(forward = true)
      Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> {
        // As every player does: a few seconds in, Previous restarts the song.
        val at = positionMs(engine.snapshot)
        if (seekCommand == Player.COMMAND_SEEK_TO_PREVIOUS && previousPress.restart(queue.current?.song?.id, at)) pageSeek(0)
        else skip(forward = false)
      }
      Player.COMMAND_SEEK_TO_MEDIA_ITEM -> {
        // CAR-SKIP-002: the controller names a row of the order this session published, which under
        // shuffle is the round's play order, so it is mapped back to the song's place in the queue.
        val shown = shownOrder()
        if (mediaItemIndex == shown.size && canOfferRefill(shown)) {
          skip(forward = true)
          return Futures.immediateVoidFuture()
        }
        val at = shown.getOrNull(mediaItemIndex) ?: return Futures.immediateVoidFuture()
        val entry = queue.items.getOrNull(at)
        if (entry != null && pageLive) page?.command(JSONObject().put("type", "playId").put("id", entry.mediaId))
        else if (queue.select(at)) { nativeChange(); loadCurrent(positionMs.coerceAtLeast(0), chosen = true) }
      }
      else -> pageSeek(positionMs)
    }
    return Futures.immediateVoidFuture()
  }

  override fun handleSetRepeatMode(repeatMode: Int): ListenableFuture<*> {
    val mode = when (repeatMode) { Player.REPEAT_MODE_ONE, Player.REPEAT_MODE_ALL -> 1; else -> 0 }
    // The platform has no "N more times": a counted replay shows there as off, and a controller
    // that merely re-sends off must not cancel the count the listener asked for.
    if (mode == 0 && (queue.repeat == PlayQueue.Repeat.ONCE || queue.repeat == PlayQueue.Repeat.TWICE)) return Futures.immediateVoidFuture()
    applyRepeat(mode)
    return Futures.immediateVoidFuture()
  }

  fun reshuffle(fromCar: Boolean) {
    if (radioLive) return
    queue.reshuffle()
    if (pageLive) {
      if (fromCar) page?.command(JSONObject().put("type", "reshuffle"))
    } else {
      cue = null
      cueFor = null
      prepareNext()
      if (fromCar) publishCarShuffle()
    }
    invalidateState()
    emitSoon()
  }

  override fun handleSetShuffleModeEnabled(shuffleModeEnabled: Boolean): ListenableFuture<*> {
    if (radioLive) {
      // RADIO-SHUFFLE-001: while radio is live the car's shuffle makes skips tune a random other
      // station; it never touches the song queue's round, and the session's flag mirrors it.
      com.nowplaying.discovery.RadioNative.shuffle = shuffleModeEnabled
      invalidateState()
      return Futures.immediateVoidFuture()
    }
    queue.shuffle = shuffleModeEnabled
    if (pageLive) page?.command(JSONObject().put("type", "shuffle").put("on", shuffleModeEnabled))
    else { preparedNextKey = null; prepareNext(); publishCarShuffle() }
    invalidateState()
    return Futures.immediateVoidFuture()
  }

  override fun handleRelease(): ListenableFuture<*> {
    loadGeneration++
    stopLanded()
    main.removeCallbacksAndMessages(null)
    primingStream?.close(); primingStream = null
    holdWake(false)
    abandonFocus()
    engine.close()
    pageTransport.clear()
    opener.shutdownNow()
    cancelHead()
    preparer.shutdownNow()
    streamer.shutdownNow()
    hubOpens.shutdownNow()
    analyst.shutdownNow()
    return Futures.immediateVoidFuture()
  }

  /* -------------------------------------------------------------- transport */

  private fun changePlayWhenReady(play: Boolean, focusInterruption: Boolean = false) {
    if (play && !playWhenReady && !focusInterruption) tookControl()
    // FOCUS-USER-001: a user's pause/stop/play is newer than the focus interruption and must win on gain.
    if (!focusInterruption) focusResume.userTransport()
    // AA-NEXT-DRY-001: a pause cancels a Next that was waiting for songs; nothing starts on its own later.
    if (!play) owedNextFrom = null
    if (play && !requestFocus()) return
    // Car, lock-screen, focus and noisy-device controls share the phone radio pause state.
    // SESSION-PLAYED-001: audio stopped longer than the session window ends the session; playing again starts a new one.
    if (!play) { if (idleSince == 0L) idleSince = System.currentTimeMillis() } // a repeated pause keeps the first stop time
    else {
      if (!playWhenReady && !radioLive && NativeStateCodec.resumeExpired(idleSince,System.currentTimeMillis(),HubLink.automatic(context))) {
        pendingStartMs=0
        if (!restored && loadedKey!=null) engine.seekTo(0)
      }
      if (NativeStateCodec.isNewSession(idleSince, System.currentTimeMillis()) && ListeningIdle.queueAutoClear(context)) queue.newSession()
      idleSince = 0L
    }
    if (radioLive) com.nowplaying.discovery.RadioNative.session?.paused = !play
    playWhenReady = play
    if (play) {
      // A first library push selects row zero without a pageLoad. The page can
      // now send just Play, but there is no decoder to resume yet. Keep any
      // pending open or progressive transfer alive across pause/resume.
      val unopened = !radioLive && queue.current != null && loadedKey == null &&
        openingGeneration != loadGeneration && waitingFor == null
      when {
        !radioLive && (queue.shuffle || queue.playsOnce) && !queue.repeatsSong &&
          (ended || (queue.staged && queue.current?.let { queue.alreadyPlayed(it.song.id) } == true)) -> {
          // A generic Play resumes an exhausted shuffle by waiting for new
          // music. A direct song choice still goes through select/pageLoad.
          requestFresh()
          if (!answerOwed()) { invalidateState(); emit(null); return }
        }
        restored -> loadCurrent(pendingStartMs, chosen = true)
        ended -> { ended = false; if (queue.current != null) loadCurrent(0, chosen = true) }
        unopened -> loadCurrent(pendingStartMs, chosen = true)
        else -> engine.play()
      }
    } else engine.pause()
    holdWake(play)
    invalidateState()
    emit(null)
  }

  private val previousPress = PreviousPress()
  private val pageTransport = PageTransport(
    later = { delay, run -> main.postDelayed(Runnable(run), delay); Unit },
    pageLive = { pageLive },
    cuedNext = { preparedNextKey != null && preparedNextKey == currentCue()?.id },
    // AA-SHUFFLE-NO-REPEAT-001: the press token goes with the command; the page's load that answers it echoes it.
    send = { forward -> page?.command(JSONObject().put("type", if (forward) "next" else "prev").also { c -> pageTransportRef?.activePress?.let { c.put("press", it) } }) },
    fallback = { forward -> queueSkip(forward) },
  )

  private val pageTransportRef: PageTransport? get() = pageTransport

  /** Serialize page choices; every unanswered press, not only the last one, gets its own fallback. */
  private fun skip(forward: Boolean) = pageTransport.press(forward)

  /** The queue's own answer to a Next/Previous press. */
  private fun queueSkip(forward: Boolean) {
    val from = queue.current?.song?.id
    val heard = heardNow()
    val requested = if (forward) requestedSong() else null
    val cued = if (forward) requested ?: currentCue() else null
    var moved = when {
      cued != null -> moveTo(cued)
      forward -> queue.advance(pressed = true) != null
      else -> queue.previous() != null
    }
    // AA-NEXT-DRY-001: with every downloaded song of the round played, Next streams an unheard one still downloading.
    val fetching = !moved && forward && queue.advanceFetchable(::canFetch) != null
    if (fetching) moved = true
    if (!moved) {
      // SHUFFLE-STAY-001: say why a press found nothing, so a stalled car Next can be told from a missing file.
      if (forward) Log.i(TAG, "next: nothing to follow ${from?.take(60)} at ${queue.index} (shuffle=${queue.shuffle}, playsOnce=${queue.playsOnce}, repeat=${queue.repeat}) " +
        queue.stallSummary())
      // AA-NEXT-DRY-001: nothing unheard is left at all. Find more for the listening mood; the first found song is
      // this press's answer (appendFound moves on to it), so Next is never silently dead.
      if (forward) requestFresh()
      if (!forward) pageSeek(0)
      return
    }
    // SHUFFLE-STAY-001: each press, from and to, so a controller's guessed index can be told from the engine's move.
    Log.i(TAG, "${if (forward) "next" else "prev"}: ${from?.take(60)} -> ${queue.current?.song?.id?.take(60)} at ${queue.index} (shuffle=${queue.shuffle}, mediaIndex=$lastSeekIndex)")
    nativeChange()
    log(if (forward) "next" else "prev", heard)
    loadCurrent(0, chosen = fetching || requested != null, automatic = forward && requested == null)
  }

  /**
   * AA-NEXT-DRY-001 / AA-TOPUP-FETCH-001: answer the press still owed (the queue had nothing unplayed) with the first
   * song that can now be had. Called when songs are appended and again when their files arrive, because found songs
   * are usually not on the phone yet when they join the queue. True when it moved on.
   */
  private fun answerOwed(): Boolean {
    val owed = owedNextFrom ?: return false
    val current = queue.current ?: return false
    if (radioLive || (!queue.staged && current.song.id != owed)) return false
    // stageLinked already put the first new song under the cursor.
    val stagedFresh = queue.staged && current.song.id != owed && !queue.alreadyPlayed(current.song.id) && canFetch(current)
    if (stagedFresh) queue.select(queue.index)
    else if (queue.advance(pressed = true) == null && queue.advanceFetchable(::canFetch) == null) return false
    Log.i(TAG, "next (owed): ${owed.take(60)} -> ${queue.current?.song?.id?.take(60)} at ${queue.index}")
    owedNextFrom = null
    nativeChange()
    loadCurrent(0, chosen = true)
    holdWake(playWhenReady)
    invalidateState(); emitSoon()
    return true
  }

  /** AA-NEXT-DRY-001: a song can still be had (streamed while its file downloads), not only one already on the phone. */
  private fun canFetch(e: Entry): Boolean = e.song.source != null || hubSource(e.song.id) != null

  /**
   * AA-NEXT-DRY-001: the song a Next press (or a song's end) found nothing after. When songs are appended while it is
   * still the song current, the queue moves on to them. Cleared by any other change of song.
   */
  private var owedNextFrom: String? = null
  private var retryFreshAt = 0L
  private fun waitingForFresh() = owedNextFrom != null && owedNextFrom == queue.current?.song?.id
  private fun requestFresh() {
    val from = queue.current?.song?.id ?: return
    val now = SystemClock.elapsedRealtime()
    if (owedNextFrom == from && now < retryFreshAt) return
    owedNextFrom = from
    retryFreshAt = now + 60_000L
    onQueueDry?.invoke()
  }
  /** AA-NEXT-DRY-001: the queue has nothing unheard left; the service starts a mood top-up. Main thread. */
  var onQueueDry: (() -> Unit)? = null

  /**
   * CAR-X-001 (owner, 2026-11-24: "ensure the X button works on android auto"): the car's X took song [id] out while it
   * plays. With the phone page in charge the page drops it and plays the next one; otherwise the queue does
   * ([PlayQueue.leave], skipping songs [avoid] turns down). Media3's own Next was not enough: it does nothing for the
   * last song of the list, under shuffle too. Returns false when nothing can follow: the song is paused instead.
   */
  fun leaveSong(id: String, avoid: (MediaHub.Song) -> Boolean): Boolean {
    val cur = queue.current ?: return false
    if (cur.song.id != id && cur.mediaId != id) return false
    if (pageLive) { page?.command(JSONObject().put("type", "leave").put("id", cur.song.id)); Log.i(TAG, "leave ${id.take(60)}: page"); return true }
    val heard = heardNow()
    val size = queue.items.size
    if (queue.leave(cur.mediaId, avoid = { avoid(it.song) }, canFetch = ::canFetch) == null) {
      Log.i(TAG, "leave ${id.take(60)}: nothing to follow in $size (heard ${queue.items.count { it.song.heard }}, ready ${queue.items.count { it.song.ready }}, playsOnce=${queue.playsOnce}, shuffle=${queue.shuffle}) " +
        queue.items.joinToString { "${it.song.id.take(24)}[avoid=${avoid(it.song)},ready=${it.song.ready},src=${it.song.source != null},pageHeard=${it.song.heard}]" })
      changePlayWhenReady(false)
      if (queue.shuffle || queue.playsOnce) requestFresh()
      return false
    }
    Log.i(TAG, "leave ${id.take(60)}: now ${queue.current?.song?.id?.take(60)} (ready=${queue.current?.song?.ready})")
    cue = null
    cueFor = null
    nativeChange()
    log("next", heard)
    loadCurrent(0, chosen = queue.current?.song?.ready != true) // a song still to fetch waits for its file
    return true
  }

  /** Tests only: start the next test from an empty queue (CAR-X-001 tests take songs out of it). */
  internal fun forgetQueueForTests() { queue.set(emptyList(), -1); invalidateState() }

  /** Make [song] current: in the queue if it is there, appended otherwise (a cue from outside the list). */
  private fun moveTo(song: MediaHub.Song): Boolean {
    if (queue.selectIdentity(song.id)) return true
    queue.set(queue.items + Entry(song), queue.items.size)
    return true
  }

  private fun applyRepeat(mode: Int, fromPage: Boolean = false) {
    repeatFromPage = fromPage
    try {
      queue.repeat = when (mode) { 1 -> PlayQueue.Repeat.ONE; 3 -> PlayQueue.Repeat.ONCE; 4 -> PlayQueue.Repeat.TWICE; else -> PlayQueue.Repeat.OFF }
    } finally { repeatFromPage = false }
    engine.setRepeatOne(queue.repeatsSong)
    preparedNextKey = null
    prepareNext()
    invalidateState()
  }

  /**
   * REPEAT-COUNT-001: every change of the queue's repeat lands here, whoever made it. The engine
   * follows at once (a count dropped by Next must not loop the next song). A change the page did
   * not make is owed to the page, and both it and the car's button are told once the queue has
   * finished whatever it was doing.
   */
  private fun queueRepeatChanged() {
    engine.setRepeatOne(queue.repeatsSong)
    if (!repeatFromPage) repeatSync.serviceSet(repeatMode())
    val tellPage = !repeatFromPage
    main.post {
      if (tellPage && repeatSync.owed == repeatMode() && pageLive) page?.command(JSONObject().put("type", "repeat").put("mode", repeatMode()))
      onRepeatSelectionChanged?.invoke()
      invalidateState()
    }
  }

  /* -------------------------------------------------------------- loading */

  private fun replaceCurrent(e: Entry) {
    val items = queue.items.toMutableList()
    if (queue.index in items.indices) { items[queue.index] = e; queue.set(items, queue.index) }
  }

  /**
   * Open the current song (off the main thread) and hand it to the engine. [chosen]: the listener
   * picked this song, so if its file is not here yet it waits; otherwise it is skipped.
   */
  private fun loadCurrent(startMs: Long, chosen: Boolean, automatic: Boolean = !chosen) {
    if (playWhenReady && !radioLive) tookControl()
    if (queue.staged) queue.select(queue.index)
    if (queue.current?.song?.id != owedNextFrom) owedNextFrom = null
    val entry = queue.current ?: run { invalidateState(); emit(null); return }
    val song = entry.song
    val origin = preparedOrigin
    val linked = hubSource(song.id)
    val reuse = startMs == 0L && song.id == preparedNextKey && preparedSource != null &&
      if (origin == Origin.HUB) linked != null && linked == preparedLinked
      else song.deckSource(linked) == preparedSource
    val replacingWait = waitingFor != null && engine.snapshot.playing
    val gen = ++loadGeneration
    primingStream?.close()
    primingStream = null
    val prepared = preparedDecoder
    preparedDecoder = null
    selectedHubAttempt = null
    openingGeneration = gen
    previousPress.clear()
    waitingSource = song.source
    automaticWait = automatic
    restored = false
    loadedKey = null
    waitingFor = null
    streamingKey = null
    preparedNextKey = null
    pendingStartMs = startMs
    ended = false
    error = null
    sourceFailures.clear()
    if (cueFor != song.id) { cue = null; cueFor = null }
    // Submit transport work before media-session updates and JSON delivery.
    val back = if (startMs == 0L) engine.takePrevious(song.id, song.source) else null
    if (back != null) {
      openingGeneration = -1
      loadedKey = song.id
      engine.load(song.id, back, play = playWhenReady, localSource = song.source)
      Log.i(TAG, "playing previous deck")
      prepareNext()
    } else if (reuse) {
      // Only file decks have a localSource. Network decoders stay on the audio thread,
      // and must never enter the previous-file cache when the listener skips again.
      whenPrimed(prepared, gen) {
        engine.playPrepared(song.id, playWhenReady, song.source.takeIf { origin == Origin.FILE },
          stillSelected = { gen == loadGeneration }) { ok ->
          main.post {
            if (gen != loadGeneration) return@post
            if (!ok) { openSelected(song, gen, chosen, replacingWait); return@post }
            openingGeneration = -1
            loadedKey = song.id
            markOrigin(song.id, origin)
            Log.i(TAG, "playing prepared deck")
            invalidateState()
            prepareNext()
            if (!playWhenReady || origin != Origin.FILE) emitSoon()
          }
        }
      }
    } else openSelected(song, gen, chosen, replacingWait)
    invalidateState()
    emit(null)
  }

  private fun openSelected(song: MediaHub.Song, gen: Int, chosen: Boolean, replacingWait: Boolean) {
    engine.setNext(null, null)
    val requestedAt = SystemClock.elapsedRealtime()
    opener.execute {
      if (gen != loadGeneration) return@execute
      val openingAt = SystemClock.elapsedRealtime()
      val source = runCatching { resolveLocal(song)?.let { DecodedSource(context, it) } }
        .onFailure { Log.w(TAG, "could not open ${song.id}", it) }
        .getOrNull()
      main.post {
        if (gen != loadGeneration) { source?.close(); return@post }
        openingGeneration = -1
        if (source == null) {
          // Shuffle can select a stream once local files run out. Open that selection before advancing again.
          if (chosen || queue.orderedDiscover || Streams.streamable(song.source) || hubSource(song.id) != null) {
            waitingFor = song.id
            Log.i(TAG, "waiting for the file of ${song.id.take(60)} (link=${song.source != null})")
            watchForFile()
            val selected = queue.current?.song?.takeIf { it.id == song.id } ?: song
            // Car browse rows often carry only a track key. A cache match is
            // streamable immediately, without claiming the phone has a copy.
            val latest = selected.withLinkedSource()
            waitingSource = latest.source
            // Don't open every cold network decoder during a burst. Queue movement,
            // prepared decks, files and warm Docker prefixes remain immediate.
            val link = latest.source
            if (replacingWait && link != null && !hubWarm(link)) {
              main.postDelayed({
                if (gen == loadGeneration && waitingFor == song.id && waitingSource == link)
                  playFromSource(latest, gen)
              }, 55L)
            } else playFromSource(latest, gen)
            invalidateState()
            emit(null)
            return@post
          }
          // Reached by advancing and not on the phone: skip it, as the page does. Automatic, so it never opens a new round.
          if (queue.advance(pressed = false) != null && queue.current?.song?.id != song.id) {
            Log.i(TAG, "not on the phone, skipped: ${song.id.take(60)} -> ${queue.current?.song?.id?.take(60)} at ${queue.index}")
            nativeChange(); loadCurrent(0, chosen = false)
          }
          else {
            error = PlaybackException("“${song.title}” is not on this phone yet", null, PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND)
            invalidateState()
            emit(null)
          }
          return@post
        }
        openingGeneration = gen
        whenPrimed(source, gen, owned = true) {
          openingGeneration = -1
          val seekMs = pendingStartMs
          Log.i(TAG, "opened ${song.id} at $seekMs ms; queueMs=${openingAt - requestedAt} openMs=${SystemClock.elapsedRealtime() - openingAt} totalMs=${SystemClock.elapsedRealtime() - requestedAt}")
          engine.load(song.id, source, seekMs * SAMPLE_RATE / 1000, play = playWhenReady, localSource = song.source)
          loadedKey = song.id
          invalidateState()
          prepareNext()
          emitSoon()
        }
      }
    }
  }

  /**
   * STREAM-DL-001. While the chosen song's file downloads, play it from its source through the same
   * decoder, EQ and mixer. Whichever is playable first wins: a file that lands before the stream
   * opens is played instead ([waitingFor] is cleared then), and once the stream plays it plays to
   * the end of the song, because moving to the file would restart it. A stream that cannot be had
   * leaves the song waiting for its file, as before.
   */
  private fun MediaHub.Song.withLinkedSource(): MediaHub.Song {
    val match = hubSource(id) ?: return this
    return if (source == match) this else copy(source = match)
  }

  private data class Head(val url: String, val data: ProgressiveAudio, val hosted: Boolean)
  private class Opening(val url: String) {
    val result = CompletableFuture<Head?>()
    fun discard() {
      // If a reader is already opening the prefix, it owns closing it on completion.
      result.thenAccept { it?.data?.close() }
      result.complete(null)
    }
  }
  private var opening: Opening? = null
  private val expireHead = Runnable { cancelHead() }

  internal fun cancelHead() {
    main.removeCallbacks(expireHead)
    opening?.discard()
    opening = null
  }

  // Exactly one owner for the idle prefix. A tap during the network read takes
  // the same future instead of cancelling it and starting a second request.
  internal fun warmHead(url: String) {
    if (!hostedFallback || !HostedYouTube.accepts(url) ||
        opening?.let { streamIdentity(it.url) == streamIdentity(url) } == true ||
        loadedKey != null || waitingFor != null || radioLive || preparer.isShutdown) return
    cancelHead()
    val job = Opening(url)
    opening = job
    main.postDelayed(expireHead, 90000)
    preparer.execute {
      val first = runCatching {
        if (job.result.isDone || com.nowplaying.discovery.Downloads.localFile(context,url) != null)
          return@runCatching null
        // A synced queue can be ready before the first selection. Prime the
        // authenticated range cache instead of running the phone extractor.
        if (HubLink.canStreamInstead(url)) {
          HubLink.warm(context, url)
          return@runCatching null
        }
        if (!HubLink.automatic(context) && Streams.preferCatalog(url)) {
          val first = runCatching { HostedYouTube.stream(url, firstChoice = true) { null } }.getOrNull()
          if (first != null) {
            first.retainPrefix()
            return@runCatching Head(url, first, true)
          }
        }
        val outcome = Streams.resolveResult(url)
        if (job.result.isDone || outcome is StreamResult.Failed && outcome.reason == FailReason.AGE_VERIFICATION)
          return@runCatching null
        val data = (if (outcome is StreamResult.Ok) ProgressiveAudio.open(outcome.stream) { null }
                    else HostedYouTube.stream(url) { null }) ?: return@runCatching null
        data.retainPrefix()
        Head(url,data,outcome is StreamResult.Failed)
      }.getOrNull()
      if (!job.result.complete(first)) first?.data?.close()
      else if (first != null) Log.i(TAG,"queue head ready hosted=" + first.hosted)
    }
  }

  private fun hostedSource(song: MediaHub.Song, firstChoice: Boolean = false): PcmSource? {
    if (!hostedFallback) return null
    val url = song.source ?: return null
    return runCatching {
      val data = HostedYouTube.stream(url, firstChoice) {
        resolve(song)?.takeIf { it.scheme == "file" }?.path?.let { java.io.File(it) }
      } ?: return null
      try { DecodedSource(context, Uri.parse(url), data = data) }
      catch (e: Exception) { data.close(); throw e }
    }.onFailure { Log.w(TAG, "hosted audio unavailable: " + it.javaClass.simpleName) }.getOrNull()
  }

  private fun recoverStream(song: MediaHub.Song, gen: Int) {
    if (gen == loadGeneration && waitingFor == song.id)
      startStream(song, gen, hostedSource(song), hosted = true)
  }

  // Queue metadata can still contain the original provider URL while the
  // completed file was saved against the confirmed alias (or just a key).
  private fun resolveLocal(song: MediaHub.Song): Uri? {
    resolve(song)?.let { return it }
    val match = hubSource(song.id)?.takeIf { it != song.source } ?: return null
    return resolve(song.copy(source = match))
  }

  private fun localFile(song: MediaHub.Song) =
    runCatching { resolveLocal(song)?.takeIf { it.scheme == "file" }?.path?.let { java.io.File(it) } }.getOrNull()

  /** Returns true when playback was handed off or this selection was superseded. */
  private fun openHubStream(song: MediaHub.Song, gen: Int): Boolean {
    val open = hubStream ?: return false
    val url = song.source ?: return false
    if (gen != loadGeneration || waitingFor != song.id) return true
    val source = runCatching { open(url) { localFile(song) } }.getOrNull()
    if (source != null) {
      startStream(song, gen, source, fromHub = true)
      return true
    }
    if (gen != loadGeneration || waitingFor != song.id) return true
    if (hubSource(song.id) == url) HubLink.transfers.failed()
    return false
  }

  private fun playFromSource(song: MediaHub.Song, gen: Int, tryHub: Boolean = true) {
    if (!Streams.streamable(song.source)) return
    if (hostedFallback && song.source?.contains("youtube.com/watch?") == true) resolvingStream = gen
    val url = song.source ?: return
    val confirmed = tryHub && hubStream != null && hubSource(song.id) == url
    if (confirmed) {
      selectedHubAttempt = url to hubWarm(url)
      val priority = if (hubOpens.busy && !streamer.busy) streamer else hubOpens
      cancelHead()
      priority.execute {
        // An eviction or bad header can still require fallback. Keep slow
        // provider resolution off the worker reserved for the next warm hit.
        if (!openHubStream(song, gen)) main.post {
          if (gen == loadGeneration && waitingFor == song.id) playFromSource(song, gen, tryHub = false)
        }
      }
      return
    }
    val claimed = opening?.takeIf { job ->
      !confirmed && streamIdentity(url) == streamIdentity(job.url)
    }
    if (claimed != null) opening = null
    cancelHead()
    // Lookup and opening both stay on the stream's own thread: opening over the network takes
    // seconds, and the file opener must stay free for a download that lands first.
    streamer.execute(discard = { claimed?.discard() }) {
      if (gen != loadGeneration || waitingFor != song.id) { claimed?.discard(); return@execute }
      val first = claimed?.let { job ->
        runCatching { job.result.get(750, java.util.concurrent.TimeUnit.MILLISECONDS) }
          .onFailure { job.discard() }.getOrNull()
      }
      if (gen != loadGeneration || waitingFor != song.id) { first?.data?.close(); return@execute }
      val local = { localFile(song) }
      if (first != null) {
        first.data.attachLocal(local)
        val opened = runCatching { DecodedSource(context, Uri.parse(first.url), data = first.data) }.getOrNull()
        if (opened != null) {
          startStream(song, gen, opened, hosted = first.hosted)
          return@execute
        }
        first.data.close()
        if (gen != loadGeneration || waitingFor != song.id) return@execute
      }
      if (tryHub && openHubStream(song, gen)) return@execute
      // SC-STREAM-001: SoundCloud offers only HLS now, which the yt-dlp step below can never name (4-5 s wasted
      // per song, then the full download). Ask SoundCloud directly and decode its pieces as they arrive. A
      // failure falls through to the old path, so nothing that streamed before stops streaming.
      val openSc = scStream
      if (openSc != null && ScHls.handles(song.source)) {
        val t0 = SystemClock.elapsedRealtime()
        val opened = runCatching { openSc(url) }
          .onFailure { Log.w(TAG, "no SoundCloud stream for ${song.id.take(60)}", it) }
          .getOrNull()
        if (opened != null) {
          Log.i(TAG, "SoundCloud stream open ok in ${SystemClock.elapsedRealtime() - t0} ms")
          startStream(song, gen, opened)
          return@execute
        }
      }
      // Cold public catalog taps can go straight to the server that found the track.
      if (gen != loadGeneration || waitingFor != song.id) return@execute
      val catalogFirst = hostedFallback && streamResult == null && stream == null && !HubLink.automatic(context) &&
        Streams.preferCatalog(url)
      if (catalogFirst) {
        val opened = hostedSource(song, firstChoice = true)
        if (opened != null) {
          startStream(song, gen, opened, hosted = true)
          return@execute
        }
        if (gen != loadGeneration || waitingFor != song.id) return@execute
      }
      val outcome = runCatching {
        streamResult?.invoke(song) ?: if (stream != null) {
          stream.invoke(song)?.let { StreamResult.Ok(it) } ?: StreamResult.Failed(FailReason.OTHER)
        } else Streams.resolveResult(url)
      }.onFailure { Log.w(TAG, "no stream for ${song.id.take(60)}", it) }.getOrDefault(StreamResult.Failed(FailReason.OTHER))
      if (outcome is StreamResult.Failed) {
        // HLS-only sources can still finish downloading. Only an explicit terminal refusal swaps now.
        if (outcome.reason == FailReason.AGE_VERIFICATION) main.post {
          if (gen == loadGeneration && waitingFor == song.id && queue.current?.song?.source == song.source) {
            resolvingStream = -1
            if (sourceFailures.report(song.id, url, outcome.reason)) emit(null)
          }
        } else if (catalogFirst) startStream(song, gen, null)
        else recoverStream(song, gen)
        return@execute
      }
      val s = (outcome as StreamResult.Ok).stream
      if (gen != loadGeneration || waitingFor != song.id) return@execute
      val t0 = SystemClock.elapsedRealtime()
      val progressive = runCatching { ProgressiveAudio.open(s, local) }.getOrNull()
      if (gen != loadGeneration || waitingFor != song.id) { progressive?.close(); return@execute }
      val source = runCatching { DecodedSource(context, Uri.parse(s.url), s.headers, progressive) }
        .recoverCatching {
          if (progressive == null || gen != loadGeneration || waitingFor != song.id) throw it
          DecodedSource(context, Uri.parse(s.url), s.headers)
        }
        .onFailure { Log.w(TAG, "could not open the stream of ${song.id.take(60)}: ${it.javaClass.simpleName}") }
        .getOrNull()
      Log.i(TAG, "stream open ${if (source != null) "ok" else "failed"} in ${SystemClock.elapsedRealtime() - t0} ms progressive=${progressive != null}")
      if (source == null && !catalogFirst) recoverStream(song, gen) else startStream(song, gen, source)
    }
  }

  // Opening the container is earlier than decoding its first playable buffer.
  // Keep the current track running until the replacement can supply PCM.
  private fun whenPrimed(source: PcmSource?, gen: Int, owned: Boolean = false, commit: () -> Unit) {
    val deadline = SystemClock.elapsedRealtime() + 4000L
    fun check() {
      if (gen != loadGeneration || (owned && primingStream !== source)) {
        if (owned && primingStream === source) { primingStream = null; source?.close() }
        return
      }
      if (source != null && playWhenReady && engine.snapshot.playing && pendingStartMs == 0L &&
          !source.ready && source.error == null && !source.ended && SystemClock.elapsedRealtime() < deadline) {
        main.postDelayed(::check, 10L)
        return
      }
      if (owned) primingStream = null
      commit()
    }
    if (owned) {
      primingStream?.close()
      primingStream = source
    }
    check()
  }

  /** Play [source] (already open, or null when opening failed) for [song] if it is still the song waited for. */
  private fun startStream(song: MediaHub.Song, gen: Int, source: PcmSource?, fromHub: Boolean = false, hosted: Boolean = false) {
      main.post {
        if (gen != loadGeneration || waitingFor != song.id) { source?.close(); return@post }
        if (resolvingStream == gen) resolvingStream = -1
        if (source == null) { emit(null); return@post }
        whenPrimed(source, gen, owned = true) {
          if (waitingFor != song.id) { source.close(); return@whenPrimed }
          // An extractor can open successfully and then fail on the next range.
          // Leave the sounding deck alone while its replacement falls back.
          if (fromHub && (source.error != null || source.ended)) {
            source.close()
            HubLink.transfers.failed()
            playFromSource(song, gen, tryHub = false)
            return@whenPrimed
          }
          waitingFor = null
          main.removeCallbacks(fileWatch)
          Log.i(TAG, if (fromHub) "stream origin=docker" else if (hosted) "stream origin=hosted" else "stream origin=provider")
          engine.load(song.id, source, pendingStartMs * SAMPLE_RATE / 1000, play = playWhenReady)
          loadedKey = song.id
          markOrigin(song.id, when {
            fromHub -> Origin.HUB
            hosted -> Origin.HOSTED
            else -> Origin.PROVIDER
          })
          invalidateState()
          prepareNext()
          emitSoon()
        }
      }
  }

  // A stale cue can name a song absent from the latest queue snapshot.
  private fun alreadyHeard(song: MediaHub.Song) = (queue.shuffle || queue.playsOnce) && !queue.replaying(song.id) &&
    (song.heard || playedWindow.blocked(song.id) || queue.alreadyPlayed(song.id))

  private fun currentCue() = cue?.takeIf { candidate ->
    cueFor == queue.current?.song?.id && !alreadyHeard(candidate) &&
      (pageLive || !queue.orderedDiscover || candidate.id == queue.peekAfterEnd()?.let { queue.items[it].song.id })
  }

  /** What comes after the current song: the page's cue when it gave one, else the queue's choice. */
  private fun upcoming(): MediaHub.Song? {
    val now = queue.current?.song?.id ?: return null
    if (queue.repeatsSong) return null
    requestedSong()?.let { return it }
    if (cueFor == now && pageLive) return currentCue()
    currentCue()?.let { return it }
    if (pageLive) return null // the page has not decided yet; never guess ahead of it
    return queue.peekAfterEnd()?.let { queue.items[it].song }?.takeIf { it.id != now }
  }

  private var preparedLinked: String? = null

  /** Prepare silently even with mixing off; only decoder-end promotion changes the main song. */
  private fun prepareNext() {
    if (radioLive) return
    val row = upcoming()
    if (row == null || loadedKey == null) {
      if (preparedNextKey != null) engine.setNext(null, null)
      preparedNextKey = null
      preparedLinked = null
      return
    }
    val linked = hubSource(row.id)
    val target = row.deckSource(linked)
    val next = if (target == row.source) row else row.copy(source = target)
    // The listener can enable DJ after the next file has already opened.
    // Analysis is deduplicated and performed on the background reader.
    measureCues(next)
    queue.current?.song?.takeIf { it.id == loadedKey && streamingKey != it.id }?.let(::measureCues)
    if (next.id == preparedNextKey && next.source == preparedSource && linked == preparedLinked) return
    // Drop an obsolete cue while a replacement file opens, including a new link for the same track.
    if (preparedNextKey != null) engine.setNext(null, null)
    preparedOrigin = Origin.FILE
    preparedDecoder = null
    preparedNextKey = next.id
    preparedSource = next.source
    preparedLinked = linked
    engine.takePrevious(next.id, next.source)?.let { back ->
      preparedDecoder = back
      engine.setNext(next.id, back, next.source)
      return
    }
    val gen = loadGeneration
    val playingStream = streamingKey == loadedKey
    val warmHosted = streamingHosted && playingStream
    preparer.execute {
      if (gen != loadGeneration) return@execute
      val local = runCatching { resolveLocal(next)?.let { DecodedSource(context, it) } }.getOrNull()
      var origin = Origin.FILE
      var source: PcmSource? = local
      val link = next.source
      // A queue snapshot can still mark an evicted local alias ready. After
      // checking the actual file, use the paired copy for this exact song,
      // just as openSelected does, even when the two URLs differ.
      if (source == null && link != null && (playingStream || linked != null) && gen == loadGeneration) {
        val onDisk = { localFile(next) }
        if (linked != null && hubStream != null && hubSource(next.id) == linked) {
          origin = Origin.HUB
          source = runCatching { hubStream?.invoke(linked, onDisk) }.getOrNull()
        }
        if (source == null && playingStream && hostedFallback && HostedYouTube.accepts(link) && gen == loadGeneration) {
          if (!warmHosted) {
            val result = runCatching { streamResult?.invoke(next) ?: Streams.resolveResult(link) }.getOrNull()
            if (result is StreamResult.Ok && gen == loadGeneration) {
              origin = Origin.PROVIDER
              source = runCatching {
                val data = ProgressiveAudio.open(result.stream, onDisk) ?: return@runCatching null
                try { DecodedSource(context, Uri.parse(result.stream.url), result.stream.headers, data) }
                catch (e: Exception) { data.close(); throw e }
              }.getOrNull()
            }
            if (result is StreamResult.Failed && result.reason != FailReason.AGE_VERIFICATION && gen == loadGeneration) {
              origin = Origin.HOSTED
              source = hostedSource(next)
            }
          } else {
            origin = Origin.HOSTED
            source = hostedSource(next)
          }
        }
      }
      main.post {
        if (gen != loadGeneration || preparedNextKey != next.id || preparedSource != next.source || preparedLinked != linked) { source?.close(); return@post }
        if (source == null || (origin == Origin.HUB && hubSource(next.id) != linked)) {
          source?.close()
          preparedNextKey = null
          return@post
        }
        preparedOrigin = origin
        preparedDecoder = source
        engine.setNext(next.id, source, if (origin == Origin.FILE) next.source else null)
      }
    }
  }

  /* -------------------------------------------------------------- engine events (main thread) */

  private fun songEnded(key: String, heard: AudioEngine.Heard) {
    if (queue.current?.song?.id != key) return
    val next = upcoming()
    val requested = next != null && next.id == requestedSong()?.id
    var moved = when {
      next != null -> moveTo(next)
      pageLive -> false // the page decides what follows (it may still be fetching it)
      else -> queue.advance(pressed = false) != null
    }
    // AA-NEXT-DRY-001: the round's downloaded songs are used up; an unheard one still downloading plays from its source.
    val fetching = !moved && !pageLive && !queue.repeatsSong && queue.advanceFetchable(::canFetch) != null
    if (fetching) moved = true
    if (!moved) {
      ended = true
      holdWake(false)
      invalidateState()
      log("end", heard, advanced = false)
      // AA-NEXT-DRY-001: a shuffled queue with nothing unheard left finds more for the mood and carries on with them.
      if (!pageLive && (queue.shuffle || queue.playsOnce) && !queue.repeatsSong) requestFresh()
      return
    }
    nativeChange()
    log("end", heard)
    loadCurrent(0, chosen = fetching || requested, automatic = !requested)
  }

  private fun markOrigin(key: String, origin: Origin) {
    streamingHosted = origin == Origin.HOSTED
    streamingFromHub = origin == Origin.HUB
    if (streamingFromHub) HubLink.transfers.streamed()
    streamingKey = if (origin == Origin.FILE) null else key
  }

  private fun blendPromoted(key: String, outgoing: AudioEngine.Heard) {
    // The engine has ended the old source and begun this one; never reload or restart its fade.
    if (queue.current?.song?.id != outgoing.key) return
    val promoted = cue?.takeIf { it.id == key } ?: lookup(key)
    if (!queue.selectIdentity(key)) promoted?.let { queue.set(queue.items + Entry(it), queue.items.size) }
    if (queue.current?.song?.id != key) return
    val origin = if (key == preparedNextKey) preparedOrigin else Origin.FILE
    markOrigin(key, origin)
    waitingFor = null
    loadedKey = key
    preparedNextKey = null
    cue = null
    cueFor = null
    nativeChange()
    log("blend", outgoing)
    invalidateState()
    prepareNext()
  }

  private fun repeated(heard: AudioEngine.Heard) {
    // One more whole play of this song has begun: one fewer is owed (infinity owes them all).
    if (queue.current?.song?.id == heard.key) queue.consumeRepeat()
    log("repeat", heard, advanced = false)
    preparedNextKey = null
    prepareNext() // on the last owed play, cue what follows it
    invalidateState()
  }

  private fun songFailed(key: String, cause: Throwable) {
    val song = queue.current?.song?.takeIf { it.id == key }?.withLinkedSource() ?: return
    // A cache download may hold the same song in a different container. On a
    // network error reopen that file at the playhead, never advance the queue.
    if (song.source != null && streamingKey == key) {
      pendingStartMs = positionMs(engine.snapshot)
      Log.i(TAG, "stream interrupted, checking for the file at $pendingStartMs ms")
      loadedKey = null
      streamingKey = null
      waitingFor = key
      watchForFile()
      checkWaitingFile()
      // Resume at the same playhead if the paired server goes away. Try its upstream source only once.
      if (streamingFromHub) {
        HubLink.transfers.failed()
        playFromSource(song, loadGeneration, tryHub = false)
      } else if (!streamingHosted && hostedFallback) {
        val gen = loadGeneration
        resolvingStream = gen
        streamer.execute { recoverStream(song, gen) }
      }
      invalidateState()
      emit(null)
      return
    }
    Log.w(TAG, "playback failed for $key", cause)
    error = PlaybackException(if (radioLive) "Could not play this station" else "Could not play this song", cause, PlaybackException.ERROR_CODE_DECODING_FAILED)
    if (song.source != null && loadedKey == null) {
      waitingFor = key
      watchForFile()
    }
    holdWake(false)
    invalidateState()
    emit(null)
  }

  /**
   * A chosen song is waiting for its file ([waitingFor]). Look for it every five seconds and start the
   * song when it lands: the page that would otherwise say so may be asleep (app in the background,
   * a system dialog in front), and the listener asked for this song.
   */
  /** When the current chosen song started waiting for its file (SystemClock ms). */
  private var waitedSince = 0L
  private var automaticWait = false

  /** Called on the main thread only after checking whether the awaited file
   * landed. Bumping loadGeneration in loadCurrent also discards late streams. */
  private fun continueWaiting(song: MediaHub.Song) {
    val elapsed = SystemClock.elapsedRealtime() - waitedSince
    if (queue.advancePastStall(elapsed, automaticWait, playWhenReady, pageLive)) {
      nativeChange()
      loadCurrent(0, chosen = false)
    } else if (elapsed >= PlayQueue.FILE_WAIT_LIMIT_MS) giveUpWaiting(song)
    else main.postDelayed(fileWatch, FILE_WATCH_MS)
  }

  /** A chosen song that never got a file or a playable source: stop waiting and say so, so the queue moves on. */
  private fun giveUpWaiting(song: MediaHub.Song) {
    waitingFor = null
    error = PlaybackException("“${song.title}” could not be fetched to this phone", null, PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND)
    invalidateState()
    emit(null)
  }
  private val fileWatch = object : Runnable {
    override fun run() {
      main.removeCallbacks(this)
      val id = waitingFor ?: return
      if (fileProbeBusy) { main.postDelayed(this, FILE_WATCH_MS); return }
      // SEARCH-DL-001: a chosen song with no file yet keeps being watched; the page's download fills in its source.
      // A linked cache hit may have a URL even when the local row does not.
      val current = queue.current?.takeIf { it.song.id == id } ?: return
      if (current.song.source == null && hubSource(id) == null) {
        continueWaiting(current.song)
        return
      }
      val entry = current
      val gen = loadGeneration
      fileProbeBusy = true
      opener.execute(discard = { fileProbeBusy = false }) {
        val landed = gen == loadGeneration && runCatching { resolveLocal(entry.song) }.getOrNull() != null
        main.post {
          fileProbeBusy = false
          if (gen != loadGeneration || waitingFor != id) return@post
          when {
            landed -> loadCurrent(pendingStartMs, chosen = true)
            else -> continueWaiting(entry.song)
          }
        }
      }
    }
  }

  /**
   * The download says the moment a file lands, so the chosen song opens then instead of on the
   * watch's next look up to FILE_WATCH_MS later (measured 0.77 s). The watch stays as the backstop.
   */
  private val stopLanded = landed { url ->
    main.post {
      val song = queue.current?.song
      if (song == null || (song.source != url && hubSource(song.id) != url)) return@post
      // A file that lands for the chosen song revives it even after a stream attempt already failed
      // (that path clears waitingFor and leaves an error with nothing loaded).
      if (waitingFor == null && loadedKey == null) {
        waitingFor = song.id
        waitedSince = SystemClock.elapsedRealtime()
      }
      if (waitingFor != null) {
        main.removeCallbacks(fileWatch)
        fileWatch.run()
      }
    }
  }

  private fun watchForFile() {
    waitedSince = android.os.SystemClock.elapsedRealtime()
    main.removeCallbacks(fileWatch)
    val delay = if (automaticWait && !pageLive) PlayQueue.READY_SUCCESSOR_GRACE_MS else FILE_WATCH_MS
    main.postDelayed(fileWatch, delay)
  }

  /* -------------------------------------------------------------- telling the page */

  /**
   * CAR-QUEUE-SYNC-001 (owner, 2026-12-09): "The android auto queue sometimes doesn't match the android app queue and
   * sometimes android auto plays songs that have already been played in the queue." The car's queue is this one, not
   * the copy the page pushed — that copy goes stale the moment a top-up, a car-chosen single or a mood rearrangement
   * changes the queue while the page is not open to hear about it.
   */
  fun queueSongs(): List<MediaHub.Song> = queue.items.mapNotNull { entry ->
    entry.song.takeUnless { it.id == detachedKey && entry.mediaId == it.id }
  }

  /** CAR-PICK-IN-PLACE-001: the whole queue with the ids the car knows each song by (a playlist row keeps its scoped id). */
  fun queueEntries(): List<Pair<String, MediaHub.Song>> = queue.items.map { it.mediaId to it.song }

  private fun nativeChange() {
    rev++
    // CAR-QUEUE-SYNC-001: the car reloads its queue list on this, so what it lists is what plays.
    EngineHub.onQueueChanged?.invoke()
  }

  private fun heardNow(): AudioEngine.Heard {
    val s = engine.snapshot
    return AudioEngine.Heard(s.key ?: "", s.positionFrames, s.durationFrames)
  }

  /** Record a change the service made (or an end), with how much of the outgoing song was heard. */
  private fun log(cause: String, heard: AudioEngine.Heard, advanced: Boolean = true) {
    val entry = JSONObject()
      .put("seq", ++seq)
      // QUEUE-HEARD-001: when, so the phone page and the service page give this listen the same id.
      .put("at", System.currentTimeMillis())
      .put("cause", cause)
      .put("advanced", advanced)
      .put(
        "from",
        JSONObject().put("id", heard.key).put("heardMs", heard.heardFrames * 1000 / SAMPLE_RATE)
          .put("durationMs", if (heard.durationFrames > 0) heard.durationFrames * 1000 / SAMPLE_RATE else -1),
      )
    unacked.addLast(entry)
    while (unacked.size > MAX_LOG) unacked.removeFirst()
    emit(entry)
  }

  private var publishedStarts = emptySet<String>()
  private var checkPausedAt = 0L
  private fun preparedKeys(snap: AudioEngine.Snapshot): Set<String> {
    if (radioLive) return emptySet()
    val keys = linkedSetOf<String>()
    val held = HubLink.preparedSources(context)
    if (held.isNotEmpty()) for (song in preloadWindow(includeIdle = true)) {
      // Startup ranges cannot promise a seek to a remote resume position.
      if (song.id == queue.current?.song?.id && positionMs(snap) > 0) continue
      if (hubSource(song.id) in held) keys.add(song.id)
    }
    val spare = preparedDecoder
    preparedNextKey?.takeIf { spare != null && spare.ready && !spare.ended && spare.error == null &&
      (preparedOrigin != Origin.HUB || (preparedLinked != null && preparedLinked == hubSource(it))) }?.let(keys::add)
    loadedKey?.takeIf { it == snap.key && !ended && error == null && engine.canResume(it) }?.let(keys::add)
    return keys
  }

  private fun stateJson(event: JSONObject?): JSONObject {
    val snap = engine.snapshot
    val current = queue.current
    val state = playbackState(snap)
    return JSONObject()
      .put("rev", rev)
      .put("id", current?.song?.id ?: JSONObject.NULL)
      .put("mediaId", current?.mediaId ?: JSONObject.NULL)
      .put("playing", playWhenReady && state == Player.STATE_READY)
      .put("playWhenReady", playWhenReady)
      .put("buffering", state == Player.STATE_BUFFERING)
      .put("waiting", waitingFor != null)
      .put("openingStream", waitingFor != null && resolvingStream == loadGeneration)
      .put("streaming", streamingKey != null && streamingKey == loadedKey)
      .put("fromHub", streamingFromHub && streamingKey != null && streamingKey == loadedKey)
      .put("hubStats", HubLink.transfers.snapshot())
      .put("ended", ended)
      .put("error", error?.message ?: JSONObject.NULL)
      .put("sourceFailure", sourceFailures.forSong(current?.song?.id, current?.song?.source) ?: JSONObject.NULL)
      .put("positionMs", positionMs(snap))
      .put("durationMs", if (current != null) durationUs(current.song, snap).let { if (it == C.TIME_UNSET) -1 else it / 1000 } else -1)
      .put("blending", snap.blendingInto ?: JSONObject.NULL)
      // PLAYER-TRUTH-001: the song the deck is actually sounding. Until a chosen song's audio opens the
      // engine keeps playing the one before, and the page keeps showing that one.
      .put("sounding", snap.key?.takeUnless { radioLive || restored } ?: JSONObject.NULL)
      .put("soundingPlaying", !restored && snap.playing)
      .put("soundingMs", snap.positionFrames * 1000 / SAMPLE_RATE)
      .put("soundingDurMs", if (snap.durationFrames > 0) snap.durationFrames * 1000 / SAMPLE_RATE else -1)
      .put("at", SystemClock.elapsedRealtime())
      // QUEUE-HEARD-001: with no phone page open the service page records listens and tops the queue up.
      .put("pageLive", pageLive)
      .apply {
        if (pageLive && hubStream != null) {
          publishedStarts = preparedKeys(snap)
          put("preparedKeys", JSONArray(publishedStarts))
        }
      }
      .put("preloadKeys", JSONArray(preloadWindow().map { it.id }))
      // AA-TOPUP-60-002: every song that has been in the player this session, however briefly, so the service page can
      // top the queue up at 60% of it (a 0-second skip leaves no listen on record).
      .apply { if (event != null) { put("event", event); put("played", JSONArray(queue.playedForPage().takeLast(NativeStateCodec.MAX_QUEUE))) } }
  }

  private val starts = com.nowplaying.discovery.AudibleStarts()
  private var lastHiddenTick = 0L
  private var lastHiddenState: List<Any?>? = null
  private fun emit(event: JSONObject?, tick: Boolean = false) {
    val snap = engine.snapshot
    val song = queue.current?.song
    val linkedKey=song?.id?.takeUnless { radioLive || queue.staged }
    val linkedIntent=linkedKey!=null && playWhenReady && !ended && error==null
    if (lastLinkedKey!=linkedKey || lastLinkedIntent!=linkedIntent) {
      lastLinkedKey=linkedKey
      lastLinkedIntent=linkedIntent
      linkedChange?.invoke()
    }
    if (starts.observe(song?.id, snap.playing && !snap.buffering && snap.key == song?.id && !radioLive,
        ended || radioLive || event?.optString("cause") == "repeat") && song != null) {
      com.nowplaying.discovery.ListeningHistory.append(context, song)
    }
    val p = page?.takeIf { it.live }
    val o = observer
    if (p == null && o == null) return
    val json = stateJson(event)
    // ANDROID-MAIN-001: throttle only identical background heartbeats. Commands, transitions,
    // listen events and the 60% queue top-up always flow at their original cadence.
    if (tick && p == null) {
      val at = json.optLong("at")
      val state = listOf(rev, queue.version, json.optString("sounding"), json.optBoolean("soundingPlaying"),
        json.optBoolean("playing"), json.optBoolean("waiting"), json.optBoolean("buffering"),
        json.optBoolean("streaming"), json.optString("blending"), json.optLong("durationMs"))
      if (state == lastHiddenState && at - lastHiddenTick in 0L..999L) return
      lastHiddenState = state
      lastHiddenTick = at
    } else lastHiddenState = null
    if (o != null) runCatching { o(JSONObject(json.toString())) }
    if (p != null) runCatching { p.state(json) }
  }

  /**
   * Report soon after the engine has acted: its snapshot lags a command by a render chunk, so the
   * state published at the command (buffering, while the engine takes the new song) is refreshed.
   */
  private fun emitSoon() { main.postDelayed({ refresh(); emit(null) }, 60) }

  /** What controllers were last told; the session only re-reads [getState] on [invalidateState]. */
  private var publishedState = Player.STATE_IDLE

  /** Tell controllers if the state moved since they were last told (the engine caught up, or underran). */
  private fun refresh() { if (playbackState(engine.snapshot) != publishedState) invalidateState() }

  private val ticker = object : Runnable {
    override fun run() {
      refresh()
      if (playWhenReady && !radioLive && !pageLive && waitingForFresh() && SystemClock.elapsedRealtime() >= retryFreshAt) {
        if (!answerOwed()) requestFresh()
      }
      // Nothing moves once the song has ended: the end itself was reported when it happened.
      if (playWhenReady && !ended) emit(null, tick = true)
      else if (pageLive && hubStream != null && SystemClock.elapsedRealtime() >= checkPausedAt) {
        // Starts can arrive, expire or be evicted while the transport is
        // paused. A changed set is the only reason to wake the idle page.
        checkPausedAt = SystemClock.elapsedRealtime() + 750
        if (preparedKeys(engine.snapshot) != publishedStarts) emit(null)
      }
      main.postDelayed(this, TICK_MS)
    }
  }

  /* -------------------------------------------------------------- audio focus, noisy, wake lock */

  private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private var focusRequest: AudioFocusRequest? = null
  private val focusResume = FocusResumeIntent()
  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    when (change) {
      AudioManager.AUDIOFOCUS_LOSS -> { focusResume.permanentLoss(); changePlayWhenReady(false, focusInterruption = true); abandonFocus() }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> { focusResume.transientLoss(playWhenReady); changePlayWhenReady(false, focusInterruption = true) }
      // Ducking is done by the system for media (setWillPauseWhenDucked false).
      AudioManager.AUDIOFOCUS_GAIN -> if (focusResume.gain()) changePlayWhenReady(true, focusInterruption = true)
    }
  }

  private fun requestFocus(): Boolean {
    if (!manageFocus) return true
    val req = focusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
      .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
      .setWillPauseWhenDucked(false)
      .setOnAudioFocusChangeListener(focusListener, main)
      .build().also { focusRequest = it }
    return audioManager.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
  }

  private fun abandonFocus() { if (manageFocus) focusRequest?.let { audioManager.abandonAudioFocusRequest(it) } }

  /** Headphones unplugged or Bluetooth dropped: pause, as every player must. */
  private val noisy = object : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) { if (i.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) changePlayWhenReady(false) }
  }
  private var noisyRegistered = false

  private val wakeLock: PowerManager.WakeLock? = runCatching {
    (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Airwave:engine").apply { setReferenceCounted(false) }
  }.getOrNull()

  /** Keep the CPU awake while playing, so the render thread is not frozen with the screen off. */
  private fun holdWake(on: Boolean) {
    if (on) {
      runCatching { wakeLock?.acquire(WAKE_TIMEOUT_MS) }
      if (!noisyRegistered && manageFocus) {
        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(noisy, filter, Context.RECEIVER_NOT_EXPORTED)
        else context.registerReceiver(noisy, filter)
        noisyRegistered = true
      }
    } else {
      runCatching { wakeLock?.let { if (it.isHeld) it.release() } }
      if (noisyRegistered) { runCatching { context.unregisterReceiver(noisy) }; noisyRegistered = false }
    }
  }

  private fun loadPlayedWindow(): Map<String, Long> = runCatching {
    val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_PLAYED_WINDOW, null)
    if (raw.isNullOrEmpty()) emptyMap() else JSONObject(raw).let { o ->
      o.keys().asSequence().associateWith { o.optLong(it) }
    }
  }.getOrDefault(emptyMap())

  private fun savePlayedWindow() {
    runCatching {
      val o = JSONObject()
      playedWindow.snapshot().forEach { (id, at) -> o.put(id, at) }
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_PLAYED_WINDOW, o.toString()).apply()
    }
  }

  init {
    queue.onRepeatChanged = { queueRepeatChanged() }
    main.post(ticker)
  }

  companion object {
    private const val TAG = "AirwaveEnginePlayer"
    /** CAR-CONTROLS-001: request-metadata flag on the item the car's playlist picker answers with: keep it as it is. */
    const val KEEP_PLAYING = "com.nowplaying.discovery.KEEP_PLAYING"
    private const val SAMPLE_RATE = 48000L
    private const val TICK_MS = 250L
    private const val FILE_WATCH_MS = 5000L
    private const val MAX_LOG = 64
    /** Renewed on every play; a safety net, not a playback limit. */
    private const val WAKE_TIMEOUT_MS = 6 * 60 * 60 * 1000L
    /** SHUFFLE-WINDOW-001: where the shuffle ledger is kept, so it outlives the process. */
    private const val REFILL_ID = "jplay:find-more"
    private const val PREFS = "played-window"
    private const val KEY_PLAYED_WINDOW = "shuffle"
    private val COMMANDS = Player.Commands.Builder()
      .addAll(
        Player.COMMAND_PLAY_PAUSE,
        Player.COMMAND_PREPARE,
        Player.COMMAND_STOP,
        Player.COMMAND_SEEK_TO_DEFAULT_POSITION,
        Player.COMMAND_SEEK_TO_NEXT,
        Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
        Player.COMMAND_SEEK_TO_PREVIOUS,
        Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
        Player.COMMAND_SEEK_TO_MEDIA_ITEM,
        Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
        Player.COMMAND_GET_CURRENT_MEDIA_ITEM,
        Player.COMMAND_GET_METADATA,
        Player.COMMAND_GET_TIMELINE,
        Player.COMMAND_SET_SHUFFLE_MODE,
        Player.COMMAND_SET_REPEAT_MODE,
        Player.COMMAND_SET_MEDIA_ITEM,
        Player.COMMAND_CHANGE_MEDIA_ITEMS,
        Player.COMMAND_RELEASE,
      )
      .build()
  }
}
