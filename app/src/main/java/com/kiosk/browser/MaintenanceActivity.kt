package com.kiosk.browser

import android.app.admin.DevicePolicyManager
import android.content.res.ColorStateList
import android.text.InputType
import android.net.Uri
import android.os.Bundle
import android.text.format.Formatter
import android.view.View
import android.webkit.WebView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import androidx.core.view.isVisible
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import com.google.android.material.card.MaterialCardView
import com.google.android.material.snackbar.Snackbar
import com.google.android.material.textfield.MaterialAutoCompleteTextView
import com.kiosk.browser.ErrorLogManager.Category
import com.kiosk.browser.ErrorLogManager.Entry
import com.kiosk.browser.ErrorLogManager.Severity
import java.io.File
import java.net.InetAddress

/**
 * Mantenimiento: estado del equipo, almacenamiento, limpieza selectiva, diagnóstico y política
 * de conservación del registro. Todo se calcula al abrir la pantalla o al pulsar "Actualizar":
 * no hay monitoreo en segundo plano.
 */
class MaintenanceActivity : AppCompatActivity() {

    private lateinit var root: View
    private lateinit var config: ConfigManager
    private lateinit var storageRows: LinearLayout
    private lateinit var btnDiagnose: MaterialButton
    private lateinit var tvDiagnosis: TextView
    private var entries: List<Entry> = emptyList()

    /** Tamaños en bytes; webViewCache = null si este WebView no expone su carpeta de caché. */
    private data class Storage(val webViewCache: Long?, val temp: Long, val pageData: Long, val free: Long, val total: Long)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_maintenance)
        config = ConfigManager(this)
        root = findViewById(R.id.root)
        storageRows = findViewById(R.id.storageRows)
        btnDiagnose = findViewById(R.id.btnDiagnose)
        tvDiagnosis = findViewById(R.id.tvDiagnosis)
        findViewById<MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { finish() }

        header(R.id.hdrMode, R.drawable.ic_build, R.string.mt_mode_title, R.string.mt_mode_subtitle)
        findViewById<View>(R.id.btnToggleMode).setOnClickListener { toggleMode() }
        renderMode()
        header(R.id.hdrStorage, R.drawable.ic_storage, R.string.mt_storage, R.string.mt_storage_desc)
        header(R.id.hdrCleanup, R.drawable.ic_build, R.string.mt_cleanup, R.string.mt_cleanup_desc)
        header(R.id.hdrDiagnosis, R.drawable.ic_bug, R.string.mt_diagnosis, R.string.mt_diagnosis_desc)
        header(R.id.hdrPolicy, R.drawable.ic_list, R.string.mt_policy, R.string.mt_policy_desc)

        findViewById<View>(R.id.btnClearCache).setOnClickListener { clearWebViewCache() }
        findViewById<View>(R.id.btnClearTemp).setOnClickListener { clearTempFiles() }
        findViewById<View>(R.id.btnPruneLogs).setOnClickListener { pruneLogs() }
        findViewById<View>(R.id.btnClearLogs).setOnClickListener { clearLogs() }
        btnDiagnose.setOnClickListener { diagnose() }
        setupPolicy()
        refresh()
    }

    private fun header(id: Int, @DrawableRes icon: Int, @StringRes title: Int, @StringRes desc: Int) {
        val view = findViewById<View>(id)
        view.findViewById<ImageView>(R.id.headerIcon).setImageResource(icon)
        view.findViewById<TextView>(R.id.headerTitle).setText(title)
        view.findViewById<TextView>(R.id.headerDesc).setText(desc)
    }

    // ---------------------------------------------------------------- modo mantenimiento

    /**
     * El estado vive en ConfigManager.qaMode (SharedPreferences): sobrevive a cierres y reinicios.
     * MainActivity lo lee en cada onResume para liberar o restablecer el bloqueo, y askPin() para omitir el PIN.
     */
    private fun renderMode() {
        val on = config.qaMode
        val color = ContextCompat.getColor(this, if (on) R.color.status_warning else R.color.status_ok)
        findViewById<TextView>(R.id.tvModeState).apply {
            setText(if (on) R.string.mt_mode_on else R.string.mt_mode_off)
            setTextColor(color)
            backgroundTintList = ColorStateList.valueOf(ColorUtils.setAlphaComponent(color, 38))
        }
        findViewById<MaterialCardView>(R.id.cardMode).strokeColor = color
        findViewById<TextView>(R.id.tvModeDesc).setText(if (on) R.string.mt_mode_on_desc else R.string.mt_mode_off_desc)
        findViewById<View>(R.id.tvModeOwner).isVisible =
            getSystemService(DevicePolicyManager::class.java).isDeviceOwnerApp(packageName)
        findViewById<MaterialButton>(R.id.btnToggleMode).setText(if (on) R.string.mt_mode_disable else R.string.mt_mode_enable)
    }

    /** Cambio explícito: activar pide el código de mantenimiento; desactivar pide confirmación. */
    private fun toggleMode() {
        if (config.qaMode) {
            confirm(
                R.drawable.ic_lock, getString(R.string.mt_mode_disable_title), getString(R.string.mt_mode_disable_msg),
                R.string.mt_mode_disable_ok,
            ) {
                config.qaMode = false
                renderMode()
                Snackbar.make(root, R.string.qa_off, Snackbar.LENGTH_LONG).show()
            }
            return
        }
        showCodeDialog(
            icon = R.drawable.ic_build,
            title = R.string.qa_title,
            message = R.string.qa_message,
            hint = R.string.qa_hint,
            positive = R.string.qa_activate,
            errorText = R.string.qa_wrong,
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD,
            isValid = { it == config.pinCode },
        ) {
            config.qaMode = true
            renderMode()
            Snackbar.make(root, R.string.qa_on, Snackbar.LENGTH_LONG).show()
        }
    }

    // ---------------------------------------------------------------- estado y almacenamiento

    private fun refresh() {
        ErrorLogManager.load { loaded ->
            if (isDestroyed) return@load
            entries = loaded
            ErrorLogManager.stats { (count, bytes) ->
                ErrorLogManager.background({ measureStorage() }) { storage ->
                    if (!isDestroyed) renderStorage(storage, count, bytes)
                }
            }
        }
    }

    private fun renderStorage(s: Storage, logCount: Int, logBytes: Long) {
        val low = s.free < KioskApp.LOW_STORAGE_BYTES
        renderStatusRows(
            storageRows,
            listOf(
                StatusRow(R.drawable.ic_public, getString(R.string.mt_row_webview_cache),
                    s.webViewCache?.let { size(it) } ?: getString(R.string.mt_not_available)),
                StatusRow(R.drawable.ic_storage, getString(R.string.mt_row_temp), size(s.temp)),
                StatusRow(R.drawable.ic_list, getString(R.string.mt_row_logs),
                    getString(R.string.mt_logs_value, logCount, size(logBytes), size(ErrorLogManager.MAX_BYTES))),
                StatusRow(R.drawable.ic_lock, getString(R.string.mt_row_page_data), size(s.pageData),
                    getString(R.string.badge_kept), R.color.status_info),
                StatusRow(
                    R.drawable.ic_storage, getString(R.string.mt_row_storage),
                    getString(R.string.mt_free_of, size(s.free), size(s.total)),
                    getString(if (low) R.string.badge_low else R.string.badge_ok),
                    if (low) R.color.status_warning else R.color.status_ok,
                ),
            ),
        )
    }

    /** Se ejecuta en el hilo de fondo. */
    private fun measureStorage(): Storage {
        val webViewDirs = webViewCacheDirs()
        return Storage(
            webViewCache = if (webViewDirs.isEmpty()) null else webViewDirs.sumOf { dirSize(it) },
            temp = tempFiles().sumOf { dirSize(it) },
            pageData = dirSize(File(applicationInfo.dataDir, "app_webview")),
            free = filesDir.usableSpace,
            total = filesDir.totalSpace,
        )
    }

    /** Carpetas donde WebView guarda su caché HTTP según la versión de Chromium. */
    private fun webViewCacheDirs(): List<File> = WEBVIEW_CACHE_DIRS.map { File(cacheDir, it) }.filter { it.exists() }

    /** Todo lo de cacheDir que no es de WebView: exportaciones del Centro de errores y temporales. */
    private fun tempFiles(): List<File> = cacheDir.listFiles()?.filter { it.name !in WEBVIEW_CACHE_DIRS }.orEmpty()

    private fun dirSize(f: File): Long = DeviceMonitor.dirSize(f)

    private fun size(bytes: Long): String = Formatter.formatShortFileSize(this, bytes)

    // ---------------------------------------------------------------- limpieza (siempre con confirmación)

    /**
     * clearCache(true) borra solo la caché HTTP (copias de imágenes, scripts y estilos) en RAM y disco.
     * No toca cookies, sesiones, localStorage, sessionStorage, IndexedDB ni datos de formularios.
     * Se usa una instancia temporal que se destruye en el acto (la caché es común a toda la app).
     */
    private fun clearWebViewCache() = confirm(
        R.drawable.ic_public, getString(R.string.mt_clear_cache), getString(R.string.mt_clear_cache_msg), R.string.mt_clean,
    ) {
        try {
            WebView(this).apply {
                clearCache(true)
                destroy()
            }
            Snackbar.make(root, R.string.mt_cache_cleared, Snackbar.LENGTH_SHORT).show()
        } catch (e: Exception) {
            ErrorLogManager.log(Category.STORAGE, Severity.ERROR, "No se pudo limpiar la caché del WebView", details = e.toString())
            Snackbar.make(root, R.string.mt_action_failed, Snackbar.LENGTH_LONG).show()
        }
        // La caché se borra en segundo plano dentro de WebView: se mide de nuevo un momento después.
        root.postDelayed({ if (!isDestroyed) refresh() }, 1_500)
    }

    private fun clearTempFiles() = confirm(
        R.drawable.ic_storage, getString(R.string.mt_clear_temp), getString(R.string.mt_clear_temp_msg), R.string.mt_clean,
    ) {
        ErrorLogManager.background({
            tempFiles().sumOf { f ->
                val bytes = dirSize(f)
                if (f.deleteRecursively()) bytes else 0L
            }
        }) { freed ->
            if (isDestroyed) return@background
            Snackbar.make(root, getString(R.string.mt_temp_cleared, size(freed)), Snackbar.LENGTH_SHORT).show()
            refresh()
        }
    }

    private fun pruneLogs() {
        val policy = ErrorLogManager.policy()
        confirm(
            R.drawable.ic_list, getString(R.string.mt_prune_logs),
            getString(R.string.mt_prune_msg, retentionLabel(policy.retentionDays), policy.maxRecords),
            R.string.mt_clean,
        ) {
            ErrorLogManager.pruneNow { removed ->
                if (isDestroyed) return@pruneNow
                Snackbar.make(root, resources.getQuantityString(R.plurals.mt_pruned, removed, removed), Snackbar.LENGTH_SHORT).show()
                refresh()
            }
        }
    }

    private fun clearLogs() = confirm(
        R.drawable.ic_delete, getString(R.string.mt_clear_logs), getString(R.string.mt_clear_logs_msg), R.string.logs_clear,
    ) {
        ErrorLogManager.clearAll {
            if (isDestroyed) return@clearAll
            Snackbar.make(root, R.string.logs_cleared, Snackbar.LENGTH_SHORT).show()
            refresh()
        }
    }

    // ---------------------------------------------------------------- diagnóstico básico (solo a pedido)

    private fun diagnose() {
        btnDiagnose.isEnabled = false
        tvDiagnosis.isVisible = true
        tvDiagnosis.setText(R.string.mt_diagnosing)
        val target = ConfigManager.normalizeUrl(config.targetUrl)
        val connection = ConnectivityMonitor.transport(this)
        val netState = ConnectivityMonitor.state(this)
        val webView = ErrorLogManager.webViewVersion(this)
        val state = MainActivity.state
        val free = filesDir.usableSpace
        val dayAgo = System.currentTimeMillis() - 86_400_000L
        val recentCritical = entries.count { it.severity == Severity.CRITICAL && it.time >= dayAgo }
        val canWrite = filesDir.canWrite()
        Thread {
            val lines = mutableListOf<String>()
            lines += check(target != null, "URL configurada", target?.let { Uri.parse(it).host } ?: "no válida")
            lines += check(connection != null, "Red", connection ?: "sin red")
            lines += check(netState == ConnectivityMonitor.State.ONLINE, "Internet", netState.label)
            if (target != null && connection != null) {
                val host = Uri.parse(target).host.orEmpty()
                val dns = runCatching { InetAddress.getByName(host).hostAddress.orEmpty() }
                lines += check(dns.isSuccess, "DNS ($host)", dns.getOrElse { "no se pudo resolver" })
                if (dns.isSuccess) {
                    val server = ConnectivityMonitor.probeServer(target)
                    lines += check(server.status == ConnectivityMonitor.Server.OK, "Servidor del turnero", "${server.status.label} (${server.detail})")
                }
            }
            lines += check(webView != "no disponible", "WebView", webView)
            lines += check(
                state != MainActivity.BrowserState.RENDERER_GONE && state != MainActivity.BrowserState.PAGE_ERROR,
                "Navegador", state.label,
            )
            lines += check(free >= KioskApp.LOW_STORAGE_BYTES, "Almacenamiento", "${size(free)} libres")
            lines += check(canWrite, "Registro de errores", if (canWrite) "escritura correcta" else "sin permiso de escritura")
            lines += check(recentCritical == 0, "Errores críticos (24 h)", recentCritical.toString())
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                tvDiagnosis.text = lines.joinToString("\n")
                btnDiagnose.isEnabled = true
            }
        }.start()
    }

    private fun check(ok: Boolean, name: String, value: String) = "${if (ok) "✓" else "✗"} $name: $value"

    // ---------------------------------------------------------------- política de conservación

    private fun setupPolicy() {
        val policy = ErrorLogManager.policy()
        val maxOptions = ErrorLogManager.MAX_RECORDS_OPTIONS
        val maxLabels = maxOptions.map { getString(R.string.mt_records_option, it) }
        findViewById<MaterialAutoCompleteTextView>(R.id.actvMaxRecords).apply {
            setSimpleItems(maxLabels.toTypedArray())
            setText(maxLabels[maxOptions.indexOf(policy.maxRecords).coerceAtLeast(0)], false)
            setOnItemClickListener { _, _, pos, _ ->
                savePolicy(ErrorLogManager.policy().copy(maxRecords = maxOptions[pos]))
            }
        }
        val dayOptions = ErrorLogManager.RETENTION_OPTIONS
        val dayLabels = dayOptions.map { retentionLabel(it) }
        findViewById<MaterialAutoCompleteTextView>(R.id.actvRetention).apply {
            setSimpleItems(dayLabels.toTypedArray())
            setText(dayLabels[dayOptions.indexOf(policy.retentionDays).coerceAtLeast(0)], false)
            setOnItemClickListener { _, _, pos, _ ->
                savePolicy(ErrorLogManager.policy().copy(retentionDays = dayOptions[pos]))
            }
        }
    }

    private fun savePolicy(policy: ErrorLogManager.Policy) {
        ErrorLogManager.setPolicy(policy)
        Snackbar.make(root, R.string.mt_policy_saved, Snackbar.LENGTH_LONG).show()
    }

    private fun retentionLabel(days: Int) =
        if (days == 0) getString(R.string.mt_retention_unlimited) else getString(R.string.mt_retention_option, days)

    companion object {
        private val WEBVIEW_CACHE_DIRS = setOf("WebView", "org.chromium.android_webview")
    }
}
