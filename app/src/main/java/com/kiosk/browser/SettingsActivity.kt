package com.kiosk.browser

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.content.pm.ActivityInfo
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.widget.doAfterTextChanged
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import com.google.android.material.button.MaterialButtonToggleGroup
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.snackbar.Snackbar
import com.google.android.material.textfield.MaterialAutoCompleteTextView
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout

class SettingsActivity : AppCompatActivity() {

    private lateinit var config: ConfigManager
    private lateinit var root: View
    private lateinit var tilUrl: TextInputLayout
    private lateinit var etUrl: TextInputEditText
    private lateinit var etSede: TextInputEditText
    private lateinit var etId: TextInputEditText
    private lateinit var etParams: TextInputEditText
    private lateinit var tilPin: TextInputLayout
    private lateinit var etPin: TextInputEditText
    private lateinit var tvExitKey: TextView
    private lateinit var tvSettingsKey: TextView
    private lateinit var toggleTheme: MaterialButtonToggleGroup
    private lateinit var switchProgress: MaterialSwitch

    /** Opciones de orientación del kiosko, en el orden en que se muestran. */
    private val orientations = listOf(
        ActivityInfo.SCREEN_ORIENTATION_LOCKED to R.string.orient_keep,
        ActivityInfo.SCREEN_ORIENTATION_SENSOR to R.string.orient_auto,
        ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE to R.string.orient_landscape,
        ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT to R.string.orient_portrait,
    )
    private var orientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE

    /** true si ya se guardó algo en esta visita: al salir, el kiosko recarga con la config nueva. */
    private var saved = false

    private var exitKey = 0
    private var settingsKey = 0
    private var capturing: Capture? = null
    private var blink: ObjectAnimator? = null

    private enum class Capture { EXIT, SETTINGS }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_settings)
        config = ConfigManager(this)

        root = findViewById(R.id.root)
        tilUrl = findViewById(R.id.tilUrl)
        etUrl = findViewById(R.id.etUrl)
        etSede = findViewById(R.id.etSede)
        etId = findViewById(R.id.etId)
        etParams = findViewById(R.id.etParams)
        tilPin = findViewById(R.id.tilPin)
        etPin = findViewById(R.id.etPin)
        tvExitKey = findViewById(R.id.tvExitKey)
        tvSettingsKey = findViewById(R.id.tvSettingsKey)
        toggleTheme = findViewById(R.id.toggleTheme)
        switchProgress = findViewById(R.id.switchProgress)

        etUrl.setText(config.targetUrl)
        etSede.setText(config.sede)
        etId.setText(config.deviceId)
        etParams.setText(config.customParams)
        etPin.setText(config.pinCode)
        exitKey = savedInstanceState?.getInt(STATE_EXIT_KEY) ?: config.exitKey
        settingsKey = savedInstanceState?.getInt(STATE_SETTINGS_KEY) ?: config.settingsKey
        saved = savedInstanceState?.getBoolean(STATE_SAVED) ?: false
        if (saved) {
            setResult(RESULT_OK) // la instancia recreada debe seguir avisando que hubo cambios
            findViewById<MaterialButton>(R.id.btnCancel).setText(R.string.close)
        }
        renderKeys()
        toggleTheme.check(
            when (config.themeMode) {
                AppCompatDelegate.MODE_NIGHT_NO -> R.id.btnThemeLight
                AppCompatDelegate.MODE_NIGHT_YES -> R.id.btnThemeDark
                else -> R.id.btnThemeSystem
            }
        )
        // Tema en vivo: se guarda y aplica al tocarlo (la pantalla se recrea conservando lo escrito).
        toggleTheme.addOnButtonCheckedListener { _, id, isChecked ->
            if (!isChecked) return@addOnButtonCheckedListener
            val mode = when (id) {
                R.id.btnThemeLight -> AppCompatDelegate.MODE_NIGHT_NO
                R.id.btnThemeDark -> AppCompatDelegate.MODE_NIGHT_YES
                else -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
            }
            if (mode != config.themeMode) {
                config.themeMode = mode
                AppCompatDelegate.setDefaultNightMode(mode)
            }
        }
        switchProgress.isChecked = config.showProgress

        val labels = orientations.map { getString(it.second) }
        val actvOrientation = findViewById<MaterialAutoCompleteTextView>(R.id.actvOrientation)
        actvOrientation.setSimpleItems(labels.toTypedArray())
        val wanted = savedInstanceState?.getInt(STATE_ORIENTATION) ?: config.kioskOrientation
        val current = orientations.indexOfFirst { it.first == wanted }.coerceAtLeast(0)
        orientation = orientations[current].first
        actvOrientation.setText(labels[current], false)
        actvOrientation.setOnItemClickListener { _, _, pos, _ -> orientation = orientations[pos].first }

        // La recarga automática se retiró en 1.6: el kiosko nunca recarga la página por su cuenta.
        // Centro de errores y Mantenimiento son secciones propias del Inicio.

        etUrl.doAfterTextChanged {
            tilUrl.error = null
            renderUrlPreview()
        }
        etSede.doAfterTextChanged { renderUrlPreview() }
        etId.doAfterTextChanged { renderUrlPreview() }
        etParams.doAfterTextChanged { renderUrlPreview() }
        renderUrlPreview()
        etPin.doAfterTextChanged { tilPin.error = null }

        findViewById<MaterialToolbar>(R.id.toolbar).setNavigationOnClickListener { cancel() }
        findViewById<View>(R.id.btnCaptureExit).setOnClickListener { startCapture(Capture.EXIT) }
        findViewById<View>(R.id.btnCaptureSettings).setOnClickListener { startCapture(Capture.SETTINGS) }
        findViewById<View>(R.id.btnSave).setOnClickListener { save() }
        findViewById<View>(R.id.btnCancel).setOnClickListener { cancel() }
        findViewById<View>(R.id.btnExitHome).setOnClickListener {
            // MainActivity hace stopLockTask() + Home (solo quien inició el lock task puede detenerlo).
            setResult(RESULT_EXIT_HOME)
            finish()
        }
    }

    /** Muestra la URL exacta que abrirá el kiosko con los valores escritos (sin guardar). */
    private fun renderUrlPreview() {
        val url = ConfigManager.normalizeUrl(etUrl.text?.toString().orEmpty())
        findViewById<TextView>(R.id.tvUrlPreview).text = if (url == null) {
            getString(R.string.url_preview_invalid)
        } else {
            ConfigManager.buildUrl(
                url,
                ConfigManager.buildParams(
                    etSede.text?.toString().orEmpty(),
                    etId.text?.toString().orEmpty(),
                    etParams.text?.toString().orEmpty(),
                ),
            )
        }
    }

    private fun cancel() {
        setResult(if (saved) RESULT_OK else RESULT_CANCELED)
        finish()
    }

    private fun startCapture(target: Capture) {
        stopBlink()
        renderKeys()
        capturing = target
        currentFocus?.clearFocus() // que el campo de texto no se trague la tecla
        WindowInsetsControllerCompat(window, root).hide(WindowInsetsCompat.Type.ime())
        val label = if (target == Capture.EXIT) tvExitKey else tvSettingsKey
        label.setText(R.string.press_key)
        blink = ObjectAnimator.ofFloat(label, View.ALPHA, 1f, 0.35f).apply {
            duration = 550
            repeatMode = ValueAnimator.REVERSE
            repeatCount = ValueAnimator.INFINITE
            start()
        }
    }

    private fun stopBlink() {
        blink?.cancel()
        blink = null
        tvExitKey.alpha = 1f
        tvSettingsKey.alpha = 1f
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val target = capturing ?: return super.dispatchKeyEvent(event)
        if (event.action != KeyEvent.ACTION_DOWN) return true
        val code = event.keyCode
        if (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_UNKNOWN) {
            Snackbar.make(root, R.string.key_not_allowed, Snackbar.LENGTH_SHORT).show()
        } else if (target == Capture.EXIT) {
            exitKey = code
        } else {
            settingsKey = code
        }
        capturing = null
        stopBlink()
        renderKeys()
        return true
    }

    private fun renderKeys() {
        tvExitKey.text = keyName(exitKey)
        tvSettingsKey.text = keyName(settingsKey)
    }

    private fun save() {
        val url = ConfigManager.normalizeUrl(etUrl.text?.toString().orEmpty())
        val pin = etPin.text?.toString().orEmpty().trim()

        when {
            url == null -> {
                tilUrl.error = getString(R.string.url_invalid)
                tilUrl.shake()
                etUrl.requestFocus()
            }
            pin.isEmpty() -> {
                tilPin.error = getString(R.string.pin_empty)
                tilPin.shake()
                etPin.requestFocus()
            }
            exitKey == settingsKey -> {
                Snackbar.make(root, R.string.keys_must_differ, Snackbar.LENGTH_LONG).show()
                findViewById<View>(R.id.cardSecurity).shake()
            }
            else -> {
                config.targetUrl = url
                config.sede = etSede.text?.toString().orEmpty().trim()
                config.deviceId = etId.text?.toString().orEmpty().trim()
                config.customParams = etParams.text?.toString().orEmpty().trim()
                config.pinCode = pin
                config.exitKey = exitKey
                config.settingsKey = settingsKey
                config.showProgress = switchProgress.isChecked
                config.kioskOrientation = orientation
                // Se queda en Configuración; el resultado OK se entrega al salir.
                saved = true
                setResult(RESULT_OK)
                findViewById<MaterialButton>(R.id.btnCancel).setText(R.string.close)
                currentFocus?.clearFocus()
                WindowInsetsControllerCompat(window, root).hide(WindowInsetsCompat.Type.ime())
                Snackbar.make(root, R.string.saved_ok, Snackbar.LENGTH_SHORT).show()
            }
        }
    }

    /** Lo que no guardan solos los campos de texto, para sobrevivir al cambio de tema. */
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt(STATE_EXIT_KEY, exitKey)
        outState.putInt(STATE_SETTINGS_KEY, settingsKey)
        outState.putInt(STATE_ORIENTATION, orientation)
        outState.putBoolean(STATE_SAVED, saved)
    }

    override fun onDestroy() {
        blink?.cancel()
        super.onDestroy()
    }

    companion object {
        const val RESULT_EXIT_HOME = RESULT_FIRST_USER + 1
        private const val STATE_EXIT_KEY = "exit_key"
        private const val STATE_SETTINGS_KEY = "settings_key"
        private const val STATE_ORIENTATION = "orientation"
        private const val STATE_SAVED = "saved"
    }
}
