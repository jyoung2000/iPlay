package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * YT-COOKIES-001 (owner, 2026-12-04: "paste in their YouTube cookies in settings to allow them to play age restricted
 * content and explicit music on YouTube. Ensure the users saved cookies persist and stay"). The three shapes a browser
 * gives: a cookies.txt export, a cookie-editor JSON export, and a copied Cookie header. Only youtube.com cookies are
 * kept, and a paste that is not signed in is refused with a reason. Values are made up; none is a real session.
 */
class YtCookieTextTest {
  private val now = 1_800_000_000_000L
  private val later = (now / 1000) + 86_400 * 300

  private fun netscape(vararg lines: String) = (listOf("# Netscape HTTP Cookie File") + lines).joinToString("\n")
  private fun line(domain: String, name: String, value: String, expires: Long = later, secure: Boolean = true) =
    listOf(domain, if (domain.startsWith(".")) "TRUE" else "FALSE", "/", if (secure) "TRUE" else "FALSE", expires.toString(), name, value).joinToString("\t")

  @Test fun aCookiesTxtExportKeepsOnlyYouTubeCookies() {
    val r = YtCookieText.parse(netscape(
      line(".youtube.com", "SAPISID", "abc/def"),
      line(".youtube.com", "LOGIN_INFO", "xyz:1"),
      "#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t$later\t__Secure-3PSID\tsid3",
      line(".google.com", "SID", "google-only"),
      line("accounts.youtube.com.evil.test", "SAPISID", "spoof"),
      "",
      "# a comment",
    ), now)
    val ok = r as YtCookieText.Parsed.Ok
    assertEquals(3, ok.count)
    assertTrue(ok.signedIn)
    assertFalse("a Google cookie is never stored", ok.text.contains("google-only"))
    assertFalse("a look-alike domain is never stored", ok.text.contains("spoof"))
    assertTrue(ok.text.startsWith("# Netscape HTTP Cookie File\n"))
    assertTrue("HttpOnly cookies keep yt-dlp's marker", ok.text.contains("#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t$later\t__Secure-3PSID\tsid3"))
    assertEquals(later * 1000, ok.authExpiresAt)
  }

  @Test fun aCookieEditorJsonExportIsAccepted() {
    val json = """[
      {"domain":".youtube.com","name":"__Secure-3PAPISID","value":"p3","path":"/","secure":true,"httpOnly":false,"expirationDate":$later.5},
      {"domain":"www.youtube.com","name":"PREF","value":"f6=40000000","path":"/","secure":false,"session":true},
      {"domain":".google.com","name":"NID","value":"nope","path":"/"}
    ]"""
    val ok = YtCookieText.parse(json, now) as YtCookieText.Parsed.Ok
    assertEquals(2, ok.count)
    assertTrue(ok.signedIn)
    assertTrue(ok.text.contains(".youtube.com\tTRUE\t/\tTRUE\t$later\t__Secure-3PAPISID\tp3"))
    assertTrue("a session cookie gets a long life so yt-dlp keeps it", ok.text.contains("www.youtube.com\tFALSE\t/\tFALSE\t"))
    assertFalse(ok.text.contains("nope"))
  }

  @Test fun aCopiedCookieHeaderIsAccepted() {
    val ok = YtCookieText.parse("Cookie: PREF=f6=4; SAPISID=aa/bb; __Secure-1PSID=s1;  LOGIN_INFO=li", now) as YtCookieText.Parsed.Ok
    assertEquals(4, ok.count)
    assertTrue(ok.signedIn)
    assertTrue(ok.text.contains(".youtube.com\tTRUE\t/\tTRUE\t"))
    assertTrue("a value may contain '='", ok.text.contains("\tPREF\tf6=4"))
  }

  @Test fun cookiesThatAreNotSignedInAreRefused() {
    val r = YtCookieText.parse(netscape(line(".youtube.com", "PREF", "f6=4"), line(".youtube.com", "VISITOR_INFO1_LIVE", "v")), now)
    val e = r as YtCookieText.Parsed.Error
    assertTrue(e.message, e.message.contains("not signed in"))
  }

  @Test fun noYouTubeCookiesAtAllIsRefused() {
    val e = YtCookieText.parse(netscape(line(".google.com", "SAPISID", "g")), now) as YtCookieText.Parsed.Error
    assertTrue(e.message, e.message.contains("No YouTube cookies"))
    assertTrue((YtCookieText.parse("   ", now) as YtCookieText.Parsed.Error).message.contains("Paste"))
    assertTrue((YtCookieText.parse("hello there", now) as YtCookieText.Parsed.Error).message.isNotBlank())
  }

  @Test fun expiredSignInCookiesAreRefused() {
    val past = now / 1000 - 60
    val e = YtCookieText.parse(netscape(line(".youtube.com", "SAPISID", "old", expires = past)), now) as YtCookieText.Parsed.Error
    assertTrue(e.message, e.message.contains("expired"))
  }

  @Test fun nothingCanBreakOutOfTheCookieFile() {
    // A tab or line break inside a value would forge another cookie line in the file yt-dlp reads.
    val r = YtCookieText.parse("""[{"domain":".youtube.com","name":"SAPISID","value":"a\tb\n.youtube.com\tTRUE\t/\tTRUE\t0\tX\tY"}]""", now)
    assertTrue(r is YtCookieText.Parsed.Error)
    assertTrue(YtCookieText.parse("x".repeat(YtCookieText.MAX_INPUT + 1), now) is YtCookieText.Parsed.Error)
  }

  @Test fun theStoredFileIsReadBackTheSameWay() {
    val ok = YtCookieText.parse(netscape(line(".youtube.com", "SAPISID", "abc"), line(".youtube.com", "SID", "s")), now) as YtCookieText.Parsed.Ok
    val again = YtCookieText.parse(ok.text, now) as YtCookieText.Parsed.Ok
    assertEquals(ok.text, again.text)
    assertNotNull(YtCookieText.summary(ok.text, now))
    assertNull(YtCookieText.summary("garbage", now))
  }

  // YT-COOKIES-TEST-001: every export shape the owner may paste: Cookie-Editor's cookies.txt with Windows line endings
  // (his own file's shape), the same copy with its tabs turned into spaces, and the JSON shapes of other exporters.
  @Test fun windowsLineEndingsAndTabsTurnedIntoSpacesStillRead() {
    val crlf = netscape(line(".youtube.com", "SAPISID", "a/b"), line(".youtube.com", "PREF", "f6=4")).replace("\n", "\r\n") + "\r\n"
    val ok = YtCookieText.parse(crlf, now) as YtCookieText.Parsed.Ok
    assertEquals(2, ok.count)
    assertFalse(ok.text.contains("\r"))
    val spaced = netscape(line(".youtube.com", "SAPISID", "a/b"), line(".youtube.com", "PREF", "f6=4")).replace("\t", "    ")
    assertEquals(2, (YtCookieText.parse(spaced, now) as YtCookieText.Parsed.Ok).count)
    val noHeader = line(".youtube.com", "SAPISID", "a/b").replace("\t", " ")
    assertEquals(1, (YtCookieText.parse(noHeader, now) as YtCookieText.Parsed.Ok).count)
  }

  @Test fun puppeteerPlaywrightAndSeleniumJsonExportsRead() {
    val pw = """{"cookies":[{"name":"SAPISID","value":"p","domain":".youtube.com","path":"/","expires":$later,"httpOnly":false,"secure":true},
      {"name":"PREF","value":"x","domain":".youtube.com","path":"/","expires":-1}]}"""
    val ok = YtCookieText.parse(pw, now) as YtCookieText.Parsed.Ok
    assertEquals(2, ok.count)
    assertEquals(later * 1000, ok.authExpiresAt)
    val se = """[{"name":"__Secure-3PAPISID","value":"s","domain":".youtube.com","path":"/","expiry":$later,"secure":true}]"""
    assertEquals(1, (YtCookieText.parse(se, now) as YtCookieText.Parsed.Ok).count)
  }
}
