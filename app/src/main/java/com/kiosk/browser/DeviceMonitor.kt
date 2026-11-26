package com.kiosk.browser

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.content.ContextCompat
import java.io.File

/**
 * Lectura puntual del estado del equipo: solo cuando alguien la pide (Monitor o diagnóstico exportado).
 * Sin servicios, receptores registrados ni sondeos periódicos.
 */
object DeviceMonitor {

    enum class Level(val label: String) {
        OK("Normal"),
        WARNING("Advertencia"),
        CRITICAL("Crítico"),
        UNAVAILABLE("No disponible"),
    }

    // Umbrales (fijos y visibles en la pantalla del Monitor).
    const val RAM_WARNING_PCT = 80
    const val RAM_CRITICAL_PCT = 90
    const val STORAGE_WARNING_PCT = 15 // % libre
    const val BATTERY_WARNING_PCT = 20
    const val BATTERY_CRITICAL_PCT = 10
    const val TEMP_WARNING_C = 45.0
    const val TEMP_CRITICAL_C = 55.0

    /** percent / tempC null = el hardware no lo informa. */
    data class Battery(val percent: Int?, val charging: String, val tempC: Double?)

    data class Snapshot(
        val manufacturer: String,
        val model: String,
        val androidVersion: String,
        val apiLevel: Int,
        val appVersion: String,
        val webView: String,
        val deviceUptimeMs: Long,
        val appUptimeMs: Long,
        val ramTotal: Long,
        val ramAvailable: Long,
        val lowMemory: Boolean,
        val storageTotal: Long,
        val storageFree: Long,
        val cacheBytes: Long?,
        val battery: Battery?, // null = equipo sin batería (habitual en TV Box)
        val thermalStatus: String?, // null = Android no lo informa (API < 29)
    ) {
        val ramUsed get() = ramTotal - ramAvailable
        val ramUsedPct get() = if (ramTotal > 0) (ramUsed * 100 / ramTotal).toInt() else 0
        val storageUsed get() = storageTotal - storageFree
        val storageFreePct get() = if (storageTotal > 0) (storageFree * 100 / storageTotal).toInt() else 0
    }

    /** Hace E/S (recorre la caché): llamar fuera del hilo principal. */
    fun capture(context: Context): Snapshot {
        val app = context.applicationContext
        val mem = ActivityManager.MemoryInfo().also { app.getSystemService(ActivityManager::class.java).getMemoryInfo(it) }
        val dir = app.filesDir
        return Snapshot(
            manufacturer = Build.MANUFACTURER,
            model = Build.MODEL,
            androidVersion = Build.VERSION.RELEASE,
            apiLevel = Build.VERSION.SDK_INT,
            appVersion = try {
                app.packageManager.getPackageInfo(app.packageName, 0).versionName.orEmpty()
            } catch (_: Exception) {
                ""
            },
            webView = ErrorLogManager.webViewVersion(app),
            deviceUptimeMs = SystemClock.elapsedRealtime(),
            appUptimeMs = SystemClock.elapsedRealtime() - KioskApp.startedAt,
            ramTotal = mem.totalMem,
            ramAvailable = mem.availMem,
            lowMemory = mem.lowMemory,
            storageTotal = dir.totalSpace,
            storageFree = dir.usableSpace,
            cacheBytes = runCatching { dirSize(app.cacheDir) }.getOrNull(),
            battery = battery(app),
            thermalStatus = thermalStatus(app),
        )
    }

    /** Intent fijo del sistema: se lee sin registrar ningún receptor. */
    private fun battery(context: Context): Battery? {
        val i = ContextCompat.registerReceiver(
            context, null, IntentFilter(Intent.ACTION_BATTERY_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED,
        ) ?: return null
        if (!i.getBooleanExtra(BatteryManager.EXTRA_PRESENT, false)) return null
        val level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
        val temp = i.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)
        val charging = when (i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)) {
            BatteryManager.BATTERY_STATUS_CHARGING -> "Cargando"
            BatteryManager.BATTERY_STATUS_FULL -> "Carga completa"
            BatteryManager.BATTERY_STATUS_DISCHARGING, BatteryManager.BATTERY_STATUS_NOT_CHARGING -> "Sin cargar"
            else -> "Desconocido"
        }
        return Battery(
            percent = if (level >= 0 && scale > 0) level * 100 / scale else null,
            charging = charging,
            tempC = if (temp != Int.MIN_VALUE && temp > 0) temp / 10.0 else null, // viene en décimas de grado
        )
    }

    /**
     * Estado térmico que informa el propio sistema (API 29+). No se leen sensores de CPU de /sys:
     * en TV Box económicos no son una fuente fiable ni accesible sin permisos de sistema.
     */
    private fun thermalStatus(context: Context): String? {
        if (Build.VERSION.SDK_INT < 29) return null
        return when (context.getSystemService(PowerManager::class.java).currentThermalStatus) {
            PowerManager.THERMAL_STATUS_NONE -> "Normal"
            PowerManager.THERMAL_STATUS_LIGHT -> "Leve"
            PowerManager.THERMAL_STATUS_MODERATE -> "Moderado"
            PowerManager.THERMAL_STATUS_SEVERE -> "Severo"
            PowerManager.THERMAL_STATUS_CRITICAL -> "Crítico"
            PowerManager.THERMAL_STATUS_EMERGENCY -> "Emergencia"
            PowerManager.THERMAL_STATUS_SHUTDOWN -> "Apagado inminente"
            else -> null
        }
    }

    // ---------------------------------------------------------------- niveles (funciones puras)

    fun ramLevel(s: Snapshot): Level = when {
        s.ramTotal <= 0 -> Level.UNAVAILABLE
        s.lowMemory || s.ramUsedPct >= RAM_CRITICAL_PCT -> Level.CRITICAL
        s.ramUsedPct >= RAM_WARNING_PCT -> Level.WARNING
        else -> Level.OK
    }

    fun storageLevel(s: Snapshot): Level = when {
        s.storageTotal <= 0 -> Level.UNAVAILABLE
        s.storageFree < KioskApp.LOW_STORAGE_BYTES -> Level.CRITICAL
        s.storageFreePct < STORAGE_WARNING_PCT -> Level.WARNING
        else -> Level.OK
    }

    fun batteryLevel(b: Battery?): Level = when {
        b?.percent == null -> Level.UNAVAILABLE
        b.charging == "Cargando" || b.charging == "Carga completa" -> Level.OK
        b.percent <= BATTERY_CRITICAL_PCT -> Level.CRITICAL
        b.percent <= BATTERY_WARNING_PCT -> Level.WARNING
        else -> Level.OK
    }

    fun temperatureLevel(tempC: Double?): Level = when {
        tempC == null -> Level.UNAVAILABLE
        tempC >= TEMP_CRITICAL_C -> Level.CRITICAL
        tempC >= TEMP_WARNING_C -> Level.WARNING
        else -> Level.OK
    }

    // ---------------------------------------------------------------- utilidades compartidas

    fun dirSize(f: File): Long = if (!f.exists()) 0L else f.walkBottomUp().filter { it.isFile }.sumOf { it.length() }

    /** "2 d 3 h 15 min", "3 h 15 min" o "15 min". */
    fun formatUptime(ms: Long): String {
        val minutes = ms / 60_000
        val days = minutes / 1_440
        val hours = (minutes % 1_440) / 60
        val mins = minutes % 60
        return when {
            days > 0 -> "$days d $hours h $mins min"
            hours > 0 -> "$hours h $mins min"
            else -> "$mins min"
        }
    }
}
