package com.kiosk.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateManagerTest {

    @Test
    fun isNewer_comparaPartesNumericas() {
        assertTrue(UpdateManager.isNewer("1.7", "1.6"))
        assertTrue(UpdateManager.isNewer("1.10", "1.9"))
        assertFalse(UpdateManager.isNewer("1.7", "1.7.0"))
        assertFalse(UpdateManager.isNewer("1.6", "1.7"))
        assertTrue(UpdateManager.isNewer("v1.8", "1.7"))
        assertTrue(UpdateManager.isNewer("1.8-beta", "1.7"))
    }

    private fun json(assets: String) = """
        {"url":"https://api.github.com/repos/x/y/releases/1","tag_name":"v1.8","name":"KioskBrowser 1.8",
         "body":"- Nuevo\r\n- Arreglos","published_at":"2026-03-01T15:04:05Z",
         "assets":[$assets]}
    """.trimIndent()

    @Test
    fun parseRelease_tomaElPrimerApk() {
        val r = UpdateManager.parseRelease(
            json(
                """{"name":"notas.txt","size":10,"browser_download_url":"https://x/notas.txt"},
                   {"name":"KioskBrowser-v1.8.apk","size":4200000,"browser_download_url":"https://x/KioskBrowser-v1.8.apk","digest":"sha256:abc123"}"""
            )
        )
        assertNotNull(r)
        r!!
        assertEquals("1.8", r.version)
        assertEquals("KioskBrowser 1.8", r.title)
        assertEquals("2026-03-01T15:04:05Z", r.publishedAt)
        assertEquals("https://x/KioskBrowser-v1.8.apk", r.apkUrl)
        assertEquals(4200000L, r.apkSize)
        assertEquals("abc123", r.sha256)
    }

    @Test
    fun parseRelease_sinDigestYSinApk() {
        val sinDigest = UpdateManager.parseRelease(
            json("""{"name":"a.apk","size":1,"browser_download_url":"https://x/a.apk"}""")
        )
        assertNull(sinDigest!!.sha256)
        assertNull(UpdateManager.parseRelease(json("""{"name":"notas.txt","size":10,"browser_download_url":"https://x/n.txt"}""")))
    }
}
