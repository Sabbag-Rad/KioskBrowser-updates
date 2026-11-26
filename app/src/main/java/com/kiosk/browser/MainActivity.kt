package com.kiosk.browser

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentCallbacks2
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.util.Log
import android.view.ActionMode
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.isVisible
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.google.android.material.R as MaterialR
import com.google.android.material.button.MaterialButton
import com.google.android.material.card.MaterialCardView
import com.google.android.material.color.MaterialColors
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.progressindicator.LinearProgressIndicator
import com.kiosk.browser.ErrorLogManager.Category
import com.kiosk.browser.ErrorLogManager.Severity

/**
 * Navegador kiosko. Regla principal: la página se carga una vez al iniciar y NUNCA se recarga sola
 * mientras funciona (sin intervalos, sin recarga por inactividad, al volver a primer plano ni al
 * recuperar la conexión). Solo se recarga por acción del usuario/administrador, o cuando la carga
 * había fallado y vuelve la red (no hay contenido que perder).
 */
class MainActivity : AppCompatActivity() {

    private lateinit var config: ConfigManager
    private lateinit var webView: WebView
    private lateinit var progress: LinearProgressIndicator
    private lateinit var overlay: View
    private lateinit var loadingGroup: View
    private lateinit var errorGroup: View
    private lateinit var tvErrorTitle: TextView
    private lateinit var tvError: TextView
    private lateinit var btnRetry: MaterialButton
    private lateinit var offlineBanner: View
    private var pinDialog: AlertDialog? = null
    private var exiting = false
    private var pageError = false
    private var wasOffline = false

    /** URL (con parámetros) que se cargó por última vez: si la config no cambia, no se recarga. */
    private var loadedTarget: String? = null

    /** Se cayó el proceso que dibuja la página: este WebView ya se destruyó y no se puede usar. */
    private var rendererGone = false
    private val monitorJs by lazy { assets.open("kiosk_monitor.js").bufferedReader().use { it.readText() } }
    private var monitorAtDocumentStart = false
    private var connectivity: ConnectivityMonitor? = null
    private var netState = ConnectivityMonitor.State.ONLINE

    /** Se vio Internet validado al menos una vez: evita una alarma permanente en redes que bloquean la validación de Android. */
    private var sawOnline = false
    private var serverCheckRunning = false
    private lateinit var ivErrorIcon: ImageView
    private lateinit var tvConnState: TextView
    private lateinit var tvBanner: TextView
    private lateinit var btnBanner: View
    private val hideBanner = Runnable { offlineBanner.isVisible = false }

    /** Modo QA (activado con código en Inicio → Seguridad): sin fijar pantalla y Atrás/deslizar sale. */
    private val testMode get() = config.qaMode

    private val settingsLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            when (result.resultCode) {
                RESULT_OK -> {
                    requestedOrientation = config.kioskOrientation
                    when {
                        rendererGone -> recreate() // el administrador decidió recuperar la navegación
                        pageError -> loadTarget() // la página no había cargado: no hay nada que interrumpir
                        // URL o sede nueva: no se interrumpe una operación en curso; el administrador elige cuándo.
                        config.buildTargetUrl() != loadedTarget -> askApplyNewUrl()
                        else -> Toast.makeText(this, R.string.applied_ok, Toast.LENGTH_SHORT).show()
                    }
                }
                SettingsActivity.RESULT_EXIT_HOME -> exitToHome()
            }
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        config = ConfigManager(this)
        requestedOrientation = config.kioskOrientation // elegido en Configuración
        try {
            setContentView(R.layout.activity_main)
        } catch (e: Exception) {
            // Sin WebView instalado o actualizándose: se registra y se vuelve al inicio sin cerrar la app a la fuerza.
            ErrorLogManager.log(
                Category.STARTUP, Severity.CRITICAL, "No se pudo iniciar el navegador (WebView no disponible)",
                details = Log.getStackTraceString(e),
            )
            Toast.makeText(this, R.string.startup_failed, Toast.LENGTH_LONG).show()
            finish()
            return
        }
        state = BrowserState.LOADING

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemBars()
        whitelistLockTaskIfDeviceOwner()

        webView = findViewById(R.id.webView)
        progress = findViewById(R.id.progress)
        overlay = findViewById(R.id.loadingOverlay)
        loadingGroup = findViewById(R.id.loadingGroup)
        errorGroup = findViewById(R.id.errorGroup)
        tvErrorTitle = findViewById(R.id.tvErrorTitle)
        tvError = findViewById(R.id.tvError)
        btnRetry = findViewById(R.id.btnRetry)
        offlineBanner = findViewById(R.id.offlineBanner)
        ivErrorIcon = findViewById(R.id.ivErrorIcon)
        tvConnState = findViewById(R.id.tvConnState)
        tvBanner = findViewById(R.id.tvBanner)
        btnBanner = findViewById(R.id.btnOfflineRetry)
        btnRetry.setOnClickListener {
            if (rendererGone) showPinDialog { recreate() } else manualRetry()
        }
        // Situación B: solo comprueba la conexión; nunca recarga la página que ya está funcionando.
        btnBanner.setOnClickListener {
            connectivity?.let { onConnectivity(ConnectivityMonitor.state(this)) }
            if (!isOnline()) Toast.makeText(this, R.string.offline_still, Toast.LENGTH_SHORT).show()
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false) // target=_blank y window.open se quedan en esta vista
        }
        // Sin selección de texto ni menú contextual por pulsación larga.
        webView.isLongClickable = false
        webView.isHapticFeedbackEnabled = false
        webView.setOnLongClickListener { true }
        // Descargas ignoradas: no se abre el gestor de descargas ni otra app.
        webView.setDownloadListener { _, _, _, _, _ -> }
        webView.webViewClient = object : WebViewClient() {
            // http/https se quedan en el WebView; cualquier otro esquema (intent:, tel:, market:) se bloquea
            // para que nada salga a Chrome u otra app.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val scheme = request.url.scheme?.lowercase()
                return scheme != "http" && scheme != "https"
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                pageError = false
                state = BrowserState.LOADING
                // WebView sin soporte de scripts al inicio: se inyecta aquí (lo antes posible).
                if (!monitorAtDocumentStart) view.evaluateJavascript(monitorJs, null)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                view.evaluateJavascript(KIOSK_JS, null)
                if (!pageError) {
                    state = BrowserState.OK
                    hideOverlay()
                }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                // Sin red, WebView informa ERR_INTERNET_DISCONNECTED con el código de fallo de DNS.
                val category = if (!isOnline()) Category.NETWORK else when (error.errorCode) {
                    ERROR_HOST_LOOKUP -> Category.DNS
                    ERROR_TIMEOUT -> Category.TIMEOUT
                    ERROR_CONNECT, ERROR_IO -> Category.NETWORK
                    ERROR_FAILED_SSL_HANDSHAKE -> Category.SSL
                    else -> Category.LOAD
                }
                val url = request.url.toString()
                if (request.isForMainFrame) {
                    pageError = true
                    state = BrowserState.PAGE_ERROR
                    showLoadFailure(error.description?.toString().orEmpty())
                    ErrorLogManager.log(
                        category, Severity.ERROR,
                        "No cargó la página · ${ErrorLogManager.shortUrl(url)} · ${error.description}",
                        url, error.errorCode.toString(),
                        "${request.method} $url\n\n── Cabeceras de la petición ──\n" +
                            ErrorLogManager.headers(request.requestHeaders),
                    )
                } else if (isOnline()) {
                    // Sin red fallan todos los recursos a la vez: eso ya lo cuenta el aviso de conexión.
                    ErrorLogManager.log(
                        Category.RESOURCE, Severity.WARNING,
                        "Recurso no cargado · ${request.url.host.orEmpty()} · ${error.description}",
                        url, error.errorCode.toString(),
                    )
                }
            }

            // Las APIs (fetch/XHR) las registra el monitor JS con cabeceras y respuesta; aquí solo la página.
            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (!request.isForMainFrame) return
                val url = request.url.toString()
                ErrorLogManager.log(
                    Category.HTTP,
                    if (response.statusCode >= 500) Severity.ERROR else Severity.WARNING,
                    "HTTP ${response.statusCode} · página ${ErrorLogManager.shortUrl(url)}",
                    url, response.statusCode.toString(),
                    "${request.method} $url\nEstado: ${response.statusCode} ${response.reasonPhrase.orEmpty()}" +
                        "\n\n── Cabeceras de la petición ──\n${ErrorLogManager.headers(request.requestHeaders)}" +
                        "\n\n── Cabeceras de la respuesta ──\n${ErrorLogManager.headers(response.responseHeaders)}",
                )
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                ErrorLogManager.log(
                    Category.SSL, Severity.ERROR, "Certificado inválido (bloqueado) · ${ErrorLogManager.shortUrl(error.url)}",
                    error.url, error.primaryError.toString(), error.toString(),
                )
                handler.cancel() // nunca aceptar certificados inválidos
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                val crashed = Build.VERSION.SDK_INT < 26 || detail.didCrash()
                ErrorLogManager.log(
                    Category.RENDERER, Severity.CRITICAL,
                    if (crashed) "El motor de la página falló" else "Android cerró el motor de la página por falta de memoria",
                    view.url.orEmpty(),
                    details = "La navegación quedó detenida en la pantalla de recuperación. " +
                        "Se reanuda solo cuando un administrador la recupera con el PIN (sin reinicios automáticos).",
                )
                // Según la documentación de WebView, la instancia ya no sirve: se quita y se destruye.
                rendererGone = true
                state = BrowserState.RENDERER_GONE
                (view.parent as? ViewGroup)?.removeView(view)
                view.destroy()
                showRecovery()
                return true // la app sigue viva
            }
        }
        // Prioridad alta al proceso de la página: Android lo cierra al último si falta memoria.
        if (Build.VERSION.SDK_INT >= 26) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, newProgress: Int) {
                progress.setProgressCompat(newProgress, true)
                progress.isVisible = config.showProgress && newProgress < 100
            }

            // Nunca crear ventanas/pestañas nuevas.
            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?) = false

            // <input type="file"> no abre el selector de archivos del sistema.
            override fun onShowFileChooser(
                view: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                filePathCallback.onReceiveValue(null)
                return true
            }

            // Cámara/micrófono denegados: sin diálogos de permisos.
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()

            // Errores de JavaScript y console.error de la página.
            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    ErrorLogManager.log(
                        Category.JAVASCRIPT, Severity.ERROR,
                        message.message().lineSequence().first().take(200),
                        message.sourceId().orEmpty(), "línea ${message.lineNumber()}",
                        message.message(),
                    )
                }
                return false
            }
        }
        webView.addJavascriptInterface(WebAppBridge(config), "AndroidConfig")
        webView.addJavascriptInterface(WebLogBridge(), "AndroidLog")
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(webView, monitorJs, setOf("*"))
            monitorAtDocumentStart = true
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!rendererGone && webView.canGoBack()) webView.goBack()
                else if (testMode) finish() // solo en QA; en modo normal nunca sale
            }
        })
        if (testMode) Toast.makeText(this, R.string.qa_toast_kiosk, Toast.LENGTH_LONG).show()

        // Sin estado guardado (o tras una caída de la página, que no guarda estado): carga desde cero.
        loadedTarget = savedInstanceState?.getString(STATE_TARGET)
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) {
            loadTarget()
        } else {
            overlay.isVisible = false
            state = BrowserState.OK
        }

        connectivity = ConnectivityMonitor(this, ::onConnectivity).also { it.start() }
    }

    private fun isOnline() = ConnectivityMonitor.state(this) != ConnectivityMonitor.State.NO_NETWORK

    /**
     * Cambio de conectividad (solo llega cuando el estado cambia). Nunca recarga la página:
     * A) la página no cargó -> se actualiza el indicador y el usuario decide cuándo reintentar;
     * B) la página ya funciona -> aviso discreto, la página sigue visible con su estado y sesión.
     */
    private fun onConnectivity(state: ConnectivityMonitor.State) {
        if (isDestroyed || rendererGone) return
        netState = state
        if (state == ConnectivityMonitor.State.ONLINE) sawOnline = true
        val lost = state == ConnectivityMonitor.State.NO_NETWORK || (state == ConnectivityMonitor.State.NO_INTERNET && sawOnline)
        // Página aún cargando o con error (capa visible): el aviso discreto no aplica; informa la pantalla de desconexión.
        if (pageError || overlay.isVisible) {
            offlineBanner.isVisible = false
            if (pageError) {
                tvConnState.text = if (state == ConnectivityMonitor.State.ONLINE) getString(R.string.conn_recovered_retry) else connectionLabel()
            }
            return
        }
        if (lost) {
            showBanner(recovered = false)
            if (!wasOffline) {
                wasOffline = true
                ErrorLogManager.log(Category.NETWORK, Severity.WARNING, "Se perdió la conexión a Internet (${state.label})", webView.url.orEmpty())
            }
        } else if (wasOffline) {
            wasOffline = false
            showBanner(recovered = true)
        }
    }

    private fun connectionLabel(): String =
        getString(R.string.conn_state, ConnectivityMonitor.transport(this) ?: getString(R.string.conn_none), netState.label)

    private fun showBanner(recovered: Boolean) {
        offlineBanner.removeCallbacks(hideBanner)
        val onColor = MaterialColors.getColor(
            offlineBanner, if (recovered) MaterialR.attr.colorOnPrimaryContainer else MaterialR.attr.colorOnErrorContainer,
        )
        tvBanner.setText(if (recovered) R.string.conn_recovered else R.string.offline_banner)
        tvBanner.setTextColor(onColor)
        findViewById<ImageView>(R.id.ivBanner).apply {
            setImageResource(if (recovered) R.drawable.ic_check else R.drawable.ic_wifi_off)
            imageTintList = android.content.res.ColorStateList.valueOf(onColor)
        }
        btnBanner.isVisible = !recovered
        (offlineBanner as MaterialCardView).setCardBackgroundColor(
            MaterialColors.getColor(offlineBanner, if (recovered) MaterialR.attr.colorPrimaryContainer else MaterialR.attr.colorErrorContainer),
        )
        offlineBanner.isVisible = true
        if (recovered) offlineBanner.postDelayed(hideBanner, 4_000)
    }

    /**
     * Situación A: la página principal no cargó. Se distingue sin red / sin Internet / servidor caído con una
     * sola comprobación puntual del servidor (nunca periódica).
     */
    private fun showLoadFailure(description: String) {
        val net = ConnectivityMonitor.state(this)
        netState = net
        if (net == ConnectivityMonitor.State.NO_NETWORK) {
            showOffline()
            return
        }
        showErrorScreen(getString(R.string.error_title), description, R.string.retry, R.drawable.ic_refresh, R.drawable.ic_error)
        tvConnState.setText(R.string.conn_checking_server)
        if (serverCheckRunning) return
        serverCheckRunning = true
        ConnectivityMonitor.checkServerAsync(config.targetUrl) { check ->
            serverCheckRunning = false
            if (isDestroyed || !pageError || rendererGone) return@checkServerAsync
            when {
                check.status == ConnectivityMonitor.Server.OK -> tvConnState.text = getString(R.string.conn_server_ok, connectionLabel())
                netState == ConnectivityMonitor.State.NO_INTERNET -> showOffline()
                else -> {
                    showErrorScreen(
                        getString(R.string.server_down_title), getString(R.string.server_down_message),
                        R.string.retry, R.drawable.ic_refresh, R.drawable.ic_error,
                    )
                    tvConnState.text = getString(R.string.conn_server_state, check.status.label, check.detail)
                }
            }
        }
    }

    private fun showOffline() {
        showErrorScreen(getString(R.string.offline_title), getString(R.string.offline_message), R.string.retry, R.drawable.ic_refresh, R.drawable.ic_wifi_off)
        tvConnState.text = connectionLabel()
    }

    /** Reintento manual: sin red no se intenta cargar (se informa); con red se recarga con indicador de carga. */
    private fun manualRetry() {
        if (!isOnline()) {
            netState = ConnectivityMonitor.State.NO_NETWORK
            tvConnState.setText(R.string.offline_still)
            return
        }
        retryLoad()
    }

    private fun loadTarget() {
        if (rendererGone) return
        if (ConfigManager.normalizeUrl(config.targetUrl) == null) {
            ErrorLogManager.log(Category.CONFIG, Severity.ERROR, "La URL de destino configurada no es válida", config.targetUrl)
        }
        showLoading()
        val url = config.buildTargetUrl()
        loadedTarget = url
        webView.loadUrl(url)
    }

    /** Recarga explícita de una carga que falló. */
    private fun retryLoad() {
        if (rendererGone) return
        if (webView.url.isNullOrEmpty()) {
            loadTarget()
        } else {
            showLoading()
            webView.reload()
        }
    }

    private fun showLoading() {
        overlay.animate().cancel()
        overlay.alpha = 1f
        overlay.isVisible = true
        loadingGroup.isVisible = true
        errorGroup.isVisible = false
    }

    private fun hideOverlay() {
        if (!overlay.isVisible) return
        overlay.animate().alpha(0f).setDuration(250).withEndAction { overlay.isVisible = false }.start()
    }

    /** Pantalla de recuperación tras la caída del motor: el administrador decide cuándo seguir. */
    private fun showRecovery() {
        offlineBanner.isVisible = false
        progress.isVisible = false
        showErrorScreen(getString(R.string.renderer_title), getString(R.string.renderer_message), R.string.recover, R.drawable.ic_lock, R.drawable.ic_error)
        tvConnState.isVisible = false
    }

    private fun showErrorScreen(title: String, message: String, button: Int, buttonIcon: Int, topIcon: Int) {
        overlay.animate().cancel()
        overlay.alpha = 1f
        overlay.isVisible = true
        loadingGroup.isVisible = false
        offlineBanner.isVisible = false
        ivErrorIcon.setImageResource(topIcon)
        tvErrorTitle.text = title
        tvError.text = message
        tvConnState.isVisible = true
        btnRetry.setText(button)
        btnRetry.setIconResource(buttonIcon)
        errorGroup.isVisible = true
    }

    /** Barra flotante de copiar/compartir/buscar: se cierra apenas aparece. */
    override fun onActionModeStarted(mode: ActionMode) {
        super.onActionModeStarted(mode)
        mode.finish()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val code = event.keyCode
        val isDown = event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0
        when (code) {
            config.settingsKey -> {
                if (isDown) showPinDialog { settingsLauncher.launch(Intent(this, SettingsActivity::class.java)) }
                return true
            }
            config.exitKey -> {
                if (isDown) exitToHome()
                return true
            }
            KeyEvent.KEYCODE_BACK -> {
                if (event.action == KeyEvent.ACTION_UP) onBackPressedDispatcher.onBackPressed()
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun showPinDialog(onSuccess: () -> Unit) {
        if (pinDialog?.isShowing == true) return
        pinDialog = askPin(config, onSuccess)?.also { it.setOnDismissListener { hideSystemBars() } }
    }

    /** La URL nueva se aplica al recargar a pedido o en el próximo inicio; nunca a mitad de una operación. */
    private fun askApplyNewUrl() {
        MaterialAlertDialogBuilder(this)
            .setIcon(R.drawable.ic_refresh)
            .setTitle(R.string.apply_url_title)
            .setMessage(R.string.apply_url_message)
            .setPositiveButton(R.string.apply_url_now) { _, _ -> loadTarget() }
            .setNegativeButton(R.string.apply_url_later, null)
            .setOnDismissListener { hideSystemBars() }
            .show()
    }

    private fun exitToHome() {
        exiting = true
        try {
            stopLockTask()
        } catch (_: Exception) {
        }
        goToAndroidHome()
        finish() // al reabrir la app se muestra HomeActivity
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // "Abrir navegador" con el kiosko ya abierto: se conserva la página (formularios, sesión).
        // Solo carga si cambió la configuración o si la página no había cargado.
        if (!rendererGone && (pageError || webView.url.isNullOrEmpty() || config.buildTargetUrl() != loadedTarget)) {
            loadTarget()
        }
    }

    private fun lockTaskActive(): Boolean =
        (getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE

    private fun startKioskLock() {
        if (lockTaskActive()) return
        whitelistLockTaskIfDeviceOwner() // por si el equipo pasó a Device Owner con la app ya abierta
        try {
            startLockTask()
        } catch (_: Exception) {
        }
    }

    /**
     * Modo mantenimiento: libera la fijación de pantalla para poder salir a Android.
     * stopLockTask() no quita el Device Owner ni sus políticas; solo termina el bloqueo de esta tarea.
     */
    private fun stopKioskLock() {
        if (!lockTaskActive()) return
        try {
            stopLockTask()
        } catch (_: Exception) {
        }
    }

    /** Si somos Device Owner, nos auto-autorizamos para lock task: kiosko sin diálogo de confirmación. */
    private fun whitelistLockTaskIfDeviceOwner() {
        val dpm = getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
        if (!dpm.isDeviceOwnerApp(packageName)) return
        try {
            dpm.setLockTaskPackages(ComponentName(this, AdminReceiver::class.java), arrayOf(packageName))
        } catch (_: Exception) {
        }
    }

    private fun hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    // Volver a primer plano NO recarga: solo se reanuda el WebView tal como estaba.
    override fun onResume() {
        super.onResume()
        if (!rendererGone) webView.onResume()
        hideSystemBars()
        // El estado se lee de la configuración guardada en cada regreso: tras desactivar el modo
        // mantenimiento (o reiniciar la app) el bloqueo vuelve solo.
        when {
            testMode -> stopKioskLock()
            !exiting -> startKioskLock()
        }
    }

    override fun onPause() {
        if (!rendererGone) webView.onPause()
        super.onPause()
    }

    override fun onStop() {
        super.onStop()
        exiting = false // al volver a abrir la app, se vuelve a bloquear
    }

    /**
     * Presión de memoria: se libera solo la caché en RAM del WebView. No se tocan la página abierta,
     * la caché en disco, cookies, sesiones ni almacenamiento local.
     */
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (rendererGone || !::webView.isInitialized) return
        @Suppress("DEPRECATION")
        val pressure = level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW ||
            level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL ||
            level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND
        if (!pressure) return
        webView.clearCache(false)
        @Suppress("DEPRECATION")
        if (level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) {
            ErrorLogManager.log(
                Category.MEMORY, Severity.WARNING, "Memoria del sistema críticamente baja",
                details = "Se liberó la caché en RAM del WebView. La página no se recargó.",
            )
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString(STATE_TARGET, loadedTarget)
        if (!rendererGone) webView.saveState(outState)
    }

    override fun onDestroy() {
        connectivity?.stop()
        if (::offlineBanner.isInitialized) offlineBanner.removeCallbacks(hideBanner)
        pinDialog?.dismiss()
        if (::webView.isInitialized && !rendererGone) {
            // Sin referencias colgando: se detiene, se quita de la vista y se destruye la instancia.
            webView.stopLoading()
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.destroy()
        }
        if (::webView.isInitialized && !isChangingConfigurations) state = BrowserState.CLOSED
        super.onDestroy()
    }

    /** Estado del navegador para el panel de Mantenimiento (se consulta solo al abrirlo). */
    enum class BrowserState(val label: String) {
        NOT_STARTED("Sin iniciar"),
        LOADING("Cargando página"),
        OK("Funcionando"),
        PAGE_ERROR("La página no cargó"),
        RENDERER_GONE("Motor caído · esperando recuperación"),
        CLOSED("Cerrado"),
    }

    companion object {
        private const val STATE_TARGET = "loaded_target"

        @Volatile
        var state = BrowserState.NOT_STARTED
            private set

        /**
         * Se inyecta en cada página: impide seleccionar texto (salvo en campos de texto),
         * quita el menú de pulsación larga y hace que window.open navegue en la misma vista.
         */
        private const val KIOSK_JS = """
            (function () {
              if (!document.getElementById('kiosk-lock-style')) {
                var s = document.createElement('style');
                s.id = 'kiosk-lock-style';
                s.textContent = '*:not(input):not(textarea):not([contenteditable]){' +
                  '-webkit-user-select:none!important;user-select:none!important;' +
                  '-webkit-touch-callout:none!important}';
                (document.head || document.documentElement).appendChild(s);
              }
              window.open = function (u) { if (u) { location.href = u; } return window; };
              document.addEventListener('contextmenu', function (e) { e.preventDefault(); }, true);
            })();
        """
    }
}
