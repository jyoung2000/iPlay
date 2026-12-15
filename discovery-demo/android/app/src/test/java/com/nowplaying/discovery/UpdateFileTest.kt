package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test
import java.io.File

class UpdateFileTest {
  private val file = UpdateFile("v0.20.100-rc.1", "0.20.100", 163, "jplay-0.20.100-vc163-arm64.apk", 3,
    "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")

  @Test fun onlyNewCompatibleOfficialAssets() {
    assertEquals("https://github.com/jyoung2000/iPlay/releases/download/v0.20.100-rc.1/jplay-0.20.100-vc163-arm64.apk",
      file.url(162, true).toString())
    assertEquals("github.com", file.copy(name = "jplay-0.20.100-vc163-universal.apk").url(162, false).host)
    assertThrows(IllegalArgumentException::class.java) { file.url(163, true) }
    assertThrows(IllegalArgumentException::class.java) { file.url(162, false) }
    for (bad in listOf(file.copy(tag = "v0.20.100/../../other"), file.copy(name = "bad.apk"),
        file.copy(code = 164), file.copy(digest = "abc"), file.copy(size = Long.MAX_VALUE))) {
      assertThrows(IllegalArgumentException::class.java) { bad.url(162, true) }
    }
  }

  @Test fun checksBytesBeforeAllowingInstall() {
    val tmp = File.createTempFile("update", ".apk")
    try {
      var progress = 0
      file.copyVerified("abc".byteInputStream(), tmp) { progress = it }
      assertEquals(100, progress)
      assertEquals("abc", tmp.readText())
      for (bad in listOf("ab", "abcx", "xyz")) {
        assertThrows(IllegalArgumentException::class.java) { file.copyVerified(bad.byteInputStream(), tmp) {} }
      }
    } finally { tmp.delete() }
  }
}
