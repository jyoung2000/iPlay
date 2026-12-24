package com.nowplaying.discovery

import android.content.Context
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.ByteArrayInputStream

/** The app's own files, served from the APK's assets at https://[HOST]/ with the right MIME types
 *  (wasm and ES modules need them). Shared by the phone page and the service's catalogue page. */
object AppAssets {
  const val HOST = "appassets.androidplatform.net"
  const val NO_STORE = "private, no-store, max-age=0"

  /** Serve /path; an unknown extensionless path falls back to [spaFallback] when one is given. */
  fun serve(ctx: Context, rawPath: String, spaFallback: String? = "index.html"): WebResourceResponse {
    var path = rawPath.trimStart('/')
    if (path.isEmpty()) path = spaFallback ?: return notFound()
    val mime = mimeOf(path)
    return try {
      val stream = ctx.assets.open("web/$path")
      val enc = if (mime.startsWith("text/") || mime == "application/json") "utf-8" else null
      // addJavascriptInterface is exposed to every frame. Installed-app playback uses no embeds;
      // refuse third-party frames so they cannot call the privileged downloader/HTTP bridge.
      val headers = mapOf("Cache-Control" to NO_STORE, "Content-Security-Policy" to "frame-src 'none'; object-src 'none'; base-uri 'none'")
      WebResourceResponse(mime, enc, 200, "OK", headers, stream)
    } catch (e: java.io.IOException) {
      if (spaFallback != null && !path.substringAfterLast('/').contains('.')) serve(ctx, "/$spaFallback", null)
      else notFound()
    }
  }

  fun localAudio(ctx: Context, request: android.net.Uri): WebResourceResponse {
    if (request.scheme != "https" || request.host != HOST || request.path != "/local-audio") return notFound()
    val sourceUrl = request.getQueryParameter("u") ?: return notFound()
    val (uri, size, type) = Downloads.localFile(ctx, sourceUrl) ?: return notFound()
    // WebView's own loader handles Range for an intercepted stream: it reads the Range header from
    // the request, skips that far into the stream it is given and sizes the answer from the
    // stream's available(). So the whole file is handed over from byte 0 with an honest
    // available(), and nothing is skipped or sized here — doing it twice served garbage.
    val stream = runCatching { ctx.contentResolver.openInputStream(uri) }.getOrNull() ?: return notFound()
    val headers = mapOf("Accept-Ranges" to "bytes", "Cache-Control" to NO_STORE)
    return WebResourceResponse(type, null, 200, "OK", headers, SizedInputStream(stream, size))
  }

  /** The file's stream with an available() that tells the truth about its size, which WebView's loader relies on. */
  private class SizedInputStream(private val inner: java.io.InputStream, private var remaining: Long) : java.io.InputStream() {
    override fun available(): Int = minOf(remaining, Int.MAX_VALUE.toLong()).toInt()
    override fun read(): Int { val b = inner.read(); if (b >= 0) remaining-- ; return b }
    override fun read(b: ByteArray, off: Int, len: Int): Int { val n = inner.read(b, off, len); if (n > 0) remaining -= n; return n }
    override fun skip(n: Long): Long {
      // skip() on a MediaStore stream may claim progress it did not make; read instead.
      var done = 0L
      val buf = ByteArray(64 * 1024)
      while (done < n) { val r = inner.read(buf, 0, minOf(buf.size.toLong(), n - done).toInt()); if (r <= 0) break; done += r }
      remaining -= done
      return done
    }
    override fun close() = inner.close()
  }

  fun notFound(): WebResourceResponse = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", mapOf("Cache-Control" to NO_STORE), ByteArrayInputStream(ByteArray(0)))

  fun mimeOf(path: String): String = when (path.substringAfterLast('.', "").lowercase()) {
    "html" -> "text/html"
    "js", "mjs" -> "text/javascript"
    "css" -> "text/css"
    "json" -> "application/json"
    "wasm" -> "application/wasm"
    "svg" -> "image/svg+xml"
    "png" -> "image/png"
    "ico" -> "image/x-icon"
    "woff2" -> "font/woff2"
    "md" -> "text/plain"
    else -> "application/octet-stream"
  }
}

/** Only recover the APK's own startup files. A missing song, cover art, radio
 * response or network request must never restart a running player. */
internal class AppPage(private val entry: String, private val build: Int = BuildConfig.VERSION_CODE) {
  private var retried = false
  val url: String get() = "https://${AppAssets.HOST}/$entry?v=$build" + if (retried) "&retry=1" else ""

  fun startupFile(path: String?, main: Boolean): Boolean {
    if (main) return path == "/$entry"
    return path != null && path.startsWith("/assets/") && path.substringAfterLast('.') in setOf("js", "mjs", "css")
  }

  fun retryOnce(): Boolean {
    if (retried) return false
    retried = true
    return true
  }

  fun reset() { retried = false }
}

internal abstract class AppPageClient(private val page: AppPage) : WebViewClient() {
  protected abstract fun startupFailed(view: WebView)

  // Intercepted 404s need not produce an HTTP callback. The caller verifies
  // the view identity on the main thread to ignore duplicate and stale errors.
  protected fun packaged(view: WebView, request: WebResourceRequest, ctx: Context, fallback: String?): WebResourceResponse {
    val result = AppAssets.serve(ctx, request.url.path ?: "/", fallback)
    if (result.statusCode >= 400) checkFailure(view, request)
    return result
  }

  private fun checkFailure(view: WebView, request: WebResourceRequest) {
    val uri = request.url
    if (uri.scheme == "https" && uri.host == AppAssets.HOST && page.startupFile(uri.path, request.isForMainFrame)) {
      startupFailed(view)
    }
  }

  override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) =
    checkFailure(view, request)

  override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) =
    checkFailure(view, request)
}
