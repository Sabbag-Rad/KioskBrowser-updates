package com.kiosk.browser

import android.content.ClipData
import android.content.Intent
import android.content.res.ColorStateList
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.R as MaterialR
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import com.google.android.material.checkbox.MaterialCheckBox
import com.google.android.material.color.MaterialColors
import com.google.android.material.datepicker.MaterialDatePicker
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.snackbar.Snackbar
import com.google.android.material.textfield.MaterialAutoCompleteTextView
import com.google.android.material.textfield.TextInputEditText
import com.kiosk.browser.ErrorLogManager.Category
import com.kiosk.browser.ErrorLogManager.Entry
import com.kiosk.browser.ErrorLogManager.Severity
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Centro de errores: resumen, filtros simultáneos (fechas, categoría, gravedad, texto), selección
 * individual o de todos los resultados filtrados, y compartir SOLO lo seleccionado en TXT o JSON.
 */
class ErrorCenterActivity : AppCompatActivity() {

    private lateinit var root: View
    private lateinit var adapter: ErrorAdapter
    private lateinit var btnFilters: MaterialButton
    private lateinit var btnDateFrom: MaterialButton
    private lateinit var btnDateTo: MaterialButton
    private lateinit var actvCategory: MaterialAutoCompleteTextView
    private lateinit var actvSeverity: MaterialAutoCompleteTextView
    private lateinit var etSearch: TextInputEditText
    private lateinit var tvSelection: TextView

    private var all: List<Entry> = emptyList()
    private var shown: List<Entry> = emptyList()
    private val selected = HashSet<String>()
    private var filter = ErrorLogManager.Filter()
    private val dayFormat = SimpleDateFormat("dd/MM/yyyy", Locale.getDefault())
    private val timeFormat = SimpleDateFormat("dd/MM/yyyy HH:mm:ss", Locale.getDefault())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_error_center)
        root = findViewById(R.id.root)
        btnFilters = findViewById(R.id.btnFilters)
        btnDateFrom = findViewById(R.id.btnDateFrom)
        btnDateTo = findViewById(R.id.btnDateTo)
        actvCategory = findViewById(R.id.actvCategory)
        actvSeverity = findViewById(R.id.actvSeverity)
        etSearch = findViewById(R.id.etSearch)
        tvSelection = findViewById(R.id.tvSelection)

        findViewById<MaterialToolbar>(R.id.toolbar).apply {
            setNavigationOnClickListener { finish() }
            setOnMenuItemClickListener { item ->
                when (item.itemId) {
                    R.id.action_share -> exportDiagnostic()
                    R.id.action_delete -> deleteSelected()
                }
                true
            }
        }

        adapter = ErrorAdapter()
        findViewById<RecyclerView>(R.id.rvErrors).apply {
            adapter = this@ErrorCenterActivity.adapter
            setHasFixedSize(true)
        }

        val filterPanel = findViewById<View>(R.id.filterPanel)
        btnFilters.setOnClickListener { filterPanel.isVisible = !filterPanel.isVisible }
        findViewById<View>(R.id.btnSelectAll).setOnClickListener {
            selected.addAll(shown.map { it.id }) // todos los resultados filtrados, no todo el registro
            adapter.notifyDataSetChanged()
            renderSelection()
        }
        findViewById<View>(R.id.btnSelectNone).setOnClickListener {
            selected.clear()
            adapter.notifyDataSetChanged()
            renderSelection()
        }
        setupFilters()
        load()
    }

    private fun setupFilters() {
        val categoryLabels = listOf(getString(R.string.ec_all_categories)) + Category.entries.map { it.label }
        actvCategory.setSimpleItems(categoryLabels.toTypedArray())
        actvCategory.setOnItemClickListener { _, _, pos, _ ->
            filter = filter.copy(category = Category.entries.getOrNull(pos - 1))
            applyFilter()
        }
        val severityLabels = listOf(getString(R.string.ec_all_severities)) + Severity.entries.map { it.label }
        actvSeverity.setSimpleItems(severityLabels.toTypedArray())
        actvSeverity.setOnItemClickListener { _, _, pos, _ ->
            filter = filter.copy(severity = Severity.entries.getOrNull(pos - 1))
            applyFilter()
        }
        etSearch.doAfterTextChanged {
            filter = filter.copy(query = it?.toString().orEmpty())
            applyFilter()
        }
        btnDateFrom.setOnClickListener { pickDate(isStart = true) }
        btnDateTo.setOnClickListener { pickDate(isStart = false) }
        findViewById<View>(R.id.btnClearFilters).setOnClickListener {
            filter = ErrorLogManager.Filter()
            etSearch.setText("")
            resetDropdowns()
            applyFilter()
        }
        resetDropdowns()
    }

    private fun resetDropdowns() {
        actvCategory.setText(getString(R.string.ec_all_categories), false)
        actvSeverity.setText(getString(R.string.ec_all_severities), false)
    }

    private fun pickDate(isStart: Boolean) {
        val picker = MaterialDatePicker.Builder.datePicker()
            .setTitleText(if (isStart) R.string.ec_date_from_title else R.string.ec_date_to_title)
            .build()
        picker.addOnPositiveButtonClickListener { utcMillis ->
            val day = ErrorLogManager.localDay(utcMillis, endOfDay = !isStart)
            val next = if (isStart) filter.copy(from = day) else filter.copy(to = day)
            if (next.from != null && next.to != null && next.from > next.to) {
                Snackbar.make(root, R.string.ec_date_invalid, Snackbar.LENGTH_LONG).show()
            } else {
                filter = next
                applyFilter()
            }
        }
        picker.show(supportFragmentManager, "date")
    }

    private fun load() {
        ErrorLogManager.load { entries ->
            if (isDestroyed) return@load
            all = entries
            selected.retainAll(entries.mapTo(HashSet()) { it.id })
            renderSummary()
            applyFilter()
        }
    }

    private fun renderSummary() {
        fun stat(id: Int, value: Int, label: Int, color: Int? = null) {
            val tile = findViewById<View>(id)
            tile.findViewById<TextView>(R.id.statValue).apply {
                text = value.toString()
                if (color != null && value > 0) setTextColor(color)
            }
            tile.findViewById<TextView>(R.id.statLabel).setText(label)
        }
        stat(R.id.statTotal, all.size, R.string.ec_stat_total)
        stat(
            R.id.statCritical, all.count { it.severity == Severity.CRITICAL }, R.string.ec_stat_critical,
            MaterialColors.getColor(root, MaterialR.attr.colorError),
        )
        stat(
            R.id.statWarning, all.count { it.severity == Severity.WARNING }, R.string.ec_stat_warning,
            ContextCompat.getColor(this, R.color.status_warning),
        )
        val last = all.firstOrNull()
        findViewById<TextView>(R.id.tvLastError).text = if (last == null) {
            getString(R.string.ec_last_none)
        } else {
            getString(R.string.ec_last, timeFormat.format(Date(last.time)), last.description)
        }
    }

    private fun applyFilter() {
        shown = ErrorLogManager.filter(all, filter)
        adapter.notifyDataSetChanged()
        findViewById<View>(R.id.emptyState).isVisible = shown.isEmpty()
        findViewById<TextView>(R.id.tvEmpty).setText(if (all.isEmpty()) R.string.logs_empty else R.string.ec_no_results)
        val active = filter.activeCount
        btnFilters.text = if (active == 0) getString(R.string.ec_filters) else getString(R.string.ec_filters_active, active)
        btnDateFrom.text = getString(R.string.ec_date_from, filter.from?.let { dayFormat.format(Date(it)) } ?: getString(R.string.ec_any))
        btnDateTo.text = getString(R.string.ec_date_to, filter.to?.let { dayFormat.format(Date(it)) } ?: getString(R.string.ec_any))
        renderSelection()
    }

    private fun renderSelection() {
        tvSelection.text = getString(R.string.ec_selection, selectedEntries().size, shown.size, all.size)
    }

    private fun toggle(entry: Entry, position: Int) {
        if (!selected.remove(entry.id)) selected.add(entry.id)
        adapter.notifyItemChanged(position)
        renderSelection()
    }

    private fun showDetails(entry: Entry) {
        MaterialAlertDialogBuilder(this)
            .setIcon(severityIcon(entry.severity))
            .setTitle("${entry.severity.label} · ${entry.category.label}")
            .setMessage(ErrorLogManager.detailText(entry))
            .setPositiveButton(R.string.close, null)
            .show()
    }

    /** Respeta filtros y selección: solo los registros marcados que siguen visibles con los filtros actuales. */
    private fun selectedEntries(): List<Entry> = shown.filter { it.id in selected }

    private enum class Format(val ext: String, val mime: String, @androidx.annotation.StringRes val label: Int) {
        TXT("txt", "text/plain", R.string.ec_format_txt),
        JSON("json", "application/json", R.string.ec_format_json),
        ZIP("zip", "application/zip", R.string.ec_format_zip),
    }

    /**
     * Exportar diagnóstico: el administrador elige secciones y formato, revisa el resumen y recién entonces
     * se comparte. Nunca se incluyen registros que no estén seleccionados; sin selección, el informe va sin registros.
     */
    private fun exportDiagnostic() {
        val chosen = selectedEntries()
        val errors = chosen.count { it.severity != Severity.WARNING }
        val warnings = chosen.size - errors
        val sections = DiagnosticExporter.Section.entries
        val labels = sections.map {
            when (it) {
                DiagnosticExporter.Section.ERRORS -> "${it.label} ($errors)"
                DiagnosticExporter.Section.WARNINGS -> "${it.label} ($warnings)"
                else -> it.label
            }
        }
        val checked = sections.map {
            when (it) {
                DiagnosticExporter.Section.ERRORS -> errors > 0
                DiagnosticExporter.Section.WARNINGS -> warnings > 0
                else -> true
            }
        }.toBooleanArray()
        MaterialAlertDialogBuilder(this)
            .setIcon(R.drawable.ic_share)
            .setTitle(R.string.dx_sections_title)
            .setMultiChoiceItems(labels.toTypedArray(), checked) { _, i, on -> checked[i] = on }
            .setPositiveButton(R.string.dx_next) { _, _ ->
                chooseFormat(chosen, sections.filterIndexed { i, _ -> checked[i] }.toSet())
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun chooseFormat(chosen: List<Entry>, sections: Set<DiagnosticExporter.Section>) {
        val formats = Format.entries
        MaterialAlertDialogBuilder(this)
            .setIcon(R.drawable.ic_share)
            .setTitle(R.string.dx_format_title)
            .setItems(formats.map { getString(it.label) }.toTypedArray()) { _, which -> buildReport(chosen, sections, formats[which]) }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun buildReport(chosen: List<Entry>, sections: Set<DiagnosticExporter.Section>, format: Format) {
        val app = applicationContext
        val target = ConfigManager(this).targetUrl
        val net = ConnectivityMonitor.state(this)
        val transport = ConnectivityMonitor.transport(this)
        val lastEngine = all.firstOrNull { it.category in DiagnosticExporter.ENGINE_CATEGORIES }
        ErrorLogManager.background({
            DiagnosticExporter.Report(
                generatedAt = System.currentTimeMillis(), device = DeviceMonitor.capture(app), connectivity = net,
                transport = transport, serverCheck = ConnectivityMonitor.lastServerCheck, targetUrl = target,
                browserState = MainActivity.state.label, lastEngineError = lastEngine, selected = chosen,
            )
        }) { report -> if (!isDestroyed) confirmShare(report, sections, format) }
    }

    /** Resumen previo: qué se incluye y qué queda siempre fuera. */
    private fun confirmShare(report: DiagnosticExporter.Report, sections: Set<DiagnosticExporter.Section>, format: Format) {
        val message = DiagnosticExporter.summary(report, sections).joinToString("\n") { "• $it" } +
            "\n\n" + getString(R.string.dx_excluded)
        MaterialAlertDialogBuilder(this)
            .setIcon(R.drawable.ic_share)
            .setTitle(getString(R.string.dx_summary_title, getString(format.label)))
            .setMessage(message)
            .setPositiveButton(R.string.logs_share) { _, _ -> writeAndShare(report, sections, format) }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun writeAndShare(report: DiagnosticExporter.Report, sections: Set<DiagnosticExporter.Section>, format: Format) {
        val dir = File(cacheDir, EXPORT_DIR)
        ErrorLogManager.background({
            runCatching {
                dir.deleteRecursively() // solo se guarda la última exportación
                dir.mkdirs()
                val base = DiagnosticExporter.baseName(report.generatedAt)
                File(dir, "$base.${format.ext}").apply {
                    when (format) {
                        Format.TXT -> writeText(DiagnosticExporter.toTxt(report, sections))
                        Format.JSON -> writeText(DiagnosticExporter.toJson(report, sections))
                        Format.ZIP -> outputStream().use {
                            DiagnosticExporter.writeZip(it, base, DiagnosticExporter.toTxt(report, sections), DiagnosticExporter.toJson(report, sections))
                        }
                    }
                }
            }
        }) { result ->
            result.onSuccess { openShareSheet(it, format.mime) }.onFailure { e ->
                ErrorLogManager.log(Category.STORAGE, Severity.ERROR, "No se pudo crear el archivo de diagnóstico", details = e.toString())
                Snackbar.make(root, R.string.ec_export_failed, Snackbar.LENGTH_LONG).show()
            }
        }
    }

    private fun openShareSheet(file: File, mime: String) {
        val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
        val send = Intent(Intent.ACTION_SEND)
            .setType(mime)
            .putExtra(Intent.EXTRA_STREAM, uri)
            .putExtra(Intent.EXTRA_SUBJECT, getString(R.string.logs_share_subject))
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = ClipData.newRawUri(file.name, uri) // el permiso de lectura llega a la app elegida
        try {
            startActivity(Intent.createChooser(send, getString(R.string.logs_share)))
        } catch (_: Exception) {
            // En modo kiosko bloqueado Android puede impedir abrir otras apps.
            Snackbar.make(root, R.string.logs_share_blocked, Snackbar.LENGTH_LONG).show()
        }
    }

    private fun deleteSelected() {
        val ids = selectedEntries().mapTo(HashSet()) { it.id }
        if (ids.isEmpty()) {
            Snackbar.make(root, R.string.ec_select_first, Snackbar.LENGTH_LONG).show()
            return
        }
        confirm(
            R.drawable.ic_delete,
            resources.getQuantityString(R.plurals.ec_delete_title, ids.size, ids.size),
            getString(R.string.ec_delete_message),
            R.string.logs_clear,
        ) {
            ErrorLogManager.delete(ids) {
                selected.clear()
                load()
                Snackbar.make(root, R.string.logs_cleared, Snackbar.LENGTH_SHORT).show()
            }
        }
    }

    private fun severityIcon(severity: Severity) = if (severity == Severity.WARNING) R.drawable.ic_warning else R.drawable.ic_error

    private fun severityColor(severity: Severity): Int = when (severity) {
        Severity.CRITICAL -> MaterialColors.getColor(root, MaterialR.attr.colorError)
        else -> ContextCompat.getColor(this, R.color.status_warning)
    }

    private inner class ErrorAdapter : RecyclerView.Adapter<ErrorHolder>() {
        override fun getItemCount() = shown.size
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
            ErrorHolder(layoutInflater.inflate(R.layout.item_error, parent, false))

        override fun onBindViewHolder(holder: ErrorHolder, position: Int) = holder.bind(shown[position])
    }

    private inner class ErrorHolder(view: View) : RecyclerView.ViewHolder(view) {
        private val check = view.findViewById<MaterialCheckBox>(R.id.cbSelect)
        private val icon = view.findViewById<ImageView>(R.id.ivSeverity)
        private val description = view.findViewById<TextView>(R.id.tvDescription)
        private val meta = view.findViewById<TextView>(R.id.tvMeta)

        init {
            view.setOnClickListener {
                val pos = adapterPosition
                if (pos != RecyclerView.NO_POSITION) toggle(shown[pos], pos)
            }
            view.findViewById<View>(R.id.btnDetails).setOnClickListener {
                val pos = adapterPosition
                if (pos != RecyclerView.NO_POSITION) showDetails(shown[pos])
            }
        }

        fun bind(entry: Entry) {
            check.isChecked = entry.id in selected
            icon.setImageResource(severityIcon(entry.severity))
            icon.imageTintList = ColorStateList.valueOf(severityColor(entry.severity))
            description.text = entry.description
            meta.text = getString(R.string.ec_meta, timeFormat.format(Date(entry.time)), entry.category.label, entry.severity.label)
            itemView.contentDescription = "${entry.severity.label}. ${entry.description}"
        }
    }

    companion object {
        const val EXPORT_DIR = "exports"
    }
}
