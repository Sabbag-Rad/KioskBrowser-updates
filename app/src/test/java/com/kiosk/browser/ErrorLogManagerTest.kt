package com.kiosk.browser

import com.kiosk.browser.ErrorLogManager.Category
import com.kiosk.browser.ErrorLogManager.Entry
import com.kiosk.browser.ErrorLogManager.Filter
import com.kiosk.browser.ErrorLogManager.Policy
import com.kiosk.browser.ErrorLogManager.Severity
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar
import java.util.TimeZone

class ErrorLogManagerTest {

    private val day = 86_400_000L
    private val now = 1_800_000_000_000L

    private fun entry(id: String, ageDays: Int, cat: Category, sev: Severity, desc: String) =
        Entry(id, now - ageDays * day, cat, sev, desc, url = "https://x.test/$id", code = "500", details = "detalle $id")

    private val sample = listOf(
        entry("a", 40, Category.NETWORK, Severity.ERROR, "Fallo de red · GET api/ventas"),
        entry("b", 10, Category.HTTP, Severity.WARNING, "HTTP 404 · GET api/clientes"),
        entry("c", 2, Category.RENDERER, Severity.CRITICAL, "El motor de la página falló"),
        entry("d", 0, Category.HTTP, Severity.ERROR, "HTTP 500 · POST api/ventas"),
    )

    @Test
    fun filtrosSimultaneos() {
        assertEquals(4, ErrorLogManager.filter(sample, Filter()).size)
        // Categoría + gravedad + texto a la vez.
        val f = Filter(category = Category.HTTP, severity = Severity.ERROR, query = "VENTAS")
        assertEquals(listOf("d"), ErrorLogManager.filter(sample, f).map { it.id })
        // Rango de fechas (ambos extremos incluidos).
        val range = Filter(from = now - 10 * day, to = now - 2 * day)
        assertEquals(listOf("b", "c"), ErrorLogManager.filter(sample, range).map { it.id })
        assertEquals(3, Filter(from = 1, category = Category.DNS, query = "x").activeCount)
    }

    @Test
    fun politicaDeConservacion() {
        // 30 días: se va "a" (40 días). Máximo 2: quedan los 2 más recientes.
        assertEquals(listOf("b", "c", "d"), ErrorLogManager.applyPolicy(sample, Policy(1000, 30), now).map { it.id })
        assertEquals(listOf("c", "d"), ErrorLogManager.applyPolicy(sample, Policy(2, 0), now).map { it.id })
        // Sin límite de días y máximo amplio: no se borra nada reciente.
        assertEquals(4, ErrorLogManager.applyPolicy(sample, Policy(2000, 0), now).size)
    }

    @Test
    fun topeDeBytesBorraPrimeroLoMasAntiguo() {
        val lines = listOf("aaaa", "bbbb", "cccc") // 5 bytes cada una con el salto de línea
        assertEquals(listOf("bbbb", "cccc"), ErrorLogManager.capBytes(lines, 10))
        assertEquals(lines, ErrorLogManager.capBytes(lines, 15))
    }

    @Test
    fun entradaSobreviveIdaYVueltaJson() {
        val e = sample[2]
        assertEquals(e, Entry.fromJson(JSONObject(e.toJson().toString())))
    }

    @Test
    fun noGuardaCookiesNiTokensEnUrls() {
        assertEquals("***", ErrorLogManager.redactHeader("Cookie", "JSESSIONID=abc123; usuario=ana"))
        assertEquals("***", ErrorLogManager.redactHeader("Set-Cookie", "sid=1"))
        val url = ErrorLogManager.redactBody("https://x.test/a?token=SECRETO&sede=3&pin=1234")
        assertFalse(url.contains("SECRETO") || url.contains("1234"))
        assertTrue(url.contains("sede=3"))
        assertEquals("x.test/api/ventas", ErrorLogManager.shortUrl("https://x.test/api/ventas?token=1#f"))
    }

    @Test
    fun fechaDelSelectorEsElDiaLocal() {
        val utcMidnight = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(2026, Calendar.NOVEMBER, 20)
        }.timeInMillis
        val start = Calendar.getInstance().apply { timeInMillis = ErrorLogManager.localDay(utcMidnight, endOfDay = false) }
        val end = Calendar.getInstance().apply { timeInMillis = ErrorLogManager.localDay(utcMidnight, endOfDay = true) }
        assertEquals(20, start.get(Calendar.DAY_OF_MONTH))
        assertEquals(0, start.get(Calendar.HOUR_OF_DAY))
        assertEquals(20, end.get(Calendar.DAY_OF_MONTH))
        assertEquals(23, end.get(Calendar.HOUR_OF_DAY))
        assertEquals(999, end.get(Calendar.MILLISECOND))
    }
}
