package com.kiosk.browser

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.JavascriptInterface
import androidx.webkit.WebViewCompat
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Registro de errores propio de KioskBrowser.
 *
 * Almacenamiento: un archivo JSON Lines (una entrada por línea) en filesDir. Sin base de datos.
 * Escrituras y lecturas en un único hilo de fondo para no bloquear la interfaz.
 * Conservación: máximo de registros y días configurables + tope fijo de [MAX_BYTES] en disco.
 * Privacidad: no guarda cookies, contraseñas, PIN, tokens ni el contenido de los formularios.
 */
object ErrorLogManager {

    enum class Severity(val label: String) {
        CRITICAL("Crítico"),
        ERROR("Error"),
        WARNING("Advertencia"),
    }

    enum class Category(val label: String) {
        NETWORK("Conexión"),
        DNS("DNS"),
        TIMEOUT("Tiempo de espera"),
        HTTP("HTTP"),
        SSL("SSL"),
        LOAD("Carga de página"),
        RESOURCE("Recursos"),
        JAVASCRIPT("JavaScript"),
        RENDERER("Renderizador"),
        BRIDGE("Puente Android-JS"),
        CRASH("Excepción no controlada"),
        STARTUP("Inicio del navegador"),
        CONFIG("Configuración"),
        STORAGE("Almacenamiento"),
        MEMORY("Memoria"),
        UPDATE("Actualizaciones"),
    }

    data class Entry(
        val id: String,
        val time: Long,
        val category: Category,
        val severity: Severity,
        val description: String,
        val url: String = "",
        val code: String = "",
        val details: String = "",
        val appVersion: String = "",
        val androidVersion: String = "",
        val device: String = "",
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("id", id).put("ts", time).put("cat", category.name).put("sev", severity.name)
            .put("desc", description).put("url", url).put("code", code).put("det", details)
            .put("app", appVersion).put("os", androidVersion).put("dev", device)

        companion object {
            fun fromJson(o: JSONObject) = Entry(
                id = o.getString("id"),
                time = o.getLong("ts"),
                category = Category.valueOf(o.getString("cat")),
                severity = Severity.valueOf(o.getString("sev")),
                description = o.optString("desc"),
                url = o.optString("url"),
                code = o.optString("code"),
                details = o.optString("det"),
                appVersion = o.optString("app"),
                androidVersion = o.optString("os"),
                device = o.optString("dev"),
            )
        }
    }

    /** Política de conservación. retentionDays = 0: sin límite de días (solo el máximo de registros). */
    data class Policy(val maxRecords: Int, val retentionDays: Int)

    /** Filtros simultáneos del Centro de errores. null / vacío = sin filtrar por ese campo. */
    data class Filter(
        val from: Long? = null,
        val to: Long? = null,
        val category: Category? = null,
        val severity: Severity? = null,
        val query: String = "",
    ) {
        val activeCount: Int
            get() = listOf(from != null, to != null, category != null, severity != null, query.isNotBlank()).count { it }
    }

    val MAX_RECORDS_OPTIONS = listOf(200, 500, 1000, 2000)
    val RETENTION_OPTIONS = listOf(7, 30, 90, 0)
    val DEFAULT_POLICY = Policy(maxRecords = 1000, retentionDays = 30)

    /** Tope de disco del registro, aplicado como parte de la política (borra primero lo más antiguo). */
    const val MAX_BYTES = 2_000_000L
    private const val MAX_DETAILS = 4_000
    private const val MAX_FIELD = 2_000
    private const val PRUNE_SLACK = 50
    private const val DEDUP_MS = 30_000L
    private const val DAY_MS = 86_400_000L
    private const val FILE_NAME = "error_log.jsonl"
    private const val TAG = "ErrorLogManager"

    private lateinit var file: File
    private lateinit var prefs: SharedPreferences
    private val fileLock = Any()
    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "kiosk-log").apply { isDaemon = true } }
    private val main by lazy { Handler(Looper.getMainLooper()) }

    /** Líneas en el archivo; -1 hasta la primera poda (que se hace al iniciar). */
    private var count = -1

    /** Firma -> última vez registrada: evita que un error repetido en bucle llene el disco. */
    private val recent = LinkedHashMap<String, Long>()

    private var appVersion = ""
    private val androidVersion by lazy { "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})" }
    private val device by lazy { "${Build.MANUFACTURER} ${Build.MODEL}" }

    fun init(context: Context) {
        val app = context.applicationContext
        file = File(app.filesDir, FILE_NAME)
        prefs = app.getSharedPreferences("error_log", Context.MODE_PRIVATE)
        appVersion = try {
            app.packageManager.getPackageInfo(app.packageName, 0).versionName.orEmpty()
        } catch (_: Exception) {
            ""
        }
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, e ->
            // El proceso va a morir: se escribe ya, sin pasar por el hilo de fondo.
            writeNow(
                newEntry(
                    Category.CRASH, Severity.CRITICAL,
                    "La app se cerró: ${e.javaClass.simpleName}: ${e.message.orEmpty()}",
                    details = "Hilo: ${thread.name}\n\n${Log.getStackTraceString(e)}",
                )
            )
            previous?.uncaughtException(thread, e)
        }
        io.execute {
            migrateLegacy(app.filesDir)
            synchronized(fileLock) { prune() }
        }
    }

    // ---------------------------------------------------------------- registrar

    fun log(
        category: Category,
        severity: Severity,
        description: String,
        url: String = "",
        code: String = "",
        details: String = "",
    ) {
        if (!::file.isInitialized) return
        val entry = newEntry(category, severity, description, url, code, details)
        if (isDuplicate("${category.name}|${entry.description}", entry.time)) return
        io.execute {
            synchronized(fileLock) {
                if (writeNow(entry) && count >= 0) count++
                if (count > policy().maxRecords + PRUNE_SLACK || file.length() > MAX_BYTES) prune()
            }
        }
    }

    private fun newEntry(
        category: Category,
        severity: Severity,
        description: String,
        url: String = "",
        code: String = "",
        details: String = "",
    ) = Entry(
        id = UUID.randomUUID().toString(),
        time = System.currentTimeMillis(),
        category = category,
        severity = severity,
        description = redactBody(description).take(300),
        url = redactBody(url).take(500),
        code = code.take(50),
        details = redactBody(details).take(MAX_DETAILS),
        appVersion = appVersion,
        androidVersion = androidVersion,
        device = device,
    )

    @Synchronized
    private fun isDuplicate(signature: String, now: Long): Boolean {
        val last = recent[signature]
        if (last != null && now - last < DEDUP_MS) return true
        recent[signature] = now
        if (recent.size > 50) recent.remove(recent.keys.first())
        return false
    }

    private fun writeNow(entry: Entry): Boolean = try {
        file.appendText(entry.toJson().toString() + "\n")
        true
    } catch (e: Exception) {
        Log.w(TAG, "No se pudo escribir el registro", e)
        false
    }

    /** Reporte del monitor JS (fetch/XHR con error). Nunca guarda el cuerpo de la petición (datos de formularios). */
    fun addFromWeb(json: String) {
        val o = try {
            JSONObject(json)
        } catch (e: Exception) {
            log(Category.BRIDGE, Severity.WARNING, "Reporte inválido recibido desde la página", details = e.toString())
            return
        }
        val method = o.optString("method", "GET")
        val url = o.optString("url")
        val status = o.optInt("status")
        val target = shortUrl(url)
        val details = buildString {
            append("$method $url\n")
            append(if (status == 0) "Sin respuesta: ${o.optString("error", "conexión fallida")}" else "Estado: $status ${o.optString("statusText")}")
            if (o.has("ms")) append(" · ${o.optLong("ms")} ms")
            append("\nPágina: ${o.optString("page")}\n")
            append("Cuerpo de la petición: ${o.optInt("requestBodySize")} caracteres (no se guarda)\n")
            section("Cabeceras de la petición", headers(o.optJSONObject("requestHeaders")))
            section("Cabeceras de la respuesta", headers(o.optJSONObject("responseHeaders")))
            section("Respuesta", o.optString("responseBody").take(MAX_FIELD))
        }
        if (status == 0) {
            log(Category.NETWORK, Severity.ERROR, "Fallo de red · $method $target", url, details = details)
        } else {
            val severity = if (status >= 500) Severity.ERROR else Severity.WARNING
            log(Category.HTTP, severity, "HTTP $status · $method $target", url, status.toString(), details)
        }
    }

    private fun StringBuilder.section(name: String, content: String) {
        append("\n── $name ──\n")
        append(content.ifBlank { "(vacío)" })
        append('\n')
    }

    /** host + ruta, sin parámetros: la descripción queda corta y agrupa errores repetidos. */
    fun shortUrl(url: String): String {
        val noQuery = url.substringBefore('?').substringBefore('#')
        return noQuery.substringAfter("://").take(120)
    }

    // ---------------------------------------------------------------- leer y administrar (en segundo plano)

    /** Ejecuta [work] en el hilo del registro y entrega el resultado en el hilo principal. */
    fun <T> background(work: () -> T, done: (T) -> Unit) {
        io.execute {
            val result = work()
            main.post { done(result) }
        }
    }

    /** Todas las entradas, más recientes primero. */
    fun load(done: (List<Entry>) -> Unit) = background({ synchronized(fileLock) { readFile().asReversed() } }, done)

    fun delete(ids: Set<String>, done: () -> Unit) = background({
        synchronized(fileLock) {
            val kept = readFile().filter { it.id !in ids }
            rewrite(kept.map { it.toJson().toString() })
            count = kept.size
        }
    }) { done() }

    fun clearAll(done: () -> Unit) = background({
        synchronized(fileLock) {
            file.delete()
            count = 0
        }
    }) { done() }

    /** Aplica la política ahora. Devuelve cuántos registros se eliminaron. */
    fun pruneNow(done: (Int) -> Unit) = background({ synchronized(fileLock) { prune() } }, done)

    /** Cantidad de registros y bytes en disco. */
    fun stats(done: (Pair<Int, Long>) -> Unit) = background({
        synchronized(fileLock) { readFile().size to (if (file.exists()) file.length() else 0L) }
    }, done)

    fun policy(): Policy {
        if (!::prefs.isInitialized) return DEFAULT_POLICY
        return Policy(
            prefs.getInt("max_records", DEFAULT_POLICY.maxRecords),
            prefs.getInt("retention_days", DEFAULT_POLICY.retentionDays),
        )
    }

    fun setPolicy(policy: Policy) {
        prefs.edit().putInt("max_records", policy.maxRecords).putInt("retention_days", policy.retentionDays).apply()
    }

    private fun readFile(): List<Entry> {
        if (!file.exists()) return emptyList()
        return try {
            file.readLines().mapNotNull { line ->
                try {
                    Entry.fromJson(JSONObject(line))
                } catch (_: Exception) {
                    null // línea dañada (p. ej. corte de luz a mitad de escritura): se ignora
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo leer el registro", e)
            emptyList()
        }
    }

    /** Escribe en un temporal y lo renombra: un corte de luz no deja el registro a medias. */
    private fun rewrite(lines: List<String>) {
        try {
            val tmp = File(file.parentFile, "$FILE_NAME.tmp")
            tmp.writeText(if (lines.isEmpty()) "" else lines.joinToString("\n", postfix = "\n"))
            if (!tmp.renameTo(file)) {
                file.delete()
                tmp.renameTo(file)
            }
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo reescribir el registro", e)
        }
    }

    /** Llamar con fileLock tomado. */
    private fun prune(): Int {
        val all = readFile()
        val lines = applyPolicy(all, policy(), System.currentTimeMillis()).map { it.toJson().toString() }
        val kept = capBytes(lines, MAX_BYTES)
        if (kept.size != all.size) rewrite(kept)
        count = kept.size
        return all.size - kept.size
    }

    /** Lista en orden cronológico (más antigua primero); conserva lo que cumple la política. */
    fun applyPolicy(entries: List<Entry>, policy: Policy, now: Long): List<Entry> {
        val minTime = if (policy.retentionDays > 0) now - policy.retentionDays * DAY_MS else Long.MIN_VALUE
        return entries.filter { it.time >= minTime }.takeLast(policy.maxRecords)
    }

    /** Descarta las líneas más antiguas hasta que el total quepa en [maxBytes]. */
    fun capBytes(lines: List<String>, maxBytes: Long): List<String> {
        var total = lines.sumOf { it.toByteArray().size + 1L }
        var drop = 0
        while (total > maxBytes && drop < lines.size) {
            total -= lines[drop].toByteArray().size + 1L
            drop++
        }
        return lines.drop(drop)
    }

    /** Convierte el registro de la versión 1.5 (kiosk_errors*.log) al formato nuevo y lo elimina. */
    private fun migrateLegacy(dir: File) {
        val legacy = listOf(File(dir, "kiosk_errors.1.log"), File(dir, "kiosk_errors.log")).filter { it.exists() }
        if (legacy.isEmpty()) return
        val format = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
        val lines = legacy.flatMap { f -> runCatching { f.readLines() }.getOrDefault(emptyList()) }.mapNotNull { line ->
            try {
                val o = JSONObject(line)
                val category = when (o.optString("type")) {
                    "RED" -> Category.NETWORK
                    "SSL" -> Category.SSL
                    "RENDER" -> Category.RENDERER
                    "JS" -> Category.JAVASCRIPT
                    "CRASH" -> Category.CRASH
                    else -> Category.HTTP
                }
                val severity = when (category) {
                    Category.CRASH, Category.RENDERER -> Severity.CRITICAL
                    Category.JAVASCRIPT -> Severity.WARNING
                    else -> Severity.ERROR
                }
                Entry(
                    id = UUID.randomUUID().toString(),
                    time = format.parse(o.optString("t"))?.time ?: return@mapNotNull null,
                    category = category,
                    severity = severity,
                    description = redactBody(o.optString("title")).take(300),
                    // El registro anterior guardaba payloads de formularios: no se migran los detalles.
                    details = "Migrado desde la versión 1.5 (detalle técnico descartado por privacidad).",
                    appVersion = "1.5",
                    androidVersion = androidVersion,
                    device = device,
                ).toJson().toString()
            } catch (_: Exception) {
                null
            }
        }
        synchronized(fileLock) {
            try {
                if (lines.isNotEmpty()) file.appendText(lines.joinToString("\n", postfix = "\n"))
                legacy.forEach { it.delete() }
            } catch (e: Exception) {
                Log.w(TAG, "No se pudo migrar el registro anterior", e)
            }
        }
    }

    // ---------------------------------------------------------------- filtros y exportación (funciones puras)

    fun filter(entries: List<Entry>, f: Filter): List<Entry> {
        val query = f.query.trim()
        return entries.filter { e ->
            (f.from == null || e.time >= f.from) &&
                (f.to == null || e.time <= f.to) &&
                (f.category == null || e.category == f.category) &&
                (f.severity == null || e.severity == f.severity) &&
                (query.isEmpty() || e.description.contains(query, ignoreCase = true))
        }
    }

    /** El selector de fecha entrega la medianoche UTC; se convierte al inicio (o fin) de ese día en hora local. */
    fun localDay(utcMidnight: Long, endOfDay: Boolean): Long {
        val utc = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply { timeInMillis = utcMidnight }
        return Calendar.getInstance().apply {
            clear()
            set(utc.get(Calendar.YEAR), utc.get(Calendar.MONTH), utc.get(Calendar.DAY_OF_MONTH))
            if (endOfDay) {
                add(Calendar.DAY_OF_MONTH, 1)
                add(Calendar.MILLISECOND, -1)
            }
        }.timeInMillis
    }

    fun formatTime(ms: Long): String = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(ms))

    fun webViewVersion(context: Context): String = try {
        WebViewCompat.getCurrentWebViewPackage(context)?.let { "${it.packageName} ${it.versionName}" } ?: "no disponible"
    } catch (_: Exception) {
        "no disponible"
    }

    fun detailText(e: Entry): String = buildString {
        append("ID: ${e.id}\n")
        append("Fecha: ${formatTime(e.time)}\n")
        append("Categoría: ${e.category.label}\n")
        append("Gravedad: ${e.severity.label}\n")
        append("Descripción: ${e.description}\n")
        if (e.url.isNotBlank()) append("URL: ${e.url}\n")
        if (e.code.isNotBlank()) append("Código: ${e.code}\n")
        append("Versión: KioskBrowser ${e.appVersion} · ${e.androidVersion} · ${e.device}\n")
        if (e.details.isNotBlank()) append("\n${e.details}\n")
    }

    // ---------------------------------------------------------------- privacidad

    private val SENSITIVE_HEADERS = setOf(
        "authorization", "proxy-authorization", "x-api-key", "x-auth-token", "x-csrf-token",
    )
    private const val SENSITIVE_KEYS =
        "password|passwd|pass|pwd|contrase(?:ñ|n)a|clave|pin|token|access_token|refresh_token|id_token|secret|api_key|apikey|session|sessionid|jsessionid"
    private val SENSITIVE_JSON = Regex("(\"(?:$SENSITIVE_KEYS)\"\\s*:\\s*)\"[^\"]*\"", RegexOption.IGNORE_CASE)
    private val SENSITIVE_FORM = Regex("((?:^|[&?;\\s])(?:$SENSITIVE_KEYS)=)[^&\\s;]*", RegexOption.IGNORE_CASE)

    fun headers(o: JSONObject?): String {
        if (o == null) return ""
        return o.keys().asSequence().joinToString("\n") { k -> "$k: ${redactHeader(k, o.optString(k))}" }
    }

    fun headers(map: Map<String, String>?): String =
        map.orEmpty().entries.joinToString("\n") { (k, v) -> "$k: ${redactHeader(k, v)}" }

    /** Las cookies nunca se guardan; de las credenciales solo se deja ver el tipo ("Bearer eyJ…"). */
    fun redactHeader(name: String, value: String): String = when (name.lowercase()) {
        "cookie", "set-cookie" -> "***"
        in SENSITIVE_HEADERS -> if (value.length <= 12) "***" else value.take(10) + "…***"
        else -> value
    }

    /** Oculta valores de claves sensibles en JSON, formularios y parámetros de URL. */
    fun redactBody(body: String): String =
        body.replace(SENSITIVE_JSON, "$1\"***\"").replace(SENSITIVE_FORM, "$1***")
}

/** Expuesto en JS como window.AndroidLog: lo usa assets/kiosk_monitor.js para reportar APIs con error. */
class WebLogBridge {

    @JavascriptInterface
    fun report(json: String) = ErrorLogManager.addFromWeb(json)
}
