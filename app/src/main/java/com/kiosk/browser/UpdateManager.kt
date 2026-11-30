package com.kiosk.browser

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Actualizaciones desde GitHub Releases. Sin servicios ni sondeos: se consulta al abrir la app,
 * al volver a Inicio si la última consulta es vieja y cuando el usuario lo pide. Instalar siempre
 * pasa por la confirmación de Android.
 */
object UpdateManager {

    private const val LATEST_URL = "https://api.github.com/repos/Sabbag-Rad/KioskBrowser-updates/releases/latest"
    private const val TIMEOUT_MS = 8_000
    const val STALE_MS = 6L * 60 * 60 * 1000
    private const val RETRY_MS = 2L * 60 * 1000

    data class Release(
        val version: String,
        val title: String,
        val notes: String,
        val publishedAt: String,
        val apkUrl: String,
        val apkSize: Long,
        val sha256: String?,
    )

    @Volatile var latest: Release? = null
    @Volatile var lastCheckAt = 0L
    @Volatile var lastError: String? = null

    private val checking = AtomicBoolean(false)
    private val waiting = mutableListOf<() -> Unit>()
    private val main by lazy { Handler(Looper.getMainLooper()) } // lazy: las pruebas JVM no tienen Looper

    // ---------------------------------------------------------------- lógica pura

    fun parseRelease(json: String): Release? {
        val o = JSONObject(json)
        val assets = o.optJSONArray("assets") ?: return null
        for (i in 0 until assets.length()) {
            val a = assets.getJSONObject(i)
            if (!a.optString("name").endsWith(".apk", ignoreCase = true)) continue
            val digest = a.optString("digest")
            return Release(
                version = o.optString("tag_name").removePrefix("v"),
                title = o.optString("name"),
                notes = o.optString("body"),
                publishedAt = o.optString("published_at"),
                apkUrl = a.getString("browser_download_url"),
                apkSize = a.optLong("size"),
                sha256 = if (digest.startsWith("sha256:")) digest.removePrefix("sha256:") else null,
            )
        }
        return null
    }

    /** Compara partes numéricas ("1.10" > "1.9", "1.7" == "1.7.0"); ignora sufijos no numéricos. */
    fun isNewer(remote: String, installed: String): Boolean {
        fun parts(v: String) = v.removePrefix("v").split('.').map { p -> p.takeWhile { it.isDigit() }.toIntOrNull() ?: 0 }
        val r = parts(remote)
        val l = parts(installed)
        for (i in 0 until maxOf(r.size, l.size)) {
            val d = r.getOrElse(i) { 0 } - l.getOrElse(i) { 0 }
            if (d != 0) return d > 0
        }
        return false
    }

    fun installedVersion(context: Context): String =
        context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()

    fun updateAvailable(context: Context): Release? =
        latest?.takeIf { isNewer(it.version, installedVersion(context)) }

    // ---------------------------------------------------------------- consulta

    fun check(context: Context, done: (() -> Unit)? = null) {
        // Si ya hay una consulta en curso (p. ej. la de KioskApp al abrir), su final avisa también a este llamador.
        val start = synchronized(waiting) {
            done?.let { waiting += it }
            checking.compareAndSet(false, true)
        }
        if (!start) return
        Thread {
            try {
                latest = fetchLatest()
                lastError = null
            } catch (e: Exception) {
                lastError = e.message ?: e.javaClass.simpleName
                ErrorLogManager.log(
                    ErrorLogManager.Category.UPDATE, ErrorLogManager.Severity.WARNING,
                    "No se pudo consultar actualizaciones", url = LATEST_URL, details = e.toString(),
                )
            } finally {
                lastCheckAt = System.currentTimeMillis()
                val callbacks = synchronized(waiting) {
                    checking.set(false)
                    waiting.toList().also { waiting.clear() }
                }
                if (callbacks.isNotEmpty()) main.post { callbacks.forEach { it() } }
            }
        }.start()
    }

    fun checkIfStale(context: Context, maxAgeMs: Long = STALE_MS, done: () -> Unit) {
        // Tras un fallo (p. ej. sin red al encender) se reintenta pronto en vez de esperar horas.
        val maxAge = if (lastError != null) RETRY_MS else maxAgeMs
        if (checking.get() || lastCheckAt == 0L || System.currentTimeMillis() - lastCheckAt > maxAge) check(context, done) else done()
    }

    /** null = aún no hay publicaciones (404). */
    private fun fetchLatest(): Release? {
        val c = URL(LATEST_URL).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = TIMEOUT_MS
            c.readTimeout = TIMEOUT_MS
            c.setRequestProperty("Accept", "application/vnd.github+json")
            c.setRequestProperty("User-Agent", "KioskBrowser")
            if (c.responseCode == 404) return null
            if (c.responseCode != 200) throw IOException("HTTP ${c.responseCode}")
            return parseRelease(c.inputStream.bufferedReader().use { it.readText() })
        } finally {
            c.disconnect()
        }
    }

    // ---------------------------------------------------------------- descarga e instalación

    fun download(context: Context, release: Release, onProgress: (Int) -> Unit, done: (Result<File>) -> Unit) {
        val app = context.applicationContext
        Thread {
            val dir = File(app.cacheDir, "updates")
            dir.deleteRecursively()
            dir.mkdirs()
            val file = File(dir, "KioskBrowser-v${release.version}.apk")
            val result = try {
                downloadTo(file, release, onProgress)
                verify(app, file, release)
                Result.success(file)
            } catch (e: Exception) {
                file.delete()
                ErrorLogManager.log(
                    ErrorLogManager.Category.UPDATE, ErrorLogManager.Severity.ERROR,
                    "Falló la descarga de la actualización ${release.version}", url = release.apkUrl, details = e.toString(),
                )
                Result.failure(e)
            }
            main.post { done(result) }
        }.start()
    }

    private fun downloadTo(file: File, release: Release, onProgress: (Int) -> Unit) {
        // HttpURLConnection sigue las redirecciones a la CDN de GitHub (https -> https).
        val c = URL(release.apkUrl).openConnection() as HttpURLConnection
        try {
            c.connectTimeout = TIMEOUT_MS
            c.readTimeout = TIMEOUT_MS
            c.setRequestProperty("User-Agent", "KioskBrowser")
            if (c.responseCode != 200) throw IOException("HTTP ${c.responseCode} al descargar el APK")
            val total = c.contentLengthLong.takeIf { it > 0 } ?: release.apkSize
            var read = 0L
            var last = -1
            c.inputStream.use { input ->
                file.outputStream().use { out ->
                    val buf = ByteArray(32 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        read += n
                        val pct = if (total > 0) (read * 100 / total).toInt().coerceIn(0, 100) else 0
                        if (pct != last) {
                            last = pct
                            main.post { onProgress(pct) }
                        }
                    }
                }
            }
        } finally {
            c.disconnect()
        }
    }

    private fun verify(context: Context, file: File, release: Release) {
        release.sha256?.let { expected ->
            val md = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { i ->
                val buf = ByteArray(32 * 1024)
                while (true) {
                    val n = i.read(buf)
                    if (n < 0) break
                    md.update(buf, 0, n)
                }
            }
            val actual = md.digest().joinToString("") { "%02x".format(it) }
            if (!actual.equals(expected, ignoreCase = true)) throw SecurityException("La suma SHA-256 del APK no coincide")
        }
        val info = context.packageManager.getPackageArchiveInfo(file.path, 0)
            ?: throw SecurityException("El archivo descargado no es un APK válido")
        if (info.packageName != context.packageName) throw SecurityException("El APK es de otra aplicación")
        if (info.versionName != release.version) {
            throw SecurityException("La versión del APK (${info.versionName}) no coincide con la publicada")
        }
    }

    /** false si falta el permiso de instalar apps (se abre su ajuste; el usuario debe volver a pulsar). */
    fun install(activity: Activity, file: File): Boolean {
        val needsPermission = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        try {
            if (needsPermission) {
                activity.startActivity(
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}"))
                )
                return false
            }
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
            activity.startActivity(
                Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            )
        } catch (e: Exception) {
            ErrorLogManager.log(
                ErrorLogManager.Category.UPDATE, ErrorLogManager.Severity.ERROR,
                "No se pudo abrir el instalador", details = e.toString(),
            )
        }
        return !needsPermission
    }
}
