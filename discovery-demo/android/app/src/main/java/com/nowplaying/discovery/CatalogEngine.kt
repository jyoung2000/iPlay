package com.nowplaying.discovery

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.media3.common.util.UnstableApi
import com.nowplaying.discovery.engine.EngineHub
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream

/**
 * CAR-CATALOG-SERVICE-001: the service's own catalogue engine, so the car searches with the phone
 * page hidden or never opened. It is a WebView that is NEVER attached to a window: such a view stays
 * "visible" to Chromium for background work (BrowserViewRenderer::IsClientVisible, !was_attached_),
 * which a once-attached Activity view never regains. It loads only the app's own car.html (the same
 * LocalApi and CarCatalog the phone uses; no React, no audio) from the app's own asset origin, and
 * reaches the network only through the shared guarded [NativeHttp]. Its replies carry search and
 * Identify answers only ([MediaHub.applyCatalog]); playback stays with the native engine.
 *
 * Owned by [PlaybackService]: registered in its onCreate, started after onCreate returns, destroyed
 * in its onDestroy, main thread only.
 *
 * SERVICE-API-001: when it holds the original database ([EngineOwner]) this page is the ONE engine:
 * the UI page's requests ([ServiceApi]) are answered here, its queue cache acquires and downloads the
 * car-selected songs, and the files it holds reach the native player as `sourceUpdates`.
 */
@UnstableApi
class CatalogEngine(private val context: Context) {
  init { NativeHttp.attach(context) } // ALLOWANCE-ARCH-001: the car's catalogue page learns about the connection too
  private val main = Handler(Looper.getMainLooper())
  private val workers = BridgeWorkers(4)
  private var clock: NativeClock? = null
  private var web: WebView? = null
  private val stopJobEvents = Downloads.onJobEvent { json ->
    val script = "window.__awDlEvent && window.__awDlEvent(${JSONObject.quote(json)})"
    main.post { web?.evaluateJavascript(script, null) }
  }
  private var stopped = false
  private val restarts = RendererRestarts()
  private val carPage = AppPage("car.html")
  private var catalogReady = false
  private val reopen = Runnable { start() }
  private val retry: () -> Unit = {
    if (!stopped && web == null) {
      main.removeCallbacks(reopen)
      restarts.reset()
      carPage.reset()
      start()
    }
  }
  /** This page claimed the original database (until it is torn down). */
  @Volatile private var claimed = false

  /** The native player's state into the engine page (CarSources), on the main thread. */
  private val stateObserver: (String) -> Unit = { json ->
    val v = web
    if (v != null) main.post { if (web === v) v.evaluateJavascript("window.__awServiceState && window.__awServiceState(${JSONObject.quote(json)})", null) }
  }

  /** One UI request envelope into the engine page; false when there is no page to take it. */
  private val apiSink: (String) -> Boolean = { envelope ->
    val v = web
    if (v != null) v.evaluateJavascript("window.__awServiceApi && window.__awServiceApi(${JSONObject.quote(envelope)})", null)
    v != null
  }

  /** Car catalogue commands into the engine page (`window.__awMediaCmd`). */
  private val sink: (JSONObject) -> Unit = { cmd ->
    // main, not v.post: View.post on a never-attached view queues until attachment, i.e. forever.
    val v = web
    if (v != null) main.post { if (web === v) v.evaluateJavascript("window.__awMediaCmd && window.__awMediaCmd(${JSONObject.quote(cmd.toString())})", null) }
  }

  /** Register before the deferred start so a car request in that gap waits for catalogReady. */
  fun prepare() {
    if (stopped) return
    ServiceApi.retryCatalog = retry
    ServiceApi.profileChanged = { if (!stopped) { teardown(); start() } }
    MediaHub.setCatalogSink(sink)
  }

  @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
  fun start() {
    if (stopped || web != null) return
    val c = NativeClock(NativeClock.mainLooper()).also { clock = it }
    val view = WebView(context)
    catalogReady = false
    view.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      cacheMode = WebSettings.LOAD_NO_CACHE
      mediaPlaybackRequiresUserGesture = true
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      allowFileAccess = false
      allowContentAccess = false
    }
    view.addJavascriptInterface(Bridge(view, c), "AirwaveNative")
    view.webChromeClient = object : WebChromeClient() {
      override fun onConsoleMessage(m: ConsoleMessage): Boolean {
        Log.d(TAG, "${m.messageLevel()} ${m.message()} (${m.sourceId()}:${m.lineNumber()})")
        return true
      }
    }
    view.webViewClient = object : AppPageClient(carPage) {
      override fun startupFailed(view: WebView) {
        main.post {
          if (web !== view || stopped || claimed || catalogReady) return@post
          Log.w(TAG, "Packaged catalogue file failed to load")
          val retry = carPage.retryOnce()
          teardown(keepPending = retry)
          if (retry) main.postDelayed(reopen, 250L)
        }
      }

      override fun shouldInterceptRequest(v: WebView, request: WebResourceRequest): WebResourceResponse {
        val u = request.url
        // Only the app's own files; everything else goes through the guarded bridge or nowhere.
        if (u.scheme == "https" && u.host == AppAssets.HOST) {
          if (u.path == "/radio-native") return RadioNative.serve(context, u)
          if (u.path == "/local-audio") return AppAssets.localAudio(context, u)
          return packaged(v, request, context, null)
        }
        return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
      }
      override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean = request.url.host != AppAssets.HOST

      override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean {
        Log.w(TAG, "renderer gone (crash=${detail.didCrash()})")
        if (web === v) {
          teardown(rendererGone = true)
          val delay = restarts.nextDelay(detail.didCrash())
          if (!stopped && delay != null) {
            prepare()
            main.postDelayed(reopen, delay)
          }
        }
        return true
      }
    }
    web = view
    MediaHub.setCatalogSink(sink)
    // A page that found the UI holding the database runs metadata-only; reload it once the UI lets go.
    ServiceApi.onUiReleased = { main.post { if (!stopped && web != null && !claimed) { teardown(); start() } } }
    view.loadUrl(carPage.url)
  }

  fun destroy() {
    stopJobEvents()
    stopped = true
    main.removeCallbacks(reopen)
    if (ServiceApi.retryCatalog === retry) { ServiceApi.retryCatalog = null; ServiceApi.profileChanged = null }
    ServiceApi.onUiReleased = null
    teardown()
    workers.shutdownNow()
  }

  private fun teardown(rendererGone: Boolean = false, keepPending: Boolean = false) {
    if (!keepPending) MediaHub.clearCatalogSink(sink)
    EngineHub.removeObserver(stateObserver)
    if (claimed) {
      claimed = false
      ServiceApi.core.toService = null
      ServiceApi.core.serviceLost()
      ServiceApi.owner.releaseService()
    }
    clock?.dispose(); clock = null
    val old = web
    holdDiscoveryWake(false)
    if (claimed || old != null) MusicWork.engine(context, false, false)
    web = null
    // The only safe operation left on a dead WebView is destroy.
    if (!rendererGone) old?.stopLoading()
    old?.destroy()
  }

  /** What the catalogue page can ask for: guarded HTTP, native waits, and reporting its answers. */
  private inner class Bridge(private val view: WebView, private val clock: NativeClock) {
    @JavascriptInterface
    fun musicWork(finding: Boolean, preparing: Boolean) {
      main.post { if (web === view && claimed) MusicWork.engine(context, finding, preparing) }
    }

    @JavascriptInterface fun jobEvents(): Boolean = true
    @JavascriptInterface fun musicPaused(): Boolean = MusicPause.shared.updating
    @JavascriptInterface fun sessionDue(): Boolean = ListeningIdle.pending()
    @JavascriptInterface fun setQueueAutoClear(enabled: Boolean) {
      main.post { if (web === view && claimed) ListeningIdle.setQueueAutoClear(context, enabled) }
    }
    @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
    @JavascriptInterface fun hubAvailable(): Boolean = true
    @JavascriptInterface fun libraryScope(): String = HubLink.libraryScope(context)

    @JavascriptInterface
    fun delay(id: Int, ms: Int): Boolean = clock.schedule(id, ms.toLong()) { fired ->
      if (web === view) view.evaluateJavascript("window.__awDelay && window.__awDelay($fired)", null)
    }

    @JavascriptInterface fun cancelDelay(id: Int) = clock.cancel(id)

    private val requests = java.util.concurrent.ConcurrentHashMap<Int, NativeHttp.Request>()

    @JavascriptInterface
    fun cancelRequest(id: Int) { requests.remove(id)?.cancel() }

    @JavascriptInterface
    fun request(id: Int, json: String) {
      val request = NativeHttp.Request()
      requests[id] = request
      runCatching {
        workers.providers.execute {
          if (requests[id] !== request) return@execute
          val out = NativeHttp.perform(json, request)
          if (!requests.remove(id, request)) return@execute
          val script = "window.__awHttp($id, ${JSONObject.quote(out.toString())})"
          main.post { if (web === view) view.evaluateJavascript(script, null) }
        }
      }.onFailure { requests.remove(id, request) }
    }

    /**
     * The page's answers (media-native `send`): search and Identify replies, and SERVICE-API-001
     * `sourceUpdates` (the complete files its queue cache holds for the car-selected list). An update
     * names only known songs and allowed download links; it never starts audio: a chosen song that
     * waits for its file starts when it lands, through the player's own libraryChanged path.
     */
    @JavascriptInterface
    fun media(json: String) {
      if (json.length > 1_000_000) return
      val obj = runCatching { JSONObject(json) }.getOrNull() ?: return
      main.post {
        if (web !== view) return@post
        MediaHub.applyCatalog(obj)
        // PLAYLIST-PARITY-001: metadata-only pages cannot replace the listener's real saved lists.
        obj.optJSONObject("playlistSnapshot")?.let { if (claimed) MediaHub.applyServicePlaylists(it) }
        // CAR-SAVE-HIDDEN-001: a car save this engine could not make is kept for the phone app instead.
        obj.optJSONObject("carUnsaved")?.let { if (claimed) CarFeedback.keepForPage(it) }
        // QUEUE-HEARD-001: songs this engine's listening top-up found with the phone app closed join the queue's end.
        obj.optJSONArray("queueTopUp")?.let { found ->
          if (claimed) Log.i(TAG, "queue top-up: ${EngineHub.appendFound(MediaHub.songsOf(found))} new songs")
        }
        obj.optJSONArray("linkedQueue")?.let { rows ->
          val link = HubLink.session(context)
          if (claimed && rows.length() <= 500 && link != null && link.library == obj.optString("linkedLibrary")) {
            EngineHub.linkedQueue(link, MediaHub.songsOf(rows,500), obj.optBoolean("linkedQueueCleared"),
              obj.opt("linkedShuffle") as? Boolean, obj.optBoolean("linkedDiscover",true))
          }
        }
        val updates = obj.optJSONArray("sourceUpdates")
        if (claimed && updates != null && MediaHub.applySourceUpdates(updates) > 0) EngineHub.libraryChanged()
      }
    }

    /** SERVICE-API-001: v1 = claim, ready, replies, downloads, library and native state are all wired here. */
    @JavascriptInterface fun serviceApiVersion(): Int = 1

    /** Before the page opens the original database: true = it is this page's; false = run metadata-only. */
    @JavascriptInterface
    fun claimEngine(): Boolean {
      if (web !== view) return false
      val ok = ServiceApi.owner.claimService()
      if (ok) claimed = true
      Log.i(TAG, "engine claim ${if (ok) "granted" else "refused (the UI page holds the database)"}")
      return ok
    }

    /** The page installed `window.__awServiceApi` and `window.__awServiceState`. */
    @JavascriptInterface
    fun apiReady() {
      main.post {
        if (web !== view || !claimed) return@post
        ServiceApi.core.toService = apiSink
        ServiceApi.core.serviceReady()
        // CAR-SAVE-HIDDEN-001: this engine can save now; it takes what the car pressed while nothing could.
        CarFeedback.flush()
        EngineHub.addObserver(stateObserver)
      }
    }

    /** The engine could not start; [opened]: it had begun opening the original database. */
    @JavascriptInterface
    fun engineFailed(opened: Boolean) {
      main.post { if (web === view && claimed) { Log.w(TAG, "engine failed (opened=$opened)"); ServiceApi.core.serviceFailed(opened) } }
    }

    /** A reply to one UI request (`id` as the envelope carried it). */
    @JavascriptInterface
    fun apiReply(id: String, json: String) {
      main.post { if (web === view && claimed) ServiceApi.core.reply(id, json) }
    }

    /** The queue cache's downloader, answered through `window.__awDl`. The folder picker is the UI's alone. */
    @JavascriptInterface
    fun downloads(id: Int, json: String) {
      val req = runCatching { JSONObject(json) }.getOrNull()
        ?: return replyDownload(id, JSONObject().put("error", "Invalid download request."))
      if (req.optString("op") == "choose-folder") {
        return replyDownload(id, JSONObject().put("error", "Choose a folder in the jPlay app."))
      }
      workers.download(req, { Downloads.handle(context.applicationContext, req) }) { replyDownload(id, it) }
    }

    private fun replyDownload(id: Int, out: JSONObject) {
      val script = "window.__awDl && window.__awDl($id, ${JSONObject.quote(out.toString())})"
      main.post { if (web === view) view.evaluateJavascript(script, null) }
    }

    /** The saved library and the original Tracks the UI page last sent, for the engine's bootstrap. */
    @JavascriptInterface
    fun library(): String {
      val out = JSONObject()
        .put("library", NativeLibraryState.library() ?: JSONObject.NULL)
        .put("tracks", NativeLibraryState.tracks() ?: JSONArray())
      return out.toString().takeIf { it.length <= NativeStateCodec.MAX_CHARS } ?: "{\"library\":null,\"tracks\":[]}"
    }

    /** FIND-OFFSCREEN-001: the service page says whether a handed-off discovery run is in flight. */
    @JavascriptInterface
    fun discoveryWake(on: Boolean) {
      // The sync service already holds a bounded lock. Fall back only when it could not start.
      main.post { if (web === view) holdDiscoveryWake(on && !MusicWork.active) }
    }

    /** Sent by car-main once its engine and handlers are installed. */
    @JavascriptInterface
    fun catalogReady() {
      main.post {
        if (web === view) {
          catalogReady = true
          carPage.reset()
          Log.i(TAG, "ready")
          MediaHub.markCatalogReady(sink)
        }
      }
    }
  }

  /**
   * FIND-OFFSCREEN-001 (owner, 2026-12-09): "Ensure the find my favorite button works with the app in the background
   * and the screen off". The phone page freezes the moment the app leaves the screen, so the service finishes the run
   * it handed over; with the screen off and nothing playing, this lock is what keeps the CPU awake long enough for
   * the run's timers to fire. The timeout is the backstop — a run that never reports back must not pin the device.
   */
  private val discoveryLock: PowerManager.WakeLock? = runCatching {
    (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Airwave:discovery").apply { setReferenceCounted(false) }
  }.getOrNull()

  /** Taken when a handed-off Find starts here, released the moment it lands (or the phone page comes back). */
  fun holdDiscoveryWake(on: Boolean) {
    runCatching {
      if (on) discoveryLock?.acquire(DISCOVERY_WAKE_TIMEOUT_MS)
      else discoveryLock?.let { if (it.isHeld) it.release() }
    }
  }

  private companion object {
    const val TAG = "AirwaveCatalog"
    /** Long enough for a cold run over slow services, short enough that a stuck run cannot pin the device. */
    const val DISCOVERY_WAKE_TIMEOUT_MS = 20 * 60 * 1000L
  }}
