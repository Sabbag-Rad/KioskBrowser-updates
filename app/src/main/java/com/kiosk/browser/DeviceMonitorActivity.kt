package com.kiosk.browser

import android.os.Bundle
import android.text.format.Formatter
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.progressindicator.LinearProgressIndicator
import com.kiosk.browser.DeviceMonitor.Level

/**
 * Monitor de dispositivo. Lee el estado al abrir o volver a la pantalla y con "Actualizar"; nada más.
 * Sin sondeos periódicos ni servicios: al salir no queda ningún trabajo pendiente.
 */
class DeviceMonitorActivity : AppCompatActivity() {

    private lateinit var toolbar: MaterialToolbar
    private var loading = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_device_monitor)
        toolbar = findViewById(R.id.toolbar)
        toolbar.setNavigationOnClickListener { finish() }
        toolbar.setOnMenuItemClickListener {
            refresh()
            true
        }
        header(R.id.hdrMemory, R.drawable.ic_memory, R.string.dm_memory, R.string.dm_memory_desc)
        header(R.id.hdrStorage, R.drawable.ic_storage, R.string.dm_storage, R.string.dm_storage_desc)
        header(R.id.hdrSystem, R.drawable.ic_info, R.string.dm_system, R.string.dm_system_desc)
        header(R.id.hdrBattery, R.drawable.ic_battery, R.string.dm_battery, R.string.dm_battery_desc)
        header(R.id.hdrUptime, R.drawable.ic_refresh, R.string.dm_uptime, R.string.dm_uptime_desc)
        findViewById<TextView>(R.id.tvThresholds).text = getString(
            R.string.dm_thresholds,
            DeviceMonitor.RAM_WARNING_PCT, DeviceMonitor.RAM_CRITICAL_PCT,
            DeviceMonitor.STORAGE_WARNING_PCT, size(KioskApp.LOW_STORAGE_BYTES),
            DeviceMonitor.BATTERY_WARNING_PCT, DeviceMonitor.BATTERY_CRITICAL_PCT,
            DeviceMonitor.TEMP_WARNING_C.toInt(), DeviceMonitor.TEMP_CRITICAL_C.toInt(),
        )
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    private fun header(id: Int, @DrawableRes icon: Int, @StringRes title: Int, @StringRes desc: Int) {
        val view = findViewById<View>(id)
        view.findViewById<ImageView>(R.id.headerIcon).setImageResource(icon)
        view.findViewById<TextView>(R.id.headerTitle).setText(title)
        view.findViewById<TextView>(R.id.headerDesc).setText(desc)
    }

    private fun refresh() {
        if (loading) return
        loading = true
        toolbar.setSubtitle(R.string.dm_updating)
        val app = applicationContext
        ErrorLogManager.background({ DeviceMonitor.capture(app) }) { s ->
            loading = false
            if (!isDestroyed) render(s)
        }
    }

    private fun size(bytes: Long) = Formatter.formatShortFileSize(this, bytes)

    private fun badge(level: Level) = getString(
        when (level) {
            Level.OK -> R.string.dm_level_ok
            Level.WARNING -> R.string.dm_level_warning
            Level.CRITICAL -> R.string.dm_level_critical
            Level.UNAVAILABLE -> R.string.dm_level_unavailable
        },
    )

    private fun color(level: Level) = when (level) {
        Level.OK -> R.color.status_ok
        Level.WARNING -> R.color.status_warning
        Level.CRITICAL -> R.color.status_error
        Level.UNAVAILABLE -> R.color.status_info
    }

    private fun row(@DrawableRes icon: Int, @StringRes title: Int, value: String, level: Level? = null) =
        StatusRow(icon, getString(title), value, level?.let(::badge), level?.let(::color) ?: R.color.status_ok)

    private fun render(s: DeviceMonitor.Snapshot) {
        val na = getString(R.string.dm_not_available)
        toolbar.subtitle = getString(R.string.dm_updated_at, java.text.DateFormat.getTimeInstance().format(java.util.Date()))

        val ram = DeviceMonitor.ramLevel(s)
        findViewById<LinearProgressIndicator>(R.id.ramBar).apply {
            setProgressCompat(s.ramUsedPct, false) // sin animación
            setIndicatorColor(ContextCompat.getColor(this@DeviceMonitorActivity, color(ram)))
        }
        renderStatusRows(
            findViewById<LinearLayout>(R.id.memoryRows),
            listOf(
                row(R.drawable.ic_memory, R.string.dm_ram_total, size(s.ramTotal)),
                row(R.drawable.ic_memory, R.string.dm_ram_available, size(s.ramAvailable)),
                row(R.drawable.ic_memory, R.string.dm_ram_used, "${size(s.ramUsed)} (${s.ramUsedPct} %)", ram),
            ),
        )

        renderStatusRows(
            findViewById<LinearLayout>(R.id.storageRows),
            listOf(
                row(R.drawable.ic_storage, R.string.dm_storage_total, size(s.storageTotal)),
                row(R.drawable.ic_storage, R.string.dm_storage_free, "${size(s.storageFree)} (${s.storageFreePct} %)", DeviceMonitor.storageLevel(s)),
                row(R.drawable.ic_storage, R.string.dm_storage_used, size(s.storageUsed)),
                row(R.drawable.ic_public, R.string.dm_cache, s.cacheBytes?.let(::size) ?: na),
            ),
        )

        renderStatusRows(
            findViewById<LinearLayout>(R.id.systemRows),
            listOf(
                row(R.drawable.ic_keyboard, R.string.dm_manufacturer, s.manufacturer),
                row(R.drawable.ic_keyboard, R.string.dm_model, s.model),
                row(R.drawable.ic_info, R.string.info_android_title, getString(R.string.info_android_value, s.androidVersion, s.apiLevel)),
                row(R.drawable.ic_tag, R.string.dm_app_version, s.appVersion),
                row(R.drawable.ic_code, R.string.mt_row_webview_version, s.webView),
                row(R.drawable.ic_public, R.string.mt_row_webview_state, MainActivity.state.label),
            ),
        )

        val b = s.battery
        renderStatusRows(
            findViewById<LinearLayout>(R.id.batteryRows),
            listOf(
                row(R.drawable.ic_battery, R.string.dm_battery_level,
                    when {
                        b == null -> getString(R.string.dm_no_battery)
                        b.percent == null -> na
                        else -> "${b.percent} %"
                    },
                    DeviceMonitor.batteryLevel(b)),
                row(R.drawable.ic_battery, R.string.dm_battery_charging, b?.charging ?: na),
                row(R.drawable.ic_battery, R.string.dm_battery_temp, b?.tempC?.let { "$it °C" } ?: na, DeviceMonitor.temperatureLevel(b?.tempC)),
                row(R.drawable.ic_info, R.string.dm_thermal, s.thermalStatus ?: getString(R.string.dm_thermal_na)),
            ),
        )

        renderStatusRows(
            findViewById<LinearLayout>(R.id.uptimeRows),
            listOf(
                row(R.drawable.ic_refresh, R.string.dm_device_uptime, DeviceMonitor.formatUptime(s.deviceUptimeMs)),
                row(R.drawable.ic_refresh, R.string.dm_app_uptime, DeviceMonitor.formatUptime(s.appUptimeMs)),
            ),
        )
    }
}
