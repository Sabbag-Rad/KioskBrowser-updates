package com.kiosk.browser

import com.kiosk.browser.DiagnosticExporter.Section
import com.kiosk.browser.ErrorLogManager.Category
import com.kiosk.browser.ErrorLogManager.Entry
import com.kiosk.browser.ErrorLogManager.Severity
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.zip.ZipInputStream

class DiagnosticExporterTest {

    private val gb = 1L shl 30

    private fun snapshot(battery: DeviceMonitor.Battery? = null, ramAvail: Long = gb, free: Long = 3 * gb) = DeviceMonitor.Snapshot(
        manufacturer = "Amlogic", model = "TVBox X96", androidVersion = "9", apiLevel = 28, appVersion = "1.6",
        webView = "com.google.android.webview 124", deviceUptimeMs = 3_600_000, appUptimeMs = 600_000,
        ramTotal = 2 * gb, ramAvailable = ramAvail, lowMemory = false, storageTotal = 8 * gb, storageFree = free,
        cacheBytes = 5_000_000, battery = battery, thermalStatus = null,
    )

    private val errorEntry = Entry(
        "e1", 1_800_000_000_000, Category.HTTP, Severity.ERROR, "HTTP 500 · POST api/ventas",
        url = "https://t.test/api?token=SECRETO", code = "500", details = "body password=1234",
    )
    private val warningEntry = Entry("w1", 1_800_000_000_000, Category.NETWORK, Severity.WARNING, "Se perdió la conexión")

    private fun report(selected: List<Entry>) = DiagnosticExporter.Report(
        generatedAt = 1_800_000_000_000, device = snapshot(), connectivity = ConnectivityMonitor.State.ONLINE,
        transport = "Wi-Fi", serverCheck = null, targetUrl = "https://turnero.test/check-in?sede=3&token=abc#x",
        browserState = "Funcionando", lastEngineError = null, selected = selected,
    )

    @Test
    fun soloSeccionesYRegistrosElegidos() {
        val r = report(listOf(errorEntry, warningEntry))
        // Solo errores: la advertencia seleccionada queda fuera.
        val onlyErrors = DiagnosticExporter.entries(r, setOf(Section.ERRORS))
        assertEquals(listOf("e1"), onlyErrors.map { it.id })

        val json = JSONObject(DiagnosticExporter.toJson(r, setOf(Section.ERRORS, Section.WARNINGS, Section.MEMORY)))
        assertEquals(2, json.getJSONArray("records").length())
        assertTrue(json.has("memory"))
        assertFalse(json.has("storage") || json.has("connectivity") || json.has("webview"))
    }

    @Test
    fun diagnosticoSinRegistros() {
        val r = report(emptyList())
        val all = Section.entries.toSet()
        assertEquals(0, JSONObject(DiagnosticExporter.toJson(r, all)).getJSONArray("records").length())
        assertTrue(DiagnosticExporter.toTxt(r, all).contains("Sin registros de errores."))
        assertTrue(DiagnosticExporter.summary(r, all).last().contains("Sin registros"))
    }

    @Test
    fun noSalenDatosSensibles() {
        val r = report(listOf(errorEntry))
        val all = Section.entries.toSet()
        for (out in listOf(DiagnosticExporter.toTxt(r, all), DiagnosticExporter.toJson(r, all))) {
            assertFalse(out.contains("SECRETO"))
            assertFalse(out.contains("1234"))
            assertFalse(out.contains("sede=3")) // la URL del turnero va sin parámetros
            assertFalse(out.contains("token=abc"))
            assertTrue(out.contains("https://turnero.test/check-in") || out.contains("https:\\/\\/turnero.test\\/check-in"))
        }
    }

    @Test
    fun nombreYZip() {
        assertTrue(DiagnosticExporter.baseName(1_800_000_000_000).matches(Regex("KioskBrowser_Diagnostic_\\d{4}-\\d{2}-\\d{2}_\\d{4}")))
        val bytes = ByteArrayOutputStream().also { DiagnosticExporter.writeZip(it, "diag", "texto", "{}") }.toByteArray()
        val names = mutableListOf<String>()
        ZipInputStream(ByteArrayInputStream(bytes)).use { z ->
            while (true) names += (z.nextEntry ?: break).name
        }
        assertEquals(listOf("diag.txt", "diag.json"), names)
    }

    @Test
    fun umbralesDelMonitor() {
        assertEquals(DeviceMonitor.Level.OK, DeviceMonitor.ramLevel(snapshot(ramAvail = gb))) // 50 % usado
        assertEquals(DeviceMonitor.Level.WARNING, DeviceMonitor.ramLevel(snapshot(ramAvail = (0.3 * gb).toLong()))) // 85 %
        assertEquals(DeviceMonitor.Level.CRITICAL, DeviceMonitor.ramLevel(snapshot(ramAvail = (0.1 * gb).toLong()))) // 95 %
        assertEquals(DeviceMonitor.Level.WARNING, DeviceMonitor.storageLevel(snapshot(free = (0.8 * gb).toLong()))) // 10 % libre
        assertEquals(DeviceMonitor.Level.CRITICAL, DeviceMonitor.storageLevel(snapshot(free = 100L shl 20))) // < 200 MB
        // TV Box sin batería: no se inventan valores.
        assertEquals(DeviceMonitor.Level.UNAVAILABLE, DeviceMonitor.batteryLevel(null))
        assertEquals(DeviceMonitor.Level.UNAVAILABLE, DeviceMonitor.temperatureLevel(null))
        assertEquals(DeviceMonitor.Level.CRITICAL, DeviceMonitor.batteryLevel(DeviceMonitor.Battery(5, "Sin cargar", 30.0)))
        assertEquals(DeviceMonitor.Level.WARNING, DeviceMonitor.temperatureLevel(47.0))
        assertEquals("1 h 0 min", DeviceMonitor.formatUptime(3_600_000))
        assertTrue(DiagnosticExporter.toTxt(report(emptyList()), setOf(Section.DEVICE)).contains("No disponible (equipo sin batería)"))
    }
}
