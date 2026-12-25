package com.nowplaying.discovery

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ProgressBar
import androidx.webkit.UserAgentMetadata
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import java.util.concurrent.Executors

/**
 * YT-SIGNIN-001 (owner, 2026-12-05: "getting cookies is a bit too complex to reliably recommend"; chose an in-app
 * "Sign in to YouTube", keeping the paste as an advanced option). YouTube's normal Google sign-in in a WebView of its
 * own (no jPlay page, no JavaScript bridge). Once youtube.com holds a signed-in session, its cookies are read once,
 * saved sealed exactly like a pasted export ([YtCookies.save]), and the WebView's cookie jar is wiped, so nothing but
 * jPlay's own runs uses that session (a session a browser keeps using is signed out by YouTube: measured 2026-12-05).
 * The app keeps no other WebView cookies (its pages are local), so the jar starts and ends empty.
 */
class YouTubeSignInActivity : Activity() {
  private lateinit var web: WebView
  private val main = Handler(Looper.getMainLooper())
  private val io = Executors.newSingleThreadExecutor()
  @Volatile private var saving = false

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    title = "Sign in to YouTube"
    val cookies = CookieManager.getInstance()
    cookies.setAcceptCookie(true)
    cookies.removeAllCookies(null)
    web = WebView(this)
    cookies.setAcceptThirdPartyCookies(web, true)
    web.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      cacheMode = WebSettings.LOAD_NO_CACHE
      // Google refuses sign-in to embedded browsers it recognises: present as the phone's own Chrome.
      userAgentString = SignInPages.chromeAgent(userAgentString)
    }
    // Nor announce the app in X-Requested-With (WebView 110+).
    if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
      WebSettingsCompat.setRequestedWithHeaderOriginAllowList(web.settings, emptySet())
    }
    // Nor in the client-hint headers, which otherwise name "Android WebView": measured 2026-12-05 on Windows, Google
    // refuses sign-in ("This browser or app may not be secure") to a browser whose hints give it away.
    if (WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) {
      val major = SignInPages.chromeMajor(web.settings.userAgentString) ?: "142"
      WebSettingsCompat.setUserAgentMetadata(web.settings, UserAgentMetadata.Builder()
        .setBrandVersionList(listOf(
          UserAgentMetadata.BrandVersion.Builder().setBrand("Google Chrome").setMajorVersion(major).setFullVersion("$major.0.0.0").build(),
          UserAgentMetadata.BrandVersion.Builder().setBrand("Chromium").setMajorVersion(major).setFullVersion("$major.0.0.0").build(),
          UserAgentMetadata.BrandVersion.Builder().setBrand("Not_A Brand").setMajorVersion("24").setFullVersion("24.0.0.0").build(),
        ))
        .setMobile(true).setPlatform("Android").build())
    }
    val progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { isIndeterminate = true }
    web.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
        !SignInPages.allowed(request.url.toString())
      override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) { progress.visibility = android.view.View.VISIBLE }
      override fun onPageFinished(view: WebView, url: String) {
        progress.visibility = android.view.View.GONE
        main.postDelayed({ capture(url) }, 1200)
      }
    }
    setContentView(FrameLayout(this).apply {
      addView(web, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
      addView(progress, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    })
    web.loadUrl(SignInPages.START)
  }

  private fun capture(url: String) {
    if (saving || isFinishing) return
    val host = runCatching { Uri.parse(url).host }.getOrNull() ?: return
    if (!SignInPages.youtube(host)) return
    val header = CookieManager.getInstance().getCookie("https://www.youtube.com") ?: return
    if (!SignInPages.signedIn(header)) return
    saving = true
    io.execute {
      YtCookies.init(applicationContext)
      val (status, error) = YtCookies.save(header, intent.getStringExtra(EXTRA_ACCOUNT))
      if (status != null) Streams.forgetAgeFailures()
      Log.i(TAG, if (status != null) "signed in" else "sign-in not saved")
      main.post {
        setResult(if (status != null) RESULT_OK else RESULT_FIRST_USER, intent.putExtra(EXTRA_ERROR, error))
        finish()
      }
    }
  }

  override fun onBackPressed() {
    @Suppress("DEPRECATION")
    if (web.canGoBack()) web.goBack() else super.onBackPressed()
  }

  override fun onDestroy() {
    // The session now lives only in jPlay's sealed store (or nowhere, when cancelled).
    CookieManager.getInstance().removeAllCookies(null)
    CookieManager.getInstance().flush()
    runCatching { web.destroy() }
    io.shutdown()
    super.onDestroy()
  }

  companion object {
    private const val TAG = "AirwaveYtCookies"
    const val EXTRA_ERROR = "error"
    const val EXTRA_ACCOUNT = "accountId"
  }
}

/** YT-SIGNIN-001: the pure rules of the sign-in screen (unit-tested; mirrors windows/yt-sign-in.cjs). */
object SignInPages {
  const val START = "https://accounts.google.com/ServiceLogin?service=youtube&passive=true&continue=" +
    "https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26app%3Dm%26next%3Dhttps%253A%252F%252Fm.youtube.com%252F"
  private val AUTH = setOf("SAPISID", "__Secure-3PAPISID", "__Secure-1PAPISID")

  fun youtube(host: String): Boolean = host.lowercase().let { it == "youtube.com" || it.endsWith(".youtube.com") }

  /** Google's account pages (any country domain), YouTube and their static hosts, over https only. */
  fun allowed(raw: String): Boolean {
    val u = runCatching { java.net.URI(raw) }.getOrNull() ?: return false
    if (u.scheme != "https") return false
    val h = (u.host ?: return false).lowercase()
    return youtube(h) || Regex("(^|\\.)google\\.[a-z]{2,3}(\\.[a-z]{2})?$").containsMatchIn(h) ||
      Regex("(^|\\.)(gstatic|googleusercontent|googleapis)\\.com$").containsMatchIn(h)
  }

  /** True once the youtube.com cookie header holds a sign-in cookie. */
  fun signedIn(header: String): Boolean = header.split(';').any { it.substringBefore('=').trim() in AUTH }

  /** Chrome's major version in a user agent ("Chrome/142.0..." -> "142"). */
  fun chromeMajor(agent: String): String? = Regex("Chrome/(\\d+)").find(agent)?.groupValues?.get(1)

  /** The WebView's agent without its WebView markers ("; wv", "Version/4.0"), i.e. the phone's Chrome. */
  fun chromeAgent(webView: String): String = webView.replace("; wv)", ")").replace(Regex("Version/\\d+(\\.\\d+)* "), "")
}
