package com.nowplaying.discovery

import org.junit.Assert.*
import org.junit.Test

class AppPageTest {
  @Test fun bothEntriesChangeWithBuildWithoutChangingStorageOrigin() {
    for (file in listOf("index.html", "car.html")) {
      val page = AppPage(file, 203)
      assertEquals("https://appassets.androidplatform.net/$file?v=203", page.url)
      assertNotEquals(page.url, AppPage(file, 204).url)
      assertTrue(page.startupFile("/$file", true))
      assertFalse(page.startupFile("/$file", false))
      assertFalse(page.startupFile("/another.html", true))
      assertTrue(AppAssets.NO_STORE.contains("no-store"))
    }
  }

  @Test fun pageGetsOneFreshRetryUntilManualRetryOrSuccessfulStart() {
    val phone = AppPage("index.html", 203)
    val car = AppPage("car.html", 203)
    val first = phone.url
    assertTrue(phone.retryOnce())
    assertEquals("$first&retry=1", phone.url)
    repeat(4) { assertFalse(phone.retryOnce()) }
    assertTrue(car.retryOnce())
    phone.reset()
    assertEquals(first, phone.url)
    assertTrue(phone.retryOnce())
    assertFalse(car.retryOnce())
  }

  @Test fun onlyBundledScriptsAndStylesCanTriggerSubresourceRecovery() {
    val page = AppPage("index.html", 203)
    for (ext in listOf("js", "mjs", "css")) assertTrue(page.startupFile("/assets/chunk-123.$ext", false))
    for (path in listOf(null, "/local-audio", "/radio-native", "/assets/cover.png", "/outside.js", "/assets/model.wasm")) {
      assertFalse(page.startupFile(path, false))
    }
  }
}
