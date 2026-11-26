package com.kiosk.browser

import android.app.Application
import android.content.pm.ApplicationInfo
import android.os.SystemClock
import android.text.format.Formatter
import android.webkit.WebView
import androidx.appcompat.app.AppCompatDelegate

/** Aplica el tema guardado (sistema, claro u oscuro) antes de abrir cualquier pantalla. */
class KioskApp : Application() {
    override fun onCreate() {
        super.onCreate()
        startedAt = SystemClock.elapsedRealtime()
        ErrorLogManager.init(this)
        AppCompatDelegate.setDefaultNightMode(ConfigManager(this).themeMode)
        // APK de pruebas: la página se puede inspeccionar desde Chrome en la PC (chrome://inspect).
        WebView.setWebContentsDebuggingEnabled((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0)

        UpdateManager.check(this) // consulta al abrir, en segundo plano y sin UI

        val free = filesDir.usableSpace
        if (free < LOW_STORAGE_BYTES) {
            ErrorLogManager.log(
                ErrorLogManager.Category.STORAGE, ErrorLogManager.Severity.WARNING,
                "Poco espacio libre en el almacenamiento interno",
                details = "Libre: ${Formatter.formatFileSize(this, free)}. WebView puede fallar al guardar caché o datos de la página.",
            )
        }
    }

    companion object {
        /** Momento del último inicio del proceso (para "tiempo desde el último inicio"). */
        var startedAt = 0L
            private set

        /** Por debajo de esto se considera almacenamiento bajo. */
        const val LOW_STORAGE_BYTES = 200L * 1024 * 1024
    }
}
