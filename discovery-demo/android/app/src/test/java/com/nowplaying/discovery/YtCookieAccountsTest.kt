package com.nowplaying.discovery

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class YtCookieAccountsTest {
  @get:Rule val tmp = TemporaryFolder()
  private val now = 1_800_000_000_000L
  private val vault = object : YtCookieStore.Vault {
    override fun encrypt(plain: ByteArray) = byteArrayOf(1) + plain.map { (it.toInt() xor 0x5A).toByte() }
    override fun decrypt(sealed: ByteArray): ByteArray {
      require(sealed.isNotEmpty() && sealed[0] == 1.toByte())
      return sealed.drop(1).map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
    }
  }
  private fun accounts() = YtCookieAccounts(tmp.root, vault) { now }

  @Test fun accountsPersistIndependentlyAndCanEachBeRemoved() {
    val s = accounts()
    assertNull(s.save("SAPISID=legacy-one").second)
    assertEquals("accountA1", s.select("accountA1"))
    assertNull(s.save("SAPISID=alpha-one; SID=alpha", "accountA1").second)
    assertNull(s.save("SAPISID=bravo-two; SID=bravo", "accountB2").second)
    assertTrue(s.status("accountA1").saved)
    assertTrue(s.status("accountB2").saved)
    val reopened = accounts()
    assertEquals("accountA1", reopened.active())
    assertTrue(reopened.status("accountA1").saved)
    assertTrue(reopened.status("accountB2").saved)
    var text = ""
    reopened.withFile { path -> text = java.io.File(path!!).readText() }
    assertTrue(text.contains("alpha-one"))
    reopened.clear("accountA1")
    assertFalse(reopened.status("accountA1").saved)
    assertTrue(reopened.status("accountB2").saved)
    assertTrue(reopened.status().saved == false || reopened.active() == "accountB2")
    reopened.select(null)
    assertTrue("legacy remains", reopened.status().saved)
  }
}
