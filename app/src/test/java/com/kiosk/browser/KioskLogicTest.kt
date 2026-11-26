package com.kiosk.browser

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KioskLogicTest {

    @Test
    fun registroOcultaCredenciales() {
        val json = ErrorLogManager.redactBody("""{"usuario":"ana","password":"secreta123","Token":"abc"}""")
        assertFalse(json.contains("secreta123"))
        assertFalse(json.contains("\"abc\""))
        assertTrue(json.contains("\"usuario\":\"ana\""))

        val form = ErrorLogManager.redactBody("user=ana&pass=1234&sede=3")
        assertEquals("user=ana&pass=***&sede=3", form)

        assertEquals("Bearer eyJ…***", ErrorLogManager.redactHeader("Authorization", "Bearer eyJhbGciOiJIUzI1NiJ9.x.y"))
        assertEquals("application/json", ErrorLogManager.redactHeader("Content-Type", "application/json"))
    }

    @Test
    fun parametrosVaciosNoSeEnvian() {
        assertEquals(mapOf("sede" to "3", "caja" to "2"), ConfigManager.buildParams("3", " ", "caja=2\nvacio=\n=x"))
        assertEquals(mapOf("kiosk_id" to "K1"), ConfigManager.buildParams("", "K1", ""))
    }
}
