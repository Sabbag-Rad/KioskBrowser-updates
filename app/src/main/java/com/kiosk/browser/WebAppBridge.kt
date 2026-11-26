package com.kiosk.browser

import android.webkit.JavascriptInterface
import org.json.JSONObject

/** Expuesto en JS como window.AndroidConfig: solo consulta; la página guarda su propio estado. */
class WebAppBridge(private val config: ConfigManager) {

    /** Los mismos parámetros que lleva la URL cargada (incluida la sede escrita en la URL base). */
    @JavascriptInterface
    fun getParamsJson(): String = JSONObject(config.effectiveParams()).toString()
}
