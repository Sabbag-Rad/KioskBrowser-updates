package com.kiosk.browser

import android.os.Bundle
import android.text.format.DateFormat
import android.text.format.Formatter
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.isVisible
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import com.google.android.material.progressindicator.LinearProgressIndicator
import java.io.File
import java.util.Date

/**
 * Estado de la versión, novedades y descarga/instalación. Consulta al abrir (si está vieja) y con
 * "Buscar actualizaciones"; no hay trabajo periódico.
 */
class UpdateActivity : AppCompatActivity() {

    private lateinit var btnInstall: MaterialButton
    private lateinit var btnCheck: MaterialButton
    private lateinit var progress: LinearProgressIndicator
    private lateinit var tvStatus: TextView
    private var busy = false
    private var downloaded: File? = null // ya descargado: si faltaba el permiso no se vuelve a bajar

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_update)
        findViewById<MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { finish() }
        btnInstall = findViewById(R.id.btnInstall)
        btnCheck = findViewById(R.id.btnCheck)
        progress = findViewById(R.id.progress)
        tvStatus = findViewById(R.id.tvInstallStatus)
        header(R.id.hdrStatus, R.drawable.ic_system_update, getString(R.string.up_status), R.string.up_status_desc)

        btnCheck.setOnClickListener {
            btnCheck.isEnabled = false
            status(getString(R.string.up_checking))
            UpdateManager.check(this) {
                if (isDestroyed) return@check
                tvStatus.isVisible = false
                render()
            }
        }
        btnInstall.setOnClickListener { startInstall() }
    }

    override fun onResume() {
        super.onResume()
        render()
        UpdateManager.checkIfStale(this) { if (!isDestroyed) render() }
    }

    private fun header(id: Int, @DrawableRes icon: Int, title: String, @StringRes desc: Int) {
        val view = findViewById<View>(id)
        view.findViewById<ImageView>(R.id.headerIcon).setImageResource(icon)
        view.findViewById<TextView>(R.id.headerTitle).text = title
        view.findViewById<TextView>(R.id.headerDesc).setText(desc)
    }

    private fun render() {
        val latest = UpdateManager.latest
        val newer = UpdateManager.updateAvailable(this)
        val error = UpdateManager.lastError
        val none = getString(R.string.not_set)

        val latestText = when {
            latest != null -> latest.version
            error != null -> getString(R.string.up_failed, error)
            UpdateManager.lastCheckAt == 0L -> getString(R.string.up_checking)
            else -> getString(R.string.up_none)
        }
        val badge = when {
            latest == null -> null
            newer != null -> getString(R.string.up_badge_new)
            else -> getString(R.string.up_badge_ok)
        }
        renderStatusRows(
            findViewById<LinearLayout>(R.id.statusRows),
            listOf(
                StatusRow(R.drawable.ic_tag, getString(R.string.up_installed), UpdateManager.installedVersion(this)),
                StatusRow(
                    R.drawable.ic_system_update, getString(R.string.up_latest), latestText, badge,
                    if (newer != null) R.color.status_warning else R.color.status_ok,
                ),
                StatusRow(R.drawable.ic_info, getString(R.string.up_published), latest?.let { formatDate(it.publishedAt) } ?: none),
                StatusRow(
                    R.drawable.ic_storage, getString(R.string.up_size),
                    latest?.let { Formatter.formatShortFileSize(this, it.apkSize) } ?: none,
                ),
                StatusRow(
                    R.drawable.ic_refresh, getString(R.string.up_last_check),
                    UpdateManager.lastCheckAt.takeIf { it > 0 }
                        ?.let { DateFormat.getTimeFormat(this).format(Date(it)) } ?: getString(R.string.up_never),
                ),
            ),
        )

        findViewById<View>(R.id.cardNotes).isVisible = latest != null
        if (latest != null) {
            header(R.id.hdrNotes, R.drawable.ic_list, getString(R.string.up_notes, latest.version), R.string.up_notes_desc)
            findViewById<TextView>(R.id.tvReleaseTitle).apply {
                text = latest.title
                isVisible = latest.title.isNotBlank()
            }
            findViewById<TextView>(R.id.tvNotes).text = latest.notes.ifBlank { none }
        }

        btnInstall.isVisible = newer != null
        if (newer != null) btnInstall.text = getString(R.string.up_install, newer.version)
        btnInstall.isEnabled = !busy
        btnCheck.isEnabled = !busy
    }

    /** Fecha local legible de un instante ISO 8601 de GitHub ("2026-01-02T03:04:05Z"). */
    private fun formatDate(iso: String): String = try {
        val fmt = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", java.util.Locale.US)
        fmt.timeZone = java.util.TimeZone.getTimeZone("UTC")
        val d = fmt.parse(iso)!!
        DateFormat.getMediumDateFormat(this).format(d) + " " + DateFormat.getTimeFormat(this).format(d)
    } catch (e: Exception) {
        iso
    }

    private fun status(text: String) {
        tvStatus.isVisible = true
        tvStatus.text = text
    }

    private fun startInstall() {
        val release = UpdateManager.updateAvailable(this) ?: return
        downloaded?.takeIf { it.exists() }?.let { return finishInstall(it) }
        busy = true
        btnInstall.isEnabled = false
        btnCheck.isEnabled = false
        progress.isVisible = true
        progress.setProgressCompat(0, false)
        status(getString(R.string.up_downloading, 0))
        UpdateManager.download(this, release,
            onProgress = { pct ->
                if (!isDestroyed) {
                    progress.setProgressCompat(pct, false) // sin animación
                    status(if (pct >= 100) getString(R.string.up_verifying) else getString(R.string.up_downloading, pct))
                }
            },
            done = { result ->
                busy = false
                if (!isDestroyed) {
                    progress.isVisible = false
                    btnInstall.isEnabled = true
                    btnCheck.isEnabled = true
                    result.onSuccess { finishInstall(it) }
                        .onFailure { status(getString(R.string.up_error, it.message ?: it.javaClass.simpleName)) }
                }
            },
        )
    }

    private fun finishInstall(file: File) {
        downloaded = file
        status(getString(if (UpdateManager.install(this, file)) R.string.up_ready else R.string.up_allow))
    }
}
