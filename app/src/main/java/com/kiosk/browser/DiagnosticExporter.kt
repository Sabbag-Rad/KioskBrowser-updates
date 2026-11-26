package com.kiosk.browser

import com.kiosk.browser.ErrorLogManager.Entry
import com.kiosk.browser.ErrorLogManager.Severity
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * Informe de diagnóstico (TXT, JSON o ZIP con ambos). Usa los registros de ErrorLogManager: solo los que el
 * administrador seleccionó, y solo las secciones que marcó. Nunca incluye PIN, cookies, tokens, contenido
 * de formularios, parámetros de URL ni datos del almacenamiento de la página.
 */
object DiagnosticExporter {

    enum class Section(val label: String) {
        ERRORS("Errores seleccionados"),
        WARNINGS("Advertencias seleccionadas"),
        DEVICE("Información del dispositivo"),
        APP("Información de la aplicación"),
        CONNECTIVITY("Estado de conectividad"),
        STORAGE("Almacenamiento"),
        MEMORY("Memoria"),
        WEBVIEW("WebView"),
    }

    data class Report(
        val generatedAt: Long,
        val device: DeviceMonitor.Snapshot,
        val connectivity: ConnectivityMonitor.State,
        val transport: String?,
        val serverCheck: ConnectivityMonitor.ServerCheck?,
        val targetUrl: String,
        val browserState: String,
        val lastEngineError: Entry?,
        val selected: List<Entry>,
    )

    /** Categorías que indican un problema del motor de la página. */
    val ENGINE_CATEGORIES = setOf(
        ErrorLogManager.Category.RENDERER, ErrorLogManager.Category.LOAD, ErrorLogManager.Category.STARTUP,
    )

    private fun time(ms: Long) = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(ms))

    fun baseName(ms: Long) = "KioskBrowser_Diagnostic_" + SimpleDateFormat("yyyy-MM-dd_HHmm", Locale.US).format(Date(ms))

    /** Sin parámetros ni fragmento: la sede, el ID o cualquier token no salen del equipo. */
    fun cleanUrl(url: String) = url.substringBefore('#').substringBefore('?')

    /** Solo los registros seleccionados cuya gravedad corresponde a las secciones marcadas, otra vez sin datos sensibles. */
    fun entries(r: Report, sections: Set<Section>): List<Entry> = r.selected.filter {
        if (it.severity == Severity.WARNING) Section.WARNINGS in sections else Section.ERRORS in sections
    }.map {
        it.copy(
            description = ErrorLogManager.redactBody(it.description),
            url = ErrorLogManager.redactBody(it.url),
            details = ErrorLogManager.redactBody(it.details),
        )
    }

    fun formatBytes(b: Long): String {
        if (b < 1024) return "$b B"
        val units = listOf("KB", "MB", "GB", "TB")
        var v = b / 1024.0
        var i = 0
        while (v >= 1024 && i < units.lastIndex) {
            v /= 1024
            i++
        }
        return String.format(Locale.US, "%.1f %s", v, units[i])
    }

    private fun battery(d: DeviceMonitor.Snapshot): String {
        val b = d.battery ?: return "No disponible (equipo sin batería)"
        return listOfNotNull(
            b.percent?.let { "$it %" } ?: "nivel no disponible",
            b.charging,
            b.tempC?.let { "$it °C" } ?: "temperatura no disponible",
        ).joinToString(" · ")
    }

    private fun server(r: Report) =
        r.serverCheck?.let { "${it.status.label} (${it.detail}, ${time(it.time)})" } ?: "No comprobado"

    /** Líneas para la pantalla de confirmación previa a compartir. */
    fun summary(r: Report, sections: Set<Section>): List<String> {
        val records = entries(r, sections)
        return buildList {
            add("Datos generales: aplicación, versión, fecha, fabricante, modelo y versión de Android")
            Section.entries.filter { it != Section.ERRORS && it != Section.WARNINGS && it in sections }.forEach { add(it.label) }
            add(
                if (records.isEmpty()) "Sin registros de errores"
                else "${records.size} registros seleccionados (${records.count { it.severity != Severity.WARNING }} errores, " +
                    "${records.count { it.severity == Severity.WARNING }} advertencias)"
            )
        }
    }

    fun toTxt(r: Report, sections: Set<Section>): String = buildString {
        val d = r.device
        fun section(title: String) = append("\n== $title ==\n")
        fun line(k: String, v: String) = append("$k: $v\n")

        append("DIAGNÓSTICO DE KIOSKBROWSER\n")
        line("Generado", time(r.generatedAt))
        line("Aplicación", "KioskBrowser ${d.appVersion}")
        line("Dispositivo", "${d.manufacturer} ${d.model}")
        line("Android", "${d.androidVersion} (API ${d.apiLevel})")

        if (Section.DEVICE in sections) {
            section("Información del dispositivo")
            line("Fabricante", d.manufacturer)
            line("Modelo", d.model)
            line("Tiempo desde el inicio del equipo", DeviceMonitor.formatUptime(d.deviceUptimeMs))
            line("Batería", battery(d))
            line("Estado térmico del sistema", d.thermalStatus ?: "No disponible")
        }
        if (Section.APP in sections) {
            section("Información de la aplicación")
            line("Versión", d.appVersion)
            line("Funcionando desde hace", DeviceMonitor.formatUptime(d.appUptimeMs))
            line("URL del turnero (sin parámetros)", cleanUrl(r.targetUrl))
        }
        if (Section.MEMORY in sections) {
            section("Memoria")
            line("RAM total", formatBytes(d.ramTotal))
            line("RAM disponible", formatBytes(d.ramAvailable))
            line("RAM usada (aprox.)", "${formatBytes(d.ramUsed)} (${d.ramUsedPct} %)")
            line("Estado", DeviceMonitor.ramLevel(d).label)
        }
        if (Section.STORAGE in sections) {
            section("Almacenamiento")
            line("Total", formatBytes(d.storageTotal))
            line("Libre", "${formatBytes(d.storageFree)} (${d.storageFreePct} %)")
            line("Usado", formatBytes(d.storageUsed))
            line("Caché de la app", d.cacheBytes?.let(::formatBytes) ?: "No disponible")
            line("Estado", DeviceMonitor.storageLevel(d).label)
        }
        if (Section.CONNECTIVITY in sections) {
            section("Conectividad")
            line("Estado de red", r.connectivity.label)
            line("Tipo de conexión", r.transport ?: "Ninguna")
            line("Acceso a Internet", if (r.connectivity == ConnectivityMonitor.State.ONLINE) "Sí" else "No")
            line("Servidor del turnero", server(r))
        }
        if (Section.WEBVIEW in sections) {
            section("WebView")
            line("Versión del motor", d.webView)
            line("Estado del navegador", r.browserState)
            line("Último error del motor", r.lastEngineError?.let { "${time(it.time)} · ${it.category.label} · ${ErrorLogManager.redactBody(it.description)}" } ?: "Ninguno")
        }
        val records = entries(r, sections)
        section("Registros seleccionados (${records.size})")
        if (records.isEmpty()) append("Sin registros de errores.\n")
        records.forEach { append("\n").append(ErrorLogManager.detailText(it)) }
    }

    fun toJson(r: Report, sections: Set<Section>): String {
        val d = r.device
        val o = JSONObject()
            .put("generatedAt", time(r.generatedAt))
            .put("sections", JSONArray(sections.map { it.name }))
            .put(
                "general", JSONObject()
                    .put("app", "KioskBrowser").put("appVersion", d.appVersion)
                    .put("manufacturer", d.manufacturer).put("model", d.model)
                    .put("androidVersion", d.androidVersion).put("apiLevel", d.apiLevel),
            )
        if (Section.DEVICE in sections) {
            o.put(
                "device", JSONObject()
                    .put("uptimeMs", d.deviceUptimeMs)
                    .put("battery", d.battery?.let {
                        JSONObject().put("percent", it.percent ?: JSONObject.NULL).put("charging", it.charging)
                            .put("temperatureC", it.tempC ?: JSONObject.NULL)
                    } ?: JSONObject.NULL)
                    .put("thermalStatus", d.thermalStatus ?: JSONObject.NULL),
            )
        }
        if (Section.APP in sections) {
            o.put("app", JSONObject().put("version", d.appVersion).put("uptimeMs", d.appUptimeMs).put("targetUrl", cleanUrl(r.targetUrl)))
        }
        if (Section.MEMORY in sections) {
            o.put(
                "memory", JSONObject().put("totalBytes", d.ramTotal).put("availableBytes", d.ramAvailable)
                    .put("usedPct", d.ramUsedPct).put("lowMemory", d.lowMemory).put("level", DeviceMonitor.ramLevel(d).name),
            )
        }
        if (Section.STORAGE in sections) {
            o.put(
                "storage", JSONObject().put("totalBytes", d.storageTotal).put("freeBytes", d.storageFree)
                    .put("cacheBytes", d.cacheBytes ?: JSONObject.NULL).put("level", DeviceMonitor.storageLevel(d).name),
            )
        }
        if (Section.CONNECTIVITY in sections) {
            o.put(
                "connectivity", JSONObject().put("state", r.connectivity.name).put("transport", r.transport ?: JSONObject.NULL)
                    .put("internet", r.connectivity == ConnectivityMonitor.State.ONLINE)
                    .put("server", r.serverCheck?.let {
                        JSONObject().put("status", it.status.name).put("detail", it.detail).put("checkedAt", time(it.time))
                    } ?: JSONObject.NULL),
            )
        }
        if (Section.WEBVIEW in sections) {
            o.put(
                "webview", JSONObject().put("version", d.webView).put("browserState", r.browserState)
                    .put("lastEngineError", r.lastEngineError?.let {
                        JSONObject().put("time", time(it.time)).put("category", it.category.name)
                            .put("description", ErrorLogManager.redactBody(it.description))
                    } ?: JSONObject.NULL),
            )
        }
        o.put("records", JSONArray().apply { entries(r, sections).forEach { put(it.toJson()) } })
        return o.toString(2)
    }

    /** ZIP con el informe en ambos formatos (java.util.zip: sin dependencias). */
    fun writeZip(out: OutputStream, baseName: String, txt: String, json: String) {
        ZipOutputStream(out).use { zip ->
            zip.putNextEntry(ZipEntry("$baseName.txt"))
            zip.write(txt.toByteArray())
            zip.closeEntry()
            zip.putNextEntry(ZipEntry("$baseName.json"))
            zip.write(json.toByteArray())
            zip.closeEntry()
        }
    }
}
