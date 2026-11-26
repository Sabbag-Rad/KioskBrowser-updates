package com.kiosk.browser

import android.animation.ObjectAnimator
import android.app.Activity
import android.content.Intent
import android.content.res.ColorStateList
import android.text.InputType
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.ColorRes
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.appcompat.app.AlertDialog
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout

/** Nombre legible de una tecla: KEYCODE_F12 -> F12. */
fun keyName(code: Int): String = KeyEvent.keyCodeToString(code).removePrefix("KEYCODE_")

/** Tipo de la conexión activa con salida a Internet, o null si no hay conexión. Consulta puntual, sin sondeo. */
/** Fila de estado (ícono, título, valor y una etiqueta opcional de color) de Mantenimiento y Monitor. */
data class StatusRow(
    @DrawableRes val icon: Int,
    val title: String,
    val value: String,
    val badge: String? = null,
    @ColorRes val badgeColor: Int = R.color.status_ok,
)

fun Activity.renderStatusRows(container: LinearLayout, rows: List<StatusRow>) {
    container.removeAllViews()
    rows.forEach { row ->
        val item = layoutInflater.inflate(R.layout.item_status_row, container, false)
        item.findViewById<ImageView>(R.id.rowIcon).setImageResource(row.icon)
        item.findViewById<TextView>(R.id.rowTitle).text = row.title
        item.findViewById<TextView>(R.id.rowValue).text = row.value
        item.findViewById<TextView>(R.id.rowBadge).apply {
            isVisible = row.badge != null
            text = row.badge
            val c = ContextCompat.getColor(this@renderStatusRows, row.badgeColor)
            setTextColor(c)
            backgroundTintList = ColorStateList.valueOf(ColorUtils.setAlphaComponent(c, 38))
        }
        container.addView(item)
    }
}

/** Confirmación previa a una operación de limpieza o borrado. */
fun Activity.confirm(
    @DrawableRes icon: Int,
    title: String,
    message: String,
    @StringRes positive: Int,
    onConfirm: () -> Unit,
) {
    MaterialAlertDialogBuilder(this)
        .setIcon(icon)
        .setTitle(title)
        .setMessage(message)
        .setPositiveButton(positive) { _, _ -> onConfirm() }
        .setNegativeButton(R.string.cancel, null)
        .show()
}

/** Sacudida horizontal corta para señalar un error. */
fun View.shake() {
    ObjectAnimator.ofFloat(this, View.TRANSLATION_X, 0f, 18f, -18f, 12f, -12f, 6f, -6f, 0f)
        .setDuration(420)
        .start()
}

fun Activity.goToAndroidHome() {
    startActivity(
        Intent(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_HOME)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    )
}

/**
 * Diálogo con un campo protegido. Solo se cierra si [isValid] acepta el texto;
 * si no, muestra el error en el campo y lo sacude.
 */
fun Activity.showCodeDialog(
    @DrawableRes icon: Int,
    @StringRes title: Int,
    @StringRes message: Int,
    @StringRes hint: Int,
    @StringRes positive: Int,
    @StringRes errorText: Int,
    inputType: Int,
    isValid: (String) -> Boolean,
    onSuccess: () -> Unit,
): AlertDialog {
    val view = layoutInflater.inflate(R.layout.dialog_input, null)
    val til = view.findViewById<TextInputLayout>(R.id.tilInput)
    val et = view.findViewById<TextInputEditText>(R.id.etInput)
    til.hint = getString(hint)
    et.inputType = inputType

    val dialog = MaterialAlertDialogBuilder(this)
        .setIcon(icon)
        .setTitle(title)
        .setMessage(message)
        .setView(view)
        .setPositiveButton(positive, null)
        .setNegativeButton(R.string.cancel, null)
        .create()

    fun submit() {
        if (isValid(et.text?.toString().orEmpty())) {
            dialog.dismiss()
            onSuccess()
        } else {
            et.text?.clear()
            til.error = getString(errorText)
            til.shake()
        }
    }

    dialog.setOnShowListener {
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { submit() }
    }
    // "Listo" del teclado en pantalla o Enter de un teclado físico (llega como IME_NULL + evento).
    et.setOnEditorActionListener { _, actionId, event ->
        when {
            actionId == EditorInfo.IME_ACTION_DONE -> {
                submit()
                true
            }
            event?.keyCode == KeyEvent.KEYCODE_ENTER -> {
                if (event.action == KeyEvent.ACTION_DOWN) submit()
                true
            }
            else -> false
        }
    }
    et.doAfterTextChanged { if (!it.isNullOrEmpty()) til.error = null }
    dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
    dialog.show()
    et.requestFocus()
    return dialog
}

/**
 * PIN de acceso a las opciones protegidas. Con el modo mantenimiento activo el acceso administrativo
 * es libre (no hay diálogo: devuelve null); al desactivarlo se vuelve a exigir.
 */
fun Activity.askPin(config: ConfigManager, onSuccess: () -> Unit): AlertDialog? {
    if (config.qaMode) {
        onSuccess()
        return null
    }
    return pinDialog(config, onSuccess)
}

private fun Activity.pinDialog(config: ConfigManager, onSuccess: () -> Unit): AlertDialog = showCodeDialog(
    icon = R.drawable.ic_lock,
    title = R.string.pin_title,
    message = R.string.pin_message,
    hint = R.string.pin_hint,
    positive = R.string.enter,
    errorText = R.string.pin_wrong,
    inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD,
    isValid = { it == config.pinCode },
    onSuccess = onSuccess,
)
