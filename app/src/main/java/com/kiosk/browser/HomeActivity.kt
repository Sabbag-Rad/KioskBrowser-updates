package com.kiosk.browser

import android.app.admin.DevicePolicyManager
import android.content.Intent
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.ColorRes
import androidx.annotation.DrawableRes
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import androidx.core.view.isVisible
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.button.MaterialButton
import com.google.android.material.dialog.MaterialAlertDialogBuilder

/** Inicio (sin bloqueo): acceso al navegador kiosko y a las herramientas. */
class HomeActivity : AppCompatActivity() {

    private lateinit var config: ConfigManager
    private lateinit var root: View
    private lateinit var statusChip: View
    private lateinit var statusDot: View
    private lateinit var tvStatus: TextView
    private lateinit var tvBrowserUrl: TextView
    private lateinit var tvBrowserMeta: TextView

    private data class Row(
        @DrawableRes val icon: Int,
        val title: String,
        val value: String,
        val badge: String? = null,
        @ColorRes val badgeColor: Int = R.color.status_info,
    )

    private val settingsLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            when (result.resultCode) {
                RESULT_OK -> {
                    // La confirmación de guardado ya se mostró en Configuración.
                    render()
                    applyTheme()
                }
                SettingsActivity.RESULT_EXIT_HOME -> goToAndroidHome()
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_home)
        config = ConfigManager(this)

        root = findViewById(R.id.root)
        statusChip = findViewById(R.id.statusChip)
        statusDot = findViewById(R.id.statusDot)
        tvStatus = findViewById(R.id.tvStatus)
        tvBrowserUrl = findViewById(R.id.tvBrowserUrl)
        tvBrowserMeta = findViewById(R.id.tvBrowserMeta)

        findViewById<View>(R.id.cardBrowser).setOnClickListener {
            startActivity(Intent(this, MainActivity::class.java))
        }
        findViewById<View>(R.id.cardSettings).setOnClickListener {
            askPin(config) { settingsLauncher.launch(Intent(this, SettingsActivity::class.java)) }
        }
        findViewById<View>(R.id.cardSecurity).setOnClickListener { showSecuritySheet() }
        // Herramientas administrativas: protegidas por el mismo PIN que la configuración.
        findViewById<View>(R.id.cardErrors).setOnClickListener {
            askPin(config) { startActivity(Intent(this, ErrorCenterActivity::class.java)) }
        }
        findViewById<View>(R.id.cardMaintenance).setOnClickListener {
            askPin(config) { startActivity(Intent(this, MaintenanceActivity::class.java)) }
        }
        findViewById<View>(R.id.cardMonitor).setOnClickListener {
            askPin(config) { startActivity(Intent(this, DeviceMonitorActivity::class.java)) }
        }
        findViewById<View>(R.id.cardUpdates).setOnClickListener {
            askPin(config) { startActivity(Intent(this, UpdateActivity::class.java)) }
        }
        findViewById<View>(R.id.cardInfo).setOnClickListener { showInfoSheet() }

        if (savedInstanceState == null) playIntro()
    }

    override fun onResume() {
        super.onResume()
        render()
        applyTheme()
        renderUpdates()
        UpdateManager.checkIfStale(this) { if (!isDestroyed) renderUpdates() }
    }

    /** Punto rojo (engranaje y tarjeta) y texto de Actualizaciones; sin modal ni diálogo. */
    private fun renderUpdates() {
        val newer = UpdateManager.updateAvailable(this)
        findViewById<View>(R.id.updateDot).isVisible = newer != null
        findViewById<View>(R.id.settingsDot).isVisible = newer != null
        findViewById<TextView>(R.id.tvUpdatesDesc).text = when {
            newer != null -> getString(R.string.card_updates_new, newer.version)
            UpdateManager.latest != null -> getString(R.string.card_updates_ok, UpdateManager.installedVersion(this))
            else -> getString(R.string.card_updates_check)
        }
    }

    /** Aplica el tema guardado si cambió. Devuelve true si la pantalla se va a recrear. */
    private fun applyTheme(): Boolean {
        if (AppCompatDelegate.getDefaultNightMode() == config.themeMode) return false
        AppCompatDelegate.setDefaultNightMode(config.themeMode)
        return true
    }

    private fun isDeviceOwner(): Boolean =
        getSystemService(DevicePolicyManager::class.java).isDeviceOwnerApp(packageName)

    private fun render() {
        tvBrowserUrl.text = Uri.parse(config.targetUrl).host ?: config.targetUrl
        val none = getString(R.string.not_set)
        tvBrowserMeta.text = getString(
            R.string.browser_meta,
            config.sede.ifBlank { none },
            config.deviceId.ifBlank { none },
        )

        val (label, colorRes) = when {
            config.qaMode -> R.string.status_qa to R.color.status_warning
            isDeviceOwner() -> R.string.status_owner to R.color.status_ok
            else -> R.string.status_pinning to R.color.status_info
        }
        val color = ContextCompat.getColor(this, colorRes)
        tvStatus.setText(label)
        tvStatus.setTextColor(color)
        statusDot.backgroundTintList = ColorStateList.valueOf(color)
        statusChip.backgroundTintList = ColorStateList.valueOf(ColorUtils.setAlphaComponent(color, 38))
        // Punto fijo: sin animación infinita (consumo continuo de CPU/GPU en equipos modestos).
    }

    /** Logo con rebote y tarjetas que aparecen en cascada. No bloquea los toques. */
    private fun playIntro() {
        findViewById<View>(R.id.logo).apply {
            alpha = 0f
            scaleX = 0.6f
            scaleY = 0.6f
            animate().alpha(1f).scaleX(1f).scaleY(1f)
                .setDuration(600)
                .setInterpolator(OvershootInterpolator(1.6f))
                .start()
        }
        val offset = 32 * resources.displayMetrics.density
        listOf(
            R.id.tvTitle, R.id.tvTagline, R.id.statusChip, R.id.cardBrowser,
            R.id.tvTools, R.id.cardSettings, R.id.cardSecurity, R.id.cardMaintenance, R.id.cardErrors, R.id.cardMonitor, R.id.cardUpdates, R.id.cardInfo,
        ).forEachIndexed { i, id ->
            findViewById<View>(id).apply {
                alpha = 0f
                translationY = offset
                animate().alpha(1f).translationY(0f)
                    .setStartDelay(150L + i * 70L)
                    .setDuration(420)
                    .setInterpolator(DecelerateInterpolator(2f))
                    .start()
            }
        }
    }

    private fun showSecuritySheet() {
        val owner = isDeviceOwner()
        val rows = listOf(
            if (owner) {
                Row(R.drawable.ic_lock, getString(R.string.sec_lock_title), getString(R.string.sec_lock_owner),
                    getString(R.string.badge_total), R.color.status_ok)
            } else {
                Row(R.drawable.ic_lock, getString(R.string.sec_lock_title), getString(R.string.sec_lock_pinning),
                    getString(R.string.badge_standard), R.color.status_info)
            },
            if (config.qaMode) {
                Row(R.drawable.ic_logout, getString(R.string.sec_back_title), getString(R.string.sec_back_qa),
                    getString(R.string.badge_qa), R.color.status_warning)
            } else {
                Row(R.drawable.ic_logout, getString(R.string.sec_back_title), getString(R.string.sec_back_blocked),
                    getString(R.string.badge_ok), R.color.status_ok)
            },
            if (config.pinCode == ConfigManager.DEFAULT_PIN) {
                Row(R.drawable.ic_shield, getString(R.string.sec_pin_title), getString(R.string.sec_pin_default),
                    getString(R.string.badge_review), R.color.status_warning)
            } else {
                Row(R.drawable.ic_shield, getString(R.string.sec_pin_title), getString(R.string.sec_pin_custom),
                    getString(R.string.badge_ok), R.color.status_ok)
            },
            Row(R.drawable.ic_keyboard, getString(R.string.sec_keys_title),
                getString(R.string.sec_keys_value, keyName(config.settingsKey), keyName(config.exitKey))),
            if (config.qaMode) {
                Row(R.drawable.ic_bug, getString(R.string.sec_qa_title), getString(R.string.sec_qa_on),
                    getString(R.string.badge_qa), R.color.status_warning)
            } else {
                Row(R.drawable.ic_bug, getString(R.string.sec_qa_title), getString(R.string.sec_qa_off))
            },
        )
        // Solo consulta: el modo mantenimiento se activa y desactiva desde Mantenimiento.
        openSheet(
            icon = R.drawable.ic_shield,
            title = getString(R.string.card_security_title),
            subtitle = getString(R.string.security_subtitle),
            rows = rows,
        )
    }

    private fun showInfoSheet() {
        val version = packageManager.getPackageInfo(packageName, 0).versionName ?: ""
        val rows = listOf(
            Row(R.drawable.ic_public, getString(R.string.info_about_title), getString(R.string.info_about_value)),
            Row(R.drawable.ic_tag, getString(R.string.info_version_title), version),
            Row(R.drawable.ic_settings, getString(R.string.info_dev_title), getString(R.string.developer_name)),
            Row(R.drawable.ic_keyboard, getString(R.string.info_device_title), "${Build.MANUFACTURER} ${Build.MODEL}"),
            Row(R.drawable.ic_info, getString(R.string.info_android_title),
                getString(R.string.info_android_value, Build.VERSION.RELEASE, Build.VERSION.SDK_INT)),
        )
        openSheet(
            icon = R.drawable.ic_info,
            title = getString(R.string.app_name),
            subtitle = getString(R.string.info_subtitle, version),
            rows = rows,
            actionText = getString(R.string.help_action),
            actionIcon = R.drawable.ic_help,
            action = ::showHelp,
        )
    }

    private fun openSheet(
        @DrawableRes icon: Int,
        title: String,
        subtitle: String,
        rows: List<Row>,
        actionText: String? = null,
        @DrawableRes actionIcon: Int = 0,
        action: (() -> Unit)? = null,
    ) {
        val dialog = BottomSheetDialog(this)
        val view = layoutInflater.inflate(R.layout.sheet_list, null)
        view.findViewById<ImageView>(R.id.sheetIcon).setImageResource(icon)
        view.findViewById<TextView>(R.id.sheetTitle).text = title
        view.findViewById<TextView>(R.id.sheetSubtitle).text = subtitle

        val container = view.findViewById<LinearLayout>(R.id.sheetRows)
        rows.forEachIndexed { i, row ->
            val item = layoutInflater.inflate(R.layout.item_status_row, container, false)
            item.findViewById<ImageView>(R.id.rowIcon).setImageResource(row.icon)
            item.findViewById<TextView>(R.id.rowTitle).text = row.title
            item.findViewById<TextView>(R.id.rowValue).text = row.value
            item.findViewById<TextView>(R.id.rowBadge).apply {
                isVisible = row.badge != null
                text = row.badge
                val c = ContextCompat.getColor(this@HomeActivity, row.badgeColor)
                setTextColor(c)
                backgroundTintList = ColorStateList.valueOf(ColorUtils.setAlphaComponent(c, 38))
            }
            item.alpha = 0f
            item.translationY = 16 * resources.displayMetrics.density
            item.animate().alpha(1f).translationY(0f).setStartDelay(80L + i * 50L).setDuration(300).start()
            container.addView(item)
        }

        view.findViewById<MaterialButton>(R.id.sheetAction).apply {
            isVisible = action != null
            text = actionText
            if (actionIcon != 0) setIconResource(actionIcon)
            setOnClickListener {
                dialog.dismiss()
                action?.invoke()
            }
        }

        dialog.setContentView(view)
        dialog.behavior.state = BottomSheetBehavior.STATE_EXPANDED
        dialog.behavior.skipCollapsed = true
        dialog.show()
    }

    private fun showHelp() {
        MaterialAlertDialogBuilder(this)
            .setIcon(R.drawable.ic_help)
            .setTitle(R.string.help_title)
            .setMessage(getString(R.string.help_text, keyName(config.settingsKey), keyName(config.exitKey)))
            .setPositiveButton(R.string.understood, null)
            .show()
    }
}
