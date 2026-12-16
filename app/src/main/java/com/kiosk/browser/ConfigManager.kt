package com.kiosk.browser

import android.content.Context
import android.content.pm.ActivityInfo
import android.net.Uri
import android.view.KeyEvent
import androidx.appcompat.app.AppCompatDelegate

class ConfigManager(context: Context) {

    private val prefs = context.getSharedPreferences("kiosk_config", Context.MODE_PRIVATE)

    var targetUrl: String
        get() = prefs.getString(KEY_URL, DEFAULT_URL) ?: DEFAULT_URL
        set(value) = prefs.edit().putString(KEY_URL, value).apply()

    var sede: String
        get() = prefs.getString(KEY_SEDE, "") ?: ""
        set(value) = prefs.edit().putString(KEY_SEDE, value).apply()

    var deviceId: String
        get() = prefs.getString(KEY_ID, "") ?: ""
        set(value) = prefs.edit().putString(KEY_ID, value).apply()

    /** Modo QA: sin fijar pantalla; se puede salir deslizando o con Atrás. */
    var qaMode: Boolean
        get() = prefs.getBoolean(KEY_QA, false)
        set(value) = prefs.edit().putBoolean(KEY_QA, value).apply()

    var customParams: String
        get() = prefs.getString(KEY_PARAMS, "") ?: ""
        set(value) = prefs.edit().putString(KEY_PARAMS, value).apply()

    var pinCode: String
        get() = prefs.getString(KEY_PIN, DEFAULT_PIN) ?: DEFAULT_PIN
        set(value) = prefs.edit().putString(KEY_PIN, value).apply()

    var exitKey: Int
        get() = prefs.getInt(KEY_EXIT, KeyEvent.KEYCODE_F12)
        set(value) = prefs.edit().putInt(KEY_EXIT, value).apply()

    var settingsKey: Int
        get() = prefs.getInt(KEY_SETTINGS, KeyEvent.KEYCODE_F2)
        set(value) = prefs.edit().putInt(KEY_SETTINGS, value).apply()

    /** Barra de progreso del WebView al cargar páginas. */
    var showProgress: Boolean
        get() = prefs.getBoolean(KEY_PROGRESS, true)
        set(value) = prefs.edit().putBoolean(KEY_PROGRESS, value).apply()

    /** ActivityInfo.SCREEN_ORIENTATION_* del kiosko (por defecto horizontal con sensor). */
    var kioskOrientation: Int
        get() = prefs.getInt(KEY_ORIENTATION, ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE)
        set(value) = prefs.edit().putInt(KEY_ORIENTATION, value).apply()

    /** Recarga automática del kiosko para liberar memoria (horas; 0 = nunca). */
    var reloadHours: Int
        get() = prefs.getInt(KEY_RELOAD, 12)
        set(value) = prefs.edit().putInt(KEY_RELOAD, value).apply()

    /** AppCompatDelegate.MODE_NIGHT_* (sistema, claro u oscuro). */
    var themeMode: Int
        get() = prefs.getInt(KEY_THEME, AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM)
        set(value) = prefs.edit().putInt(KEY_THEME, value).apply()

    fun params(): Map<String, String> = buildParams(sede, deviceId, customParams)

    fun buildTargetUrl(): String = buildUrl(targetUrl, params())

    /** Parámetros que recibe realmente la página: los de la URL base más los configurados, sin repetir claves. */
    fun effectiveParams(): Map<String, String> {
        val uri = Uri.parse(buildTargetUrl())
        return uri.queryParameterNames.associateWith { uri.getQueryParameter(it).orEmpty() }
    }

    companion object {
        const val DEFAULT_URL = "https://checkin.sabbagradiologos.com/frontdesk/check-in/welcome"
        const val DEFAULT_PIN = "1234"
        private const val KEY_QA = "qa_mode"
        private const val KEY_PROGRESS = "show_progress"
        private const val KEY_RELOAD = "reload_hours"
        private const val KEY_THEME = "theme_mode"
        private const val KEY_ORIENTATION = "kiosk_orientation"
        private const val KEY_URL = "target_url"
        private const val KEY_PARAMS = "custom_params"
        private const val KEY_SEDE = "sede"
        private const val KEY_ID = "device_id"
        private const val KEY_PIN = "pin_code"
        private const val KEY_EXIT = "exit_key"
        private const val KEY_SETTINGS = "settings_key"

        /** Agrega https:// si falta el esquema; null si no es una URL http(s) válida. */
        fun normalizeUrl(raw: String): String? {
            var url = raw.trim()
            if (url.isNotEmpty() && !url.contains("://")) url = "https://$url"
            return url.takeIf { android.webkit.URLUtil.isNetworkUrl(it) }
        }

        /**
         * sede y kiosk_id primero, luego los adicionales (que pueden sobrescribirlos si repiten clave).
         * Un campo vacío no se envía.
         */
        fun buildParams(sede: String, kioskId: String, custom: String): Map<String, String> {
            val map = LinkedHashMap<String, String>()
            if (sede.isNotBlank()) map["sede"] = sede.trim()
            if (kioskId.isNotBlank()) map["kiosk_id"] = kioskId.trim()
            map.putAll(parseParams(custom))
            return map
        }

        /**
         * base + parámetros como query, sin claves repetidas: un parámetro configurado reemplaza al
         * de la URL base con la misma clave; los demás de la base se conservan (con todos sus valores).
         * Uri.Builder maneja "?" existente, "#" y codificación.
         */
        fun buildUrl(base: String, params: Map<String, String>): String {
            val uri = Uri.parse(base)
            val builder = uri.buildUpon().clearQuery()
            uri.queryParameterNames.filter { it !in params }.forEach { name ->
                uri.getQueryParameters(name).forEach { builder.appendQueryParameter(name, it) }
            }
            params.forEach { (k, v) -> builder.appendQueryParameter(k, v) }
            return builder.build().toString()
        }

        /** "a=1&b=2" o una pareja por línea. Ignora entradas sin clave o sin valor. */
        fun parseParams(raw: String): Map<String, String> =
            raw.split('\n', '&')
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .mapNotNull { entry ->
                    val key = entry.substringBefore('=').trim()
                    val value = if ('=' in entry) entry.substringAfter('=').trim() else ""
                    if (key.isEmpty() || value.isEmpty()) null else key to value
                }
                .toMap(LinkedHashMap())
    }
}
