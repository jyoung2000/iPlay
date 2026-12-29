package com.nowplaying.discovery

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.core.content.ContextCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import com.nowplaying.discovery.engine.EngineHub
import com.nowplaying.discovery.engine.EnginePlayer
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * jPlay on Android, standalone: the web app, the recommendation engine and the audio model all
 * live inside the APK and run in this WebView. There is no server to install or connect to.
 *
 * Two things need the native side:
 *  - the app's own files are served from the APK's assets over https://appassets.androidplatform.net/ (so
 *    the page has a real https origin and wasm / ES modules get the right MIME types);
 *  - network calls to the music services go through [Bridge.request], because the page cannot call
 *    Deezer or YouTube directly (CORS). Only an allow-list of hosts is reachable.
 *  - song identification: the search bar's Mic asks for RECORD_AUDIO when tapped (never at start-up) and
 *    its File button opens the system picker for one audio file. Only the app's own page can get either.
 *  - playback: the page chooses songs and sets the sound; the service's native engine plays them
 *    ([EngineHub]), so music carries on with the screen off and after the app is closed.
 */
@UnstableApi
class MainActivity : Activity() {
  private lateinit var root: FrameLayout
  @Volatile private var web: WebView? = null
  private var pageReady = false
  private val phonePage = AppPage("index.html")
  private var recovering = false
  private var recoveryPanel: View? = null
  private var bridge: Bridge? = null
  private val workers = BridgeWorkers(16)
  private val pool = workers.providers
  private var pendingMic: PermissionRequest? = null
  private var pendingFile: ValueCallback<Array<Uri>>? = null
  private var pendingFolderId: Int? = null
  /** FOLDER-IMPORT-ANDROID-001: the page's `folders` pick request waiting on the system folder picker. */
  private var pendingImportId: Int? = null
  /** YT-SIGNIN-001: the page's `yt-sign-in` request waiting on the YouTube sign-in screen. */
  private var pendingSignInId: Int? = null
  private var pendingSignInAccount: String? = null
  private data class JsonExport(val id: Int, val fileName: String)
  private var pendingJsonExport: JsonExport? = null
  private data class AudioRequest(val id: Int, val view: WebView, val export: AudioExport)
  private var pendingAudioExport: AudioRequest? = null
  private var jsonExportPreparing = false
  private val jsonExports by lazy { JsonExportStore(cacheDir) }
  @Volatile private var webAudioPlaying = false
  /**
   * ANDROID-BG-DOWNLOAD-001: the native player wants to play a song whose file is not on the phone
   * yet. The page owns the download queue, so it must keep running while the activity is in the
   * background (a song chosen from Android Auto search would otherwise buffer forever).
   */
  @Volatile private var engineWaiting = false
  private fun pageNeeded() = webAudioPlaying || engineWaiting
  private val engineWatch: (String) -> Unit = { json ->
    val o = runCatching { JSONObject(json) }.getOrNull()
    // PHONE-OFF-001: the native engine's own "playing" is the first play's signal; the page's media snapshot no
    // longer carries it, so the notification and battery-exemption asks hang off the engine state here.
    if (o != null && o.optBoolean("playing")) mainHandler.post { if (!isFinishing) maybeAskNotifications() }
    val waiting = o != null && o.optBoolean("playWhenReady") && o.optBoolean("waiting")
    if (waiting != engineWaiting) {
      engineWaiting = waiting
      val v = web
      if (v != null && activityPaused) { if (pageNeeded()) v.onResume() else v.onPause() }
    }
  }
  private var activityPaused = false
  private var notificationRequested = false
  private var batteryChecked = false
  private var mediaControllerFuture: ListenableFuture<MediaController>? = null
  private var mediaController: MediaController? = null
  private val mainHandler = Handler(Looper.getMainLooper())
  private val stopJobEvents = Downloads.onJobEvent { json ->
    val script = "window.__awDlEvent && window.__awDlEvent(${JSONObject.quote(json)})"
    mainHandler.post { web?.evaluateJavascript(script, null) }
  }
  private val openAfterCreate = Runnable {
    if (!isFinishing && !isDestroyed) {
      NativeLibraryState.init(this)
      // WEBVIEW-WARM-001: the phone WebView is made once its provider has loaded off the main thread.
      WebViewWarmup.whenReady(openWeb)
    }
  }
  private val openWeb = Runnable {
    if (!isFinishing && !isDestroyed && web == null && (!recovering || !activityPaused)) open()
  }

  private fun retryPlayer() {
    if (!recovering || isFinishing || isDestroyed || web != null) return
    mainHandler.removeCallbacks(openWeb)
    restartBudget.reset()
    phonePage.reset()
    ServiceApi.retryCatalog?.invoke()
    showRecovery(false)
    openWeb.run()
  }

  /** The MediaSession survives a Chromium crash. Keep real controls while it reconnects. */
  private fun showRecovery(manual: Boolean) {
    recoveryPanel?.let { root.removeView(it) }
    val panel = android.widget.LinearLayout(this).apply {
      orientation = android.widget.LinearLayout.VERTICAL
      gravity = android.view.Gravity.CENTER
      setBackgroundColor(Color.parseColor("#f7f6f3"))
    }
    panel.addView(android.widget.TextView(this).apply {
      text = if (manual) "Reopen jPlay to reconnect to your queue" else "Reconnecting to your queue..."
      setTextColor(Color.DKGRAY)
      gravity = android.view.Gravity.CENTER
    })
    val controls = android.widget.LinearLayout(this)
    fun control(label: String, action: (MediaController) -> Unit) {
      controls.addView(android.widget.Button(this).apply {
        text = label
        isAllCaps = false
        setOnClickListener { mediaController?.let(action) }
      })
    }
    control("Back") { it.seekToPreviousMediaItem() }
    control("Play / pause") { if (it.playWhenReady) it.pause() else it.play() }
    control("Next") { it.seekToNextMediaItem() }
    panel.addView(controls)
    if (manual) panel.addView(android.widget.Button(this).apply {
      text = "Reopen jPlay"
      isAllCaps = false
      setOnClickListener { retryPlayer() }
    })
    recoveryPanel = panel
    root.addView(panel, FrameLayout.LayoutParams(-1, -1))
  }

  /**
   * The page as the engine sees it. It is the authority on what plays only while it is in front of
   * the listener: a WebView in the background cannot be relied on to answer (plan ruling 2026-11-07),
   * so then the service carries on by itself and tells the page what happened when it returns.
   */
  private val enginePage = object : EnginePlayer.Page {
    override val live: Boolean get() = pageReady && !activityPaused && web != null
    override fun command(cmd: JSONObject) = mediaCommandSink(cmd)
    override fun state(json: JSONObject) {
      val v = web ?: return
      val text = JSONObject.quote(json.toString())
      v.post { if (web === v) v.evaluateJavascript("window.__awEngine && window.__awEngine($text)", null) }
    }
  }

  /** Forwards a native transport command (lock screen, Bluetooth, Android Auto) into the page, where
   *  the Web Audio engine actually acts on it. The page implements `window.__awMediaCmd(jsonString)`. */
  private val mediaCommandSink: (JSONObject) -> Unit = { cmd ->
    val v = web
    v?.post { if (web === v) v.evaluateJavascript("window.__awMediaCmd && window.__awMediaCmd(${JSONObject.quote(cmd.toString())})", null) }
  }

  /** SERVICE-API-001: the service engine's replies to this page's requests (`window.__awApi`). */
  private val apiReplies: (Int, String) -> Unit = { id, json ->
    val v = web
    if (v != null) pool.execute {
      val script = "window.__awApi && window.__awApi($id, ${JSONObject.quote(json)})"
      mainHandler.post { if (web === v) v.evaluateJavascript(script, null) }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    WebViewWarmup.start()
    root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#f7f6f3")) }
    setContentView(root)
    edgeToEdge()
    // The WebView starts out blank. Keep a native first frame until it can draw the bundled page.
    opening = android.widget.ProgressBar(this).also {
      it.contentDescription = "Loading jPlay"
      root.addView(it, FrameLayout.LayoutParams(-2, -2, android.view.Gravity.CENTER))
    }
    NativeHttp.attach(this) // ALLOWANCE-ARCH-001: answers say whether the connection is metered
    BrandFolders.moveOnce(this)
    YtCookies.init(this) // YT-COOKIES-001: the saved YouTube sign-in, for age-restricted songs
    if (Build.VERSION.SDK_INT >= 33) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(
        android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT
      ) { navigateBack() }
    }
    savedInstanceState?.getString("jsonExportFile")?.let { name ->
      if (jsonExports.restore(name) != null) pendingJsonExport = JsonExport(savedInstanceState.getInt("jsonExportId"), name)
    }
    Downloads.warmUp(this) // unpacks yt-dlp, Python and ffmpeg in the background
    // SERVICE-API-001: this Activity starts the service (startNativeSession), whose engine page opens the
    // original database; the page loaded here is its client unless that engine never opens it (EngineOwner).
    ServiceApi.owner.reserveForService(SystemClock.elapsedRealtime())
    ServiceApi.core.toUi = apiReplies
    // Preferences and WebView/Chromium startup can block on a cold boot; keep them out of onCreate.
    mainHandler.post(openAfterCreate)
    startNativeSession()
    playFromSearch(intent)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    pendingJsonExport?.let { pending ->
      outState.putString("jsonExportFile", pending.fileName)
      outState.putInt("jsonExportId", pending.id)
    }
    super.onSaveInstanceState(outState)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    playFromSearch(intent)
  }

  /**
   * VOICE-SEARCH-001: "Play <song> on jPlay" from Google Assistant (MEDIA_PLAY_FROM_SEARCH,
   * which Android Auto's voice actions also require the app to declare). The words go through the
   * session's own play-from-search path, the one Android Auto's voice requests take: the catalogue
   * search with titles and lyrics, then the best match plays. A request with no words resumes. It
   * waits for the page to answer, since the catalogue search runs there.
   */
  private fun playFromSearch(intent: Intent?) {
    if (intent?.action != android.provider.MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH) return
    val query = intent.getStringExtra(android.app.SearchManager.QUERY).orEmpty().trim().take(200)
    val extras = intent.extras?.let { android.os.Bundle(it) }
    intent.action = null // handled once, not again when the Activity is recreated
    val f = mediaControllerFuture ?: return
    val go = Runnable {
      val c = runCatching { f.get() }.getOrNull() ?: return@Runnable
      if (query.isEmpty()) { c.play(); return@Runnable }
      val item = androidx.media3.common.MediaItem.Builder()
        .setMediaId("search:$query")
        // ALBUM-CAR-001: the request's extras say whether it asked for an album.
        .setRequestMetadata(androidx.media3.common.MediaItem.RequestMetadata.Builder().setSearchQuery(query).setExtras(extras).build())
        .build()
      c.setMediaItem(item)
      c.prepare()
      c.play()
    }
    val main = ContextCompat.getMainExecutor(this)
    if (MediaHub.pageAnswering) { f.addListener(go, main); return }
    var done = false
    lateinit var ready: () -> Unit
    val once = Runnable { if (!done) { done = true; MediaHub.removeListener(ready); f.addListener(go, main) } }
    ready = { if (MediaHub.pageAnswering) root.post(once) }
    MediaHub.addListener(ready)
    root.postDelayed(once, 20_000)
  }

  /**
   * Bring up the native Media3 session (MEDIA-NATIVE-001). Connecting a MediaController to
   * [PlaybackService] starts the service and establishes its [MediaLibrarySession], so the lock
   * screen, quick panel, Bluetooth and Android Auto have a session to read and control the moment the
   * page starts playing; the service promotes itself to the foreground then, keeping the WebView's
   * Web Audio alive with the screen off. The page's transport commands are routed back through
   * [mediaCommandSink]. The controller itself issues no commands — the page stays the authority.
   */
  private fun startNativeSession() {
    MediaHub.setCommandSink(mediaCommandSink)
    // CAR-SAVE-HIDDEN-001: behind another app this page's WebView is paused unless it is the one making the sound.
    MediaHub.setPageRunning(mediaCommandSink) { !activityPaused || pageNeeded() }
    EngineHub.attachPage(enginePage)
    EngineHub.addObserver(engineWatch)
    val token = SessionToken(this, ComponentName(this, PlaybackService::class.java))
    val f = MediaController.Builder(this, token).buildAsync()
    mediaControllerFuture = f
    f.addListener({ runCatching { mediaController = f.get() } }, ContextCompat.getMainExecutor(this))
  }

  /** Android 13+ needs POST_NOTIFICATIONS before the media notification (and the foreground service)
   *  can appear; asked for on first play, never at start-up, and only while in the foreground. */
  private fun maybeAskNotifications() {
    if (Build.VERSION.SDK_INT >= 33 && !activityPaused && !notificationRequested &&
      checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      notificationRequested = true
      requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
    } else maybeAskUnrestrictedBattery()
  }

  /**
   * PHONE-OFF-001 (owner, 2026-12-18): "ensure songs can be discovered, downloaded, and preloaded with the phone off".
   * OEM battery management stops a foreground service it deems idle unless the app is exempt from battery
   * optimisation. Asked once per install with the system's own dialog, on a play, in the foreground, after the
   * notification permission is settled; the answer is the system's to keep (see [PhoneOff]).
   */
  @SuppressLint("BatteryLife")
  private fun maybeAskUnrestrictedBattery() {
    if (batteryChecked || activityPaused) return
    batteryChecked = true
    val prefs = getSharedPreferences("phone_off", MODE_PRIVATE)
    val exempt = getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
    val settled = Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    val ask = PhoneOff.shouldAskBattery(exempt, prefs.getBoolean("battery_asked", false), settled, !activityPaused)
    Log.i("PhoneOff", "battery exemption: exempt=$exempt asked=${prefs.getBoolean("battery_asked", false)} notificationsSettled=$settled foreground=${!activityPaused} -> ${if (ask) "asking" else "not asking"}")
    if (!ask) return
    prefs.edit().putBoolean("battery_asked", true).apply()
    runCatching { startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) }
      .onFailure { Log.w("PhoneOff", "battery exemption dialog unavailable", it) }
  }

  /**
   * The page never sits under the status bar (ANDROID-INSETS-001).
   *
   * From Android 15 (targetSdk 35) the system draws every app edge to edge and ignores a request not
   * to, so the WebView's top row ends up behind the clock and the battery. Rather than have two
   * behaviours to reason about, this asks for edge to edge from API 30 up — an API 34 emulator then
   * runs the same path the phone does — and pays for it by padding the root view with the real inset
   * the window reports.
   *
   * Three things this has to get right:
   *  - the inset is READ from the window, never computed from a dimen: a notch, a hole punch and a
   *    plain 24dp bar all give different numbers, and only the window knows which one this phone has;
   *  - the insets are CONSUMED, so the WebView inside reports `env(safe-area-inset-*)` as zero. The
   *    padding is then the single place the bars are paid for, and the stylesheet's existing
   *    `env(safe-area-inset-bottom)` terms add nothing instead of paying a second time;
   *  - `setDecorFitsSystemWindows(false)` also takes the keyboard out of `adjustResize`'s hands, so
   *    the bottom padding is the larger of the navigation bar and the IME. Without this the search
   *    field would sit under the keyboard it just opened.
   */
  private fun edgeToEdge() {
    if (android.os.Build.VERSION.SDK_INT < 30) return
    window.setDecorFitsSystemWindows(false)
    root.setOnApplyWindowInsetsListener { v, insets ->
      val types = android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout()
      val bars = insets.getInsets(types)
      val ime = insets.getInsets(android.view.WindowInsets.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      Log.d("AirwaveInsets", "top=${bars.top} bottom=${bars.bottom} ime=${ime.bottom} left=${bars.left} right=${bars.right}")
      android.view.WindowInsets.CONSUMED
    }
    root.requestApplyInsets()
  }

  private var opening: View? = null
  private fun hideOpening() {
    opening?.let { root.removeView(it) }
    opening = null
  }

  @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
  private fun open() {
    if (recovering) {
      MediaHub.setCommandSink(mediaCommandSink)
      MediaHub.setPageRunning(mediaCommandSink) { pageReady && (!activityPaused || pageNeeded()) }
    }
    ServiceApi.core.toUi = apiReplies
    val view = WebView(this).apply {
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      // Always read packaged app files from the installed APK. Keep this
      // origin's cookies, IndexedDB, preferences and native library intact.
      settings.cacheMode = WebSettings.LOAD_NO_CACHE
      settings.mediaPlaybackRequiresUserGesture = false
      settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      settings.allowFileAccess = false
      settings.allowContentAccess = false
      settings.setSupportZoom(false)
      setBackgroundColor(Color.parseColor("#f7f6f3"))
      overScrollMode = View.OVER_SCROLL_NEVER
      bridge?.dispose()
      addJavascriptInterface(Bridge(this).also { bridge = it }, "AirwaveNative")
      webChromeClient = object : WebChromeClient() {
        override fun onConsoleMessage(m: ConsoleMessage): Boolean {
          Log.d("AirwaveWeb", "${m.messageLevel()} ${m.message()} (${m.sourceId()}:${m.lineNumber()})")
          return true
        }

        // getUserMedia({ audio }) from the search bar's Mic. Granted to our own page only, for audio only, and only
        // once Android's RECORD_AUDIO is granted; a refusal reaches the page as NotAllowedError ("denied").
        override fun onPermissionRequest(request: PermissionRequest) {
          val wantsMic = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
          if (request.origin.host != APP_HOST || !wantsMic) return request.deny()
          if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
          } else {
            pendingMic?.deny()
            pendingMic = request
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
          }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
          if (pendingMic === request) pendingMic = null
        }

        // Keep the audio search picker separate from listening-history imports.
        override fun onShowFileChooser(v: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
          pendingFile?.onReceiveValue(null)
          pendingFile = callback
          val json = params.acceptTypes.any { it == "application/json" || it == ".json" }
          val pick = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = if (json) "*/*" else "audio/*"
            putExtra(Intent.EXTRA_MIME_TYPES, if (json) arrayOf("application/json","text/plain","application/octet-stream")
              else arrayOf("audio/*", "video/webm", "application/ogg"))
          }
          return try {
            startActivityForResult(Intent.createChooser(pick, if (json) "Choose listening history" else "Choose an audio file"), REQ_FILE)
            true
          } catch (e: Exception) {
            pendingFile = null
            callback.onReceiveValue(null)
            false
          }
        }
      }
      webViewClient = object : AppPageClient(phonePage) {
        override fun onPageCommitVisible(view: WebView, url: String) {
          super.onPageCommitVisible(view, url)
          if (web === view) hideOpening()
        }
        override fun startupFailed(view: WebView) {
          mainHandler.post {
            if (web !== view || pageReady || isFinishing || isDestroyed) return@post
            Log.w("AirwaveWeb", "Packaged player file failed to load")
            reopenPage(view, if (phonePage.retryOnce()) 250L else null)
          }
        }

        override fun onRenderProcessGone(v: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
          if (web !== v) return true
          Log.w("AirwaveWeb", "Renderer lost, crashed=${detail.didCrash()}")
          reopenPage(v, restartBudget.nextDelay(detail.didCrash()))
          return true
        }

        private fun reopenPage(v: WebView, delay: Long?) {
          web = null
          pageReady = false
          webAudioPlaying = false
          MediaHub.clearCommandSink(mediaCommandSink)
          ServiceApi.releaseUi(v, apiReplies)
          bridge?.dispose()
          bridge = null
          pendingFile = null
          pendingMic = null
          pendingFolderId = null
          pendingImportId = null
          pendingSignInId = null
          pendingSignInAccount = null
          root.removeView(v)
          v.destroy()
          recovering = true
          mainHandler.removeCallbacks(openWeb)
          showRecovery(delay == null)
          // Rebuilding the hidden React tree while Android is reclaiming
          // memory evicts the service's new renderer too. Wait for resume.
          if (!activityPaused && delay != null) mainHandler.postDelayed(openWeb, delay)
        }

        override fun shouldInterceptRequest(v: WebView, request: WebResourceRequest): WebResourceResponse? {
          val u = request.url
          if (u.scheme == "https" && u.host == APP_HOST) {
            if (u.path == "/radio-native") return RadioNative.serve(this@MainActivity, u)
            // A downloaded full song at the app's own origin, so the page may route it through Web
            // Audio (a cross-origin element without CORS is silent there). Range requests, because an
            // <audio> element seeks with them and reports no duration without them.
            if (u.path == "/local-audio") return AppAssets.localAudio(this@MainActivity, u)
            return packaged(v, request, this@MainActivity, "index.html")
          }
          return null
        }

        override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
          val target = request.url
          if (target.host == APP_HOST) return false
          // YouTube's player loads in an iframe, which is not a top-level navigation. A tapped link to
          // another site is, and it goes to the browser.
          if (request.isForMainFrame) {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, target)) }
            return true
          }
          return false
        }
      }
      loadUrl(phonePage.url)
    }
    web = view
    root.addView(view, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  /** Native operations exposed to the bundled, top-level app page. */
  inner class Bridge(private val view: WebView) {
    /** NATIVE-CLOCK-001: the only owner of the page's delayed jobs; disposed with the page. */
    private val clock = NativeClock(NativeClock.mainLooper())

    fun dispose() = clock.dispose()

    @JavascriptInterface
    fun jobEvents(): Boolean = true
    @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
    @JavascriptInterface fun hubAvailable(): Boolean = true
    @JavascriptInterface fun libraryScope(): String = HubLink.libraryScope(this@MainActivity)
    @JavascriptInterface fun exportAudioAvailable(): Boolean = true
    @JavascriptInterface fun updateInfo(): String = JSONObject().put("version", BuildConfig.VERSION_NAME)
      .put("code", BuildConfig.VERSION_CODE).put("kind", if (AppUpdate.arm) "arm64" else "universal").toString()
    @JavascriptInterface fun updateState(): String = AppUpdate.state
    @JavascriptInterface fun musicPaused(): Boolean = MusicPause.shared.updating
    @JavascriptInterface fun sessionDue(): Boolean = ListeningIdle.pending()
    @JavascriptInterface fun setQueueAutoClear(enabled: Boolean) {
      mainHandler.post { if (web === view) ListeningIdle.setQueueAutoClear(applicationContext, enabled) }
    }
    @JavascriptInterface fun downloadUpdate(data: String): Boolean =
      web === view && AppUpdate.start(applicationContext, data)
    @JavascriptInterface fun installUpdate() {
      mainHandler.post {
        if (web === view && !activityPaused && !isFinishing && !isDestroyed) AppUpdate.install(this@MainActivity)
      }
    }

    /**
     * PRESS-FEEL-001: the phone's own touch tick, for a press on a player control. It follows the system's touch
     * feedback setting (no VIBRATE permission, silent when the owner has touch vibration off).
     */
    @JavascriptInterface
    fun haptic() {
      view.post { if (web === view) view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY) }
    }

    /** MIC-WAIT-001: whether Android has already granted the microphone, so the page only says it is waiting when it is. */
    @JavascriptInterface
    fun micGranted(): Boolean = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /** Pacing/backoff waits that a hidden page's suspended DOM timers would stall. False = refused. */
    @JavascriptInterface
    fun delay(id: Int, ms: Int): Boolean = clock.schedule(id, ms.toLong()) { fired ->
      val script = "window.__awDelay && window.__awDelay($fired)"
      mainHandler.post { if (web === view) view.evaluateJavascript(script, null) }
    }

    @JavascriptInterface
    fun cancelDelay(id: Int) = clock.cancel(id)

    /** The native engine plays; the page drives it with one JSON command per call (see [EngineHub]). */
    @JavascriptInterface
    fun engine(json: String) {
      if (web !== view || json.length > 200_000) return
      // Wait for subscribeEngineState before sending the service's pending
      // events or treating this page as a target for transport commands.
      if (json.length < 100 && runCatching { JSONObject(json).optString("op") }.getOrNull() == "hello") {
        mainHandler.post {
          if (web !== view) return@post
          pageReady = true
          hideOpening()
          phonePage.reset()
          recovering = false
          recoveryPanel?.let { root.removeView(it) }
          recoveryPanel = null
        }
      }
      EngineHub.fromPage(json)
    }

    /** JS opt-in: AirwaveNative.playbackState(JSON.stringify({playing, title})).
     * The legacy play/pause hint: it keeps the WebView's Web Audio awake in the background and
     * updates the native session's play/pause + title. The richer snapshot (queue, position,
     * library) comes through [media]; this only merges the flag and title so older web builds still
     * get working lock-screen play/pause.
     */
    @JavascriptInterface
    fun playbackState(json: String) {
      if (json.length > 2048) return
      val state = runCatching { JSONObject(json) }.getOrNull() ?: return
      val playing = state.optBoolean("playing", false)
      val title = state.optString("title", "jPlay").take(120)
      MediaHub.setPlaying(playing, title)
      view.post {
        if (web !== view) return@post
        webAudioPlaying = playing
        if (playing) {
          maybeAskNotifications()
          if (activityPaused) view.onResume()
        } else if (activityPaused && !engineWaiting) {
          view.onPause()
        }
      }
    }

    /**
     * JS opt-in: AirwaveNative.media(JSON.stringify(snapshot)) — the full native-player snapshot
     * (MEDIA-NATIVE-001). It carries now playing, playhead, the up-next queue, and the browsable
     * library (song list + playlists) so the lock screen, Bluetooth and Android Auto render and
     * control the same playback the page is producing. See [MediaHub] for the shape.
     */
    @JavascriptInterface
    fun media(json: String) {
      if (json.length > 1_000_000) return
      val obj = runCatching { JSONObject(json) }.getOrNull() ?: return
      applyMedia(obj)
    }

    private val frames = MediaFrames()
    private val frameRows = FrameRows(MediaHub::parseSong)

    @JavascriptInterface
    fun mediaFrame(json: String): Boolean {
      if (web !== view || json.length > 1_000_000) return false
      val obj = runCatching { frames.expand(JSONObject(json)) }.getOrNull() ?: return false
      applyMedia(obj, frameRows)
      return true
    }

    private fun applyMedia(obj: JSONObject, rows: FrameRows<MediaHub.Song>? = null) {
      MediaHub.apply(obj, rows)
      val playing = obj.optJSONObject("state")?.optBoolean("playing", false) ?: false
      view.post {
        if (web !== view) return@post
        webAudioPlaying = playing
        if (playing) {
          maybeAskNotifications()
          if (activityPaused) view.onResume()
        } else if (activityPaused && !engineWaiting) {
          view.onPause()
        }
      }
    }

    /**
     * FOLDER-IMPORT-ANDROID-001: the Settings "Local music folders" requests (the Windows app's `folders` bridge);
     * the answer comes back through `window.__awFolders(id, json)`. `pick` opens the system folder picker.
     */
    @JavascriptInterface
    fun folders(id: Int, json: String) {
      val req = runCatching { JSONObject(json) }.getOrElse {
        view.post { replyFolders(view, id, JSONObject().put("error", "Invalid folders request.")) }
        return
      }
      val files = req.optString("op") == "pickFiles"
      if (files || req.optString("op") == "pick") {
        view.post {
          if (web !== view) return@post
          if (pendingImportId != null) { replyFolders(view, id, JSONObject().put("error", "A folder picker is already open.")); return@post }
          pendingImportId = id
          try {
            val picker = if (files) Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
              addCategory(Intent.CATEGORY_OPENABLE)
              type = "audio/*"
              putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            } else Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            @Suppress("DEPRECATION")
            startActivityForResult(picker.addFlags(
              Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
            ), if (files) REQ_MUSIC_FILES else REQ_IMPORT)
          } catch (e: Exception) {
            pendingImportId = null
            replyFolders(view, id, JSONObject().put("error", e.message ?: "No folder picker available."))
          }
        }
        return
      }
      pool.execute {
        val out = try { FolderImport.handle(applicationContext, req) } catch (e: Exception) { JSONObject().put("error", e.message ?: e.javaClass.simpleName) }
        replyFolders(view, id, out)
      }
    }

    /** Fire-and-forget requests, except choose-folder: it resolves after the system picker returns. */
    @JavascriptInterface
    fun downloads(id: Int, json: String) {
      val req = runCatching { JSONObject(json) }.getOrElse {
        view.post { replyDownload(view, id, JSONObject().put("error", "Invalid download request.")) }
        return
      }
      if (req.optString("op") == "yt-listens") {
        view.post {
          if (web !== view) return@post
          val result = runCatching { MusicListenService.request(this@MainActivity, req) }
            .getOrElse { JSONObject().put("error", "Check your jPlay library and notification access.") }
          replyDownload(view, id, result)
        }
        return
      }
      if (req.optString("op") == "yt-sign-in") {
        view.post {
          if (web !== view) return@post
          if (pendingSignInId != null) { replyDownload(view, id, JSONObject().put("error", "The YouTube sign-in is already open.")); return@post }
          pendingSignInId = id
          pendingSignInAccount = req.optString("accountId").ifEmpty { null }
          try {
            @Suppress("DEPRECATION")
            startActivityForResult(Intent(this@MainActivity, YouTubeSignInActivity::class.java)
              .putExtra(YouTubeSignInActivity.EXTRA_ACCOUNT, pendingSignInAccount), REQ_YT_SIGNIN)
          } catch (e: Exception) {
            pendingSignInId = null
            replyDownload(view, id, JSONObject().put("error", e.message ?: "Could not open the YouTube sign-in."))
          }
        }
        return
      }
      if (req.optString("op") == "export-audio") {
        val export = runCatching { AudioExport.parse(req) }.getOrNull()
        view.post {
          if (web !== view) return@post
          if (export == null || pendingAudioExport != null) {
            val error = if (export == null) "Select downloaded songs to export." else "Another audio export is open."
            replyDownload(view, id, JSONObject().put("error", error))
            return@post
          }
          pendingAudioExport = AudioRequest(id, view, export)
          try {
            @Suppress("DEPRECATION")
            startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
              .setType(export.type).putExtra(Intent.EXTRA_TITLE, export.name), REQ_AUDIO_EXPORT)
          } catch (_: Exception) {
            pendingAudioExport = null
            replyDownload(view, id, JSONObject().put("error", "Cannot open the system file picker."))
          }
        }
        return
      }
      if (req.optString("op") == "export-json") {
        val name = req.optString("name").takeIf { it.length in 6..120 && it.endsWith(".json") && it.none { ch -> ch == '/' || ch == '\\' || ch.isISOControl() } }
        val text = req.optString("text")
        view.post {
          if (web !== view) return@post
          if (name == null || text.length !in 1..32_000_000 || pendingJsonExport != null || jsonExportPreparing) {
            replyDownload(view, id, JSONObject().put("error", "Invalid, oversized or already open JSON export."))
            return@post
          }
          jsonExportPreparing = true
          // The picker can outlive this Activity. Stage on disk before opening it, then keep only the file's
          // name/request ID in instance state; no WebView or large JSON string needs to survive recreation.
          pool.execute {
            val staged = runCatching { jsonExports.stage(text) }
            view.post {
              jsonExportPreparing = false
              val file = staged.getOrNull()
              if (web !== view) { file?.delete(); return@post }
              if (file == null) {
                replyDownload(view, id, JSONObject().put("error", staged.exceptionOrNull()?.message ?: "Cannot prepare export."))
                return@post
              }
              pendingJsonExport = JsonExport(id, file.name)
              try {
                @Suppress("DEPRECATION")
                startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                  .setType("application/json").putExtra(Intent.EXTRA_TITLE, name), REQ_EXPORT)
              } catch (e: Exception) {
                pendingJsonExport = null
                file.delete()
                replyDownload(view, id, JSONObject().put("error", e.message ?: "No document picker available."))
              }
            }
          }
        }
        return
      }
      if (req.optString("op") == "choose-folder") {
        view.post {
          if (pendingFolderId != null) {
            replyDownload(view, id, JSONObject().put("error", "A folder picker is already open."))
          } else {
            pendingFolderId = id
            try {
              @Suppress("DEPRECATION")
              startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
              ), REQ_FOLDER)
            } catch (e: Exception) {
              pendingFolderId = null
              replyDownload(view, id, JSONObject().put("error", e.message ?: "No folder picker available."))
            }
          }
        }
        return
      }
      workers.download(req, { Downloads.handle(applicationContext, req) }) { replyDownload(view, id, it) }
    }

    /** Fire-and-forget; the answer comes back through window.__awHttp(id, json). */
    private val requests = java.util.concurrent.ConcurrentHashMap<Int, NativeHttp.Request>()

    @JavascriptInterface
    fun cancelRequest(id: Int) { requests.remove(id)?.cancel() }

    @JavascriptInterface
    fun request(id: Int, json: String) {
      val request = NativeHttp.Request()
      requests[id] = request
      runCatching {
        pool.execute {
          if (requests[id] !== request) return@execute
          val out = NativeHttp.perform(json, request)
          if (!requests.remove(id, request)) return@execute
          val script = "window.__awHttp($id, ${JSONObject.quote(out.toString())})"
          mainHandler.post { if (web === view) view.evaluateJavascript(script, null) }
        }
      }.onFailure { requests.remove(id, request) }
    }

    /**
     * SERVICE-API-001: how this page reaches the engine, decided once at its first request:
     * "service" (every `api` request goes to [api]) or "local" (it may open the original database
     * itself, and must claim it first with [claimLocal]). See [EngineOwner].
     */
    @JavascriptInterface
    fun apiMode(): String = ServiceApi.owner.modeForUi(SystemClock.elapsedRealtime())

    /** True when this page may open the original database: the service engine never opened it. */
    @JavascriptInterface
    fun claimLocal(): Boolean = web === view && ServiceApi.owner.claimUi(SystemClock.elapsedRealtime(), view)

    @JavascriptInterface
    fun apiIdBlock(): Int = ServiceApi.apiIdBlock()

    /** One request to the service engine; the reply comes back through `window.__awApi(id, json)`. */
    @JavascriptInterface
    fun api(id: Int, json: String) {
      ServiceApi.onMain { if (web === view) ServiceApi.core.fromUi(id, json) }
    }

    /** SERVICE-CANCEL-001: the page abandoned that request; the engine's work for it is stopped. */
    @JavascriptInterface
    fun apiCancel(id: Int) {
      ServiceApi.onMain { if (web === view) ServiceApi.core.cancelFromUi(id) }
    }

    /**
     * CAR-KEEP-001: how this copy of jPlay was installed and whether Android Auto is on the phone,
     * for the Settings card. Read-only; Android Auto's own "Unknown sources" switch is not readable.
     */
    @JavascriptInterface
    fun carInstall(): String {
      var installer: String? = null
      var initiating: String? = null
      var originating: String? = null
      runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          val src = packageManager.getInstallSourceInfo(packageName)
          installer = src.installingPackageName
          initiating = src.initiatingPackageName
          originating = src.originatingPackageName
        } else {
          @Suppress("DEPRECATION")
          installer = packageManager.getInstallerPackageName(packageName)
        }
      }
      val auto = runCatching { packageManager.getPackageInfo(CarInstall.ANDROID_AUTO, 0) }.getOrNull()
      return CarInstall.describe(installer, initiating, originating, auto != null, auto?.versionName, Build.VERSION.SDK_INT).toString()
    }

    /** CAR-KEEP-001: open Android Auto's settings, else its app page. False when nothing started. */
    @JavascriptInterface
    fun openCarSettings(): Boolean {
      if (web !== view) return false
      val pkg = CarInstall.ANDROID_AUTO
      val tries = listOf(
        { Intent(CarInstall.ANDROID_AUTO_SETTINGS).setPackage(pkg) },
        { Intent(Intent.ACTION_APPLICATION_PREFERENCES).setPackage(pkg) },
        { packageManager.getLaunchIntentForPackage(pkg) },
        { Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg")) },
      )
      for (make in tries) {
        val started = runCatching {
          val intent = make() ?: return@runCatching false
          startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
          true
        }.getOrDefault(false)
        if (started) return true
      }
      return false
    }
  }

  private fun replyFolders(view: WebView, id: Int, result: JSONObject) {
    val script = "window.__awFolders && window.__awFolders($id, ${JSONObject.quote(result.toString())})"
    mainHandler.post { if (web === view) view.evaluateJavascript(script, null) }
  }

  private fun replyDownload(view: WebView, id: Int, result: JSONObject) {
    val script = "window.__awDl && window.__awDl($id, ${JSONObject.quote(result.toString())})"
    mainHandler.post { if (web === view) view.evaluateJavascript(script, null) }
  }

  override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    if (requestCode != REQ_MIC) return
    val req = pendingMic ?: return
    pendingMic = null
    if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else req.deny()
  }

  @Deprecated("Deprecated in Java")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
    if (requestCode == REQ_AUDIO_EXPORT) {
      val pending = pendingAudioExport ?: return
      val uri = if (resultCode == RESULT_OK) data?.data else null
      if (uri == null) {
        pendingAudioExport = null
        replyDownload(pending.view, pending.id, pending.export.result(0, cancelled = true))
      } else pool.execute {
        val out = try {
          pending.export.save(applicationContext, uri)
        } catch (_: Exception) {
          JSONObject().put("error", "Could not export audio. Check downloaded songs and available space.")
        }
        mainHandler.post {
          pendingAudioExport = null
          replyDownload(pending.view, pending.id, out)
        }
      }
      return
    }
    if (requestCode == REQ_EXPORT) {
      val pending = pendingJsonExport ?: return
      pendingJsonExport = null
      val uri = if (resultCode == RESULT_OK) data?.data else null
      if (uri == null) {
        jsonExports.discard(pending.fileName)
        web?.let { replyDownload(it, pending.id, JSONObject().put("saved", false)) }
      } else pool.execute {
        val out = try {
          require(uri.scheme == "content") { "Not a document destination." }
          val stream = contentResolver.openOutputStream(uri, "wt") ?: error("Cannot open the selected document.")
          stream.use { jsonExports.writeTo(pending.fileName, it) }
          JSONObject().put("saved", true)
        } catch (e: Exception) {
          JSONObject().put("error", e.message ?: "Could not write the selected document.")
        }
        jsonExports.discard(pending.fileName)
        web?.let { view -> replyDownload(view, pending.id, out) }
      }
      return
    }
    if (requestCode == REQ_YT_SIGNIN) {
      val id = pendingSignInId ?: return
      val accountId = pendingSignInAccount
      pendingSignInId = null
      pendingSignInAccount = null
      val error = data?.getStringExtra(YouTubeSignInActivity.EXTRA_ERROR)
      pool.execute {
        val out = when (resultCode) {
          RESULT_OK -> runCatching {
            val req = JSONObject().put("op", "yt-cookies")
            if (accountId != null) req.put("accountId", accountId)
            Downloads.handle(applicationContext, req)
          }.getOrElse { JSONObject().put("error", it.message) }
          RESULT_CANCELED -> JSONObject().put("cancelled", true)
          else -> JSONObject().put("error", error ?: "YouTube did not finish signing in.")
        }
        web?.let { w -> replyDownload(w, id, out) }
      }
      return
    }
    if (requestCode == REQ_MUSIC_FILES) {
      val id = pendingImportId ?: return
      pendingImportId = null
      val view = web ?: return
      val picked = linkedSetOf<Uri>()
      if (resultCode == RESULT_OK) {
        data?.data?.let { picked.add(it) }
        data?.clipData?.let { clip ->
          for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { picked.add(it) }
        }
      }
      pool.execute {
        val result = runCatching { FolderImport.selectedFiles(applicationContext, picked) }
          .getOrElse { JSONObject().put("error", "Could not open the selected audio files.") }
        replyFolders(view, id, result)
      }
      return
    }
    if (requestCode == REQ_IMPORT) {
      val id = pendingImportId ?: return
      pendingImportId = null
      val uri = if (resultCode == RESULT_OK) data?.data else null
      val out = try {
        if (uri == null) JSONObject().put("folders", org.json.JSONArray()) // cancelled: "No folder was chosen."
        else { FolderImport.picked(applicationContext, uri); JSONObject().put("folders", org.json.JSONArray().put(uri.toString())) }
      } catch (e: Exception) {
        JSONObject().put("error", e.message ?: "Could not open that folder.")
      }
      web?.let { replyFolders(it, id, out) }
      return
    }
    if (requestCode == REQ_FOLDER) {
      val id = pendingFolderId ?: return
      pendingFolderId = null
      val out = try {
        val uri = if (resultCode == RESULT_OK) data?.data else null
        if (uri == null) throw IllegalStateException("Folder selection cancelled.")
        if (((data?.flags ?: 0) and Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == 0) throw SecurityException("Folder write permission was not granted.")
        contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        Downloads.setFolder(applicationContext, uri)
        JSONObject().put("saves_to", Downloads.health(applicationContext).getString("saves_to"))
      } catch (e: Exception) {
        JSONObject().put("error", e.message ?: "Could not save selected folder.")
      }
      web?.let { replyDownload(it, id, out) }
      return
    }
    if (requestCode != REQ_FILE) return
    val cb = pendingFile ?: return
    pendingFile = null
    val uri = if (resultCode == RESULT_OK) data?.data else null
    cb.onReceiveValue(uri?.let { arrayOf(it) }) // null = cancelled; the page simply stays where it was
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    navigateBack()
  }

  private fun navigateBack() {
    val view = web
    if (view == null) { moveTaskToBack(true); return }
    view.evaluateJavascript("Boolean(window.__jplayBack?.())") { handled ->
      if (handled != "true" && web === view && !activityPaused && !isFinishing) moveTaskToBack(true)
    }
  }

  override fun onPause() {
    activityPaused = true
    EngineHub.visibilityChanged()
    // CAR-CATALOG-SERVICE-001: a hidden page no longer answers car searches; the service engine does.
    MediaHub.setPageVisible(mediaCommandSink, false)
    if (!pageNeeded()) web?.onPause()
    super.onPause()
  }
  override fun onUserInteraction() {
    super.onUserInteraction()
    ListeningIdle.interaction()
  }

  override fun onResume() {
    super.onResume()
    ListeningIdle.resumed()
    activityPaused = false
    MusicWork.resume(this)
    EngineHub.visibilityChanged()
    MediaHub.setPageVisible(mediaCommandSink, true)
    web?.onResume()
    // Back in front: hand the page the engine's state and whatever played while it was away.
    if (recovering && web == null) retryPlayer()
    else if (pageReady) EngineHub.fromPage("{\"op\":\"hello\"}")
  }
  override fun onDestroy() {
    stopJobEvents()
    mainHandler.removeCallbacks(openWeb)
    mainHandler.removeCallbacks(openAfterCreate)
    WebViewWarmup.cancel(openWeb)
    EngineHub.detachPage(enginePage)
    EngineHub.removeObserver(engineWatch)
    MediaHub.clearCommandSink(mediaCommandSink)
    ServiceApi.releaseUi(web ?: this, apiReplies)
    mediaController?.release()
    mediaControllerFuture?.let { MediaController.releaseFuture(it) }
    mediaController = null
    mediaControllerFuture = null
    bridge?.dispose(); bridge = null
    web?.destroy(); web = null; workers.shutdownNow(); super.onDestroy()
  }

  private companion object {
    private val restartBudget = RendererRestarts()
    const val APP_HOST = AppAssets.HOST
    const val REQ_MIC = 41
    const val REQ_FILE = 42
    const val REQ_FOLDER = 43
    const val REQ_NOTIFY = 44
    const val REQ_EXPORT = 45
    const val REQ_IMPORT = 46
    const val REQ_YT_SIGNIN = 47
    const val REQ_AUDIO_EXPORT = 48
    const val REQ_MUSIC_FILES = 49
  }
}
