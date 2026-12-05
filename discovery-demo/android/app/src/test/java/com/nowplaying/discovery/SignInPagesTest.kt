package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** YT-SIGNIN-001: the in-app YouTube sign-in screen's rules. Values are made up. */
class SignInPagesTest {
  @Test fun onlyGoogleAndYouTubePagesOverHttps() {
    for (u in listOf(SignInPages.START, "https://accounts.google.co.uk/x", "https://m.youtube.com/", "https://consent.youtube.com/m", "https://ssl.gstatic.com/a.js")) assertTrue(u, SignInPages.allowed(u))
    for (u in listOf("http://accounts.google.com/", "https://evil.com/?google.com", "https://google.com.evil.test/", "https://youtube.com.evil.test/", "intent://x#Intent;end", "file:///sdcard/x")) assertFalse(u, SignInPages.allowed(u))
  }

  @Test fun signedInOnceASignInCookieIsThere() {
    assertFalse(SignInPages.signedIn("PREF=f6=4; VISITOR_INFO1_LIVE=x"))
    assertTrue(SignInPages.signedIn("PREF=f6=4; SAPISID=a/b; SID=c"))
    assertTrue(SignInPages.signedIn("__Secure-3PAPISID=z"))
  }

  @Test fun theCapturedHeaderIsAPasteJPlayAlreadyReads() {
    val ok = YtCookieText.parse("PREF=f6=4; SAPISID=a/b; __Secure-3PSID=c", 1_800_000_000_000L) as YtCookieText.Parsed.Ok
    assertEquals(3, ok.count)
    assertTrue(ok.text.contains(".youtube.com\tTRUE\t/\tTRUE"))
  }

  @Test fun presentsAsThePhonesChrome() {
    val wv = "Mozilla/5.0 (Linux; Android 16; SM-S918U Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/142.0.7444.59 Mobile Safari/537.36"
    assertEquals("Mozilla/5.0 (Linux; Android 16; SM-S918U Build/BP2A) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.59 Mobile Safari/537.36", SignInPages.chromeAgent(wv))
  }

  @Test fun readsChromesMajorVersion() {
    assertEquals("142", SignInPages.chromeMajor("Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.7444.59 Mobile Safari/537.36"))
    assertEquals(null, SignInPages.chromeMajor("Firefox/140.0"))
  }
}
