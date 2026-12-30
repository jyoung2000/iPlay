package com.nowplaying.discovery

import android.content.Intent
import android.content.pm.PackageManager
import android.service.media.MediaBrowserService
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.xmlpull.v1.XmlPullParser

/** Check the installed package, including merged manifest filters and compiled XML. */
class AndroidAutoRegistrationTest {
  @Suppress("DEPRECATION") // The integer flag overloads also work on Android 8.
  @Test fun advertisesAnExportedMediaBrowserAndCarDescriptor() {
    val app = InstrumentationRegistry.getInstrumentation().targetContext
    val pm = app.packageManager
    val intent = Intent(MediaBrowserService.SERVICE_INTERFACE).setPackage(app.packageName)
    val service = pm.queryIntentServices(intent, 0).single().serviceInfo
    assertEquals(PlaybackService::class.java.name, service.name)
    assertTrue(service.enabled && service.exported)
    val info = pm.getApplicationInfo(app.packageName, PackageManager.GET_META_DATA)
    val descriptor = requireNotNull(info.loadXmlMetaData(pm, "com.google.android.gms.car.application"))
    descriptor.use { xml ->
      var media = false
      while (xml.next() != XmlPullParser.END_DOCUMENT) {
        if (xml.eventType != XmlPullParser.START_TAG) continue
        if (xml.depth == 1) assertEquals("automotiveApp", xml.name)
        if (xml.depth == 2 && xml.name == "uses" &&
            xml.getAttributeValue(null, "name") == "media") media = true
      }
      assertTrue("Android Auto must be able to discover the media capability", media)
    }
  }
}
