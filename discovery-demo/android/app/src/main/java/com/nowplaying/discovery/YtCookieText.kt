package com.nowplaying.discovery

import org.json.JSONArray
import org.json.JSONObject

/**
 * YT-COOKIES-001: the listener's pasted YouTube cookies, turned into the cookies.txt yt-dlp reads with `--cookies`.
 *
 * Accepts the three shapes a browser gives: a cookies.txt export (Netscape format, from an extension such as
 * "Get cookies.txt LOCALLY"), a JSON export (Cookie-Editor, EditThisCookie) and a copied `Cookie:` request header.
 * Only cookies for youtube.com and its subdomains are kept, so a whole-browser export never stores Google, bank or any
 * other site's sessions. A paste without a YouTube sign-in cookie is refused: it could not play an age-restricted song.
 *
 * Pure (no Android), so the JVM tests cover it. Mirrored by windows/yt-cookies.cjs (`parseCookies`).
 */
object YtCookieText {
  const val MAX_INPUT = 1_000_000
  private const val HEADER = "# Netscape HTTP Cookie File"
  /** yt-dlp is signed in when one of these is present (it signs requests with the *APISID cookie). */
  private val AUTH = setOf("SAPISID", "__Secure-3PAPISID", "__Secure-1PAPISID")
  private val NAME = Regex("^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$")
  /** Long life for a cookie that came without one (a header, a browser session cookie): about 400 days. */
  private const val SESSION_LIFE_S = 400L * 86_400

  data class Cookie(val domain: String, val path: String, val secure: Boolean, val expires: Long, val name: String, val value: String, val httpOnly: Boolean)

  sealed class Parsed {
    /** [text] is the cookies.txt to store; [authExpiresAt] the earliest sign-in cookie expiry in ms, null if none set. */
    data class Ok(val text: String, val count: Int, val signedIn: Boolean, val authExpiresAt: Long?) : Parsed()
    data class Error(val message: String) : Parsed()
  }

  fun parse(input: String, nowMs: Long): Parsed {
    if (input.length > MAX_INPUT) return Parsed.Error("That is too much text for YouTube cookies. Export only youtube.com.")
    val raw = input.trim().removePrefix("\uFEFF")
    if (raw.isEmpty()) return Parsed.Error("Paste your YouTube cookies first.")
    val all = when {
      raw.startsWith("[") || raw.startsWith("{") -> fromJson(raw)
      raw.startsWith("#") || raw.lineSequence().any { netscapeFields(it.trimEnd('\r')) != null } -> fromNetscape(raw)
      raw.contains('=') -> fromHeader(raw, nowMs)
      else -> null
    } ?: return Parsed.Error("These are not cookies jPlay can read. Paste a cookies.txt export, a JSON cookie export or a Cookie header.")
    if (all.any { it.value.any { ch -> ch == '\t' || ch == '\n' || ch == '\r' } || !NAME.matches(it.name) }) {
      return Parsed.Error("A cookie in that paste is malformed. Export the cookies again.")
    }
    val nowS = nowMs / 1000
    val kept = all.filter { youtube(it.domain) && it.value.length <= 8192 }.distinctBy { Triple(it.domain, it.path, it.name) }
      .map { withLife(it, nowMs) }
    if (kept.isEmpty()) return Parsed.Error("No YouTube cookies were found. Export them while youtube.com is open.")
    val auth = kept.filter { it.name in AUTH }
    if (auth.isEmpty()) return Parsed.Error("These cookies are not signed in to YouTube. Sign in at youtube.com, then export them again.")
    val live = auth.filter { it.expires == 0L || it.expires > nowS }
    if (live.isEmpty()) return Parsed.Error("These YouTube cookies have expired. Sign in at youtube.com, then export them again.")
    val text = buildString {
      append(HEADER).append('\n')
      for (c in kept) {
        if (c.httpOnly) append("#HttpOnly_")
        append(c.domain).append('\t').append(if (c.domain.startsWith(".")) "TRUE" else "FALSE").append('\t')
        append(c.path).append('\t').append(if (c.secure) "TRUE" else "FALSE").append('\t')
        append(c.expires).append('\t').append(c.name).append('\t').append(c.value).append('\n')
      }
    }
    val expiry = live.map { it.expires }.filter { it > 0 }.minOrNull()?.let { it * 1000 }
    return Parsed.Ok(text, kept.size, signedIn = true, authExpiresAt = expiry)
  }

  /** What Settings may show about stored cookies (never a value); null when [text] is not a usable cookie file. */
  fun summary(text: String, nowMs: Long): Parsed.Ok? = parse(text, nowMs) as? Parsed.Ok

  private fun youtube(domain: String): Boolean {
    val d = domain.removePrefix(".").lowercase()
    return d == "youtube.com" || d.endsWith(".youtube.com")
  }

  private fun fromNetscape(raw: String): List<Cookie>? {
    val out = mutableListOf<Cookie>()
    for (l in raw.lineSequence()) {
      var line = l.trimEnd('\r')
      var httpOnly = false
      if (line.startsWith("#HttpOnly_")) { httpOnly = true; line = line.removePrefix("#HttpOnly_") }
      if (line.isBlank() || line.startsWith("#")) continue
      val f = netscapeFields(line) ?: return null
      val expires = f[4].trim().toDoubleOrNull()?.toLong() ?: return null
      out += Cookie(f[0].trim(), f[2].trim().ifEmpty { "/" }, f[3].trim().equals("TRUE", true), expires.coerceAtLeast(0), f[5].trim(), f[6], httpOnly)
    }
    return out
  }

  /**
   * A cookies.txt line's seven fields. Tabs normally; a copy that turned the tabs into spaces (some viewers and
   * chat apps do) still has exactly seven space-separated fields, since no field holds a space.
   */
  private fun netscapeFields(line: String): List<String>? {
    val tabs = line.split('\t')
    if (tabs.size == 7) return tabs
    val words = line.trim().split(Regex("\\s+"))
    return words.takeIf { it.size == 7 && it[4].toDoubleOrNull() != null && it[0].contains('.') }
  }

  private fun fromJson(raw: String): List<Cookie>? = runCatching {
    val arr = if (raw.startsWith("[")) JSONArray(raw) else JSONObject(raw).optJSONArray("cookies") ?: return null
    (0 until arr.length()).map { i ->
      val o = arr.getJSONObject(i)
      // Cookie-Editor / EditThisCookie say expirationDate; Puppeteer and Playwright say expires (-1 = session);
      // Selenium says expiry.
      val at = listOf("expirationDate", "expires", "expiry").firstNotNullOfOrNull { k -> o.opt(k) as? Number }?.toDouble() ?: 0.0
      val expires = if (o.optBoolean("session", false) || at <= 0) 0L else at.toLong()
      Cookie(o.getString("domain").trim(), o.optString("path", "/").ifEmpty { "/" }, o.optBoolean("secure", false), expires,
        o.getString("name").trim(), o.getString("value"), o.optBoolean("httpOnly", false))
    }
  }.getOrNull()

  private fun fromHeader(raw: String, nowMs: Long): List<Cookie>? {
    val body = raw.removePrefix("Cookie:").removePrefix("cookie:").trim()
    if (body.contains('\n')) return null
    val expires = nowMs / 1000 + SESSION_LIFE_S
    return body.split(';').map { it.trim() }.filter { it.isNotEmpty() }.map { pair ->
      val eq = pair.indexOf('=')
      if (eq <= 0) return null
      Cookie(".youtube.com", "/", true, expires, pair.substring(0, eq).trim(), pair.substring(eq + 1).trim(), false)
    }
  }

  /** A session cookie (expiry 0) is written with a long life: yt-dlp would otherwise drop it from the file it saves. */
  private fun withLife(c: Cookie, nowMs: Long): Cookie = if (c.expires == 0L) c.copy(expires = nowMs / 1000 + SESSION_LIFE_S) else c
}
