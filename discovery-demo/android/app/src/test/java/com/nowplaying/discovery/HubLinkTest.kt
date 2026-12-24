package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HubLinkTest {
  @Test fun acceptsAnHttpsOrigin() {
    assertEquals("https://jplay.jymedia.cc",HubLink.origin("https://jplay.jymedia.cc/"))
    assertEquals("https://server.example:8443",HubLink.origin("https://server.example:8443"))
  }
  @Test fun rejectsUntrustedAddressForms() {
    for (address in listOf("http://test.example","//host","https://user@host",
        "https://test.example/data","https://test.example?token=1","https://test.example#fragment")) {
      assertTrue(address,runCatching { HubLink.origin(address) }.isFailure)
    }
  }
}
