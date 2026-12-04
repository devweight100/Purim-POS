package com.purim.pos

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.RadioGroup
import android.widget.TextView
import com.purim.pos.print.A4Printer
import com.purim.pos.print.IMinPrinter
import com.purim.pos.print.PrintService
import com.purim.pos.print.PrinterProvider
import com.purim.pos.print.PrinterSelector
import com.purim.pos.print.SlipRenderer
import org.json.JSONObject

/**
 * Native settings (Thai): printer kind (auto / Sunmi / iMin / LAN), LAN address, test print, cash-drawer test and the
 * server address (opens [SetupActivity]). Opened by a 3 s long press on the top-left corner of the cashier screen and
 * from the setup screen. Saved values are read by [PrinterProvider] on the next print job.
 * Keyboard: Tab / D-pad walks radio buttons -> address -> buttons; Enter in the address field saves.
 */
class SettingsActivity : Activity() {
    private lateinit var store: AppStore
    private lateinit var kind: RadioGroup
    private lateinit var lan: EditText
    private lateinit var status: TextView
    private var printService: PrintService? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_settings)
        store = AppStore(this)
        kind = findViewById(R.id.settings_kind)
        lan = findViewById(R.id.settings_lan)
        status = findViewById(R.id.settings_status)

        if (!IMinPrinter.isAvailable()) {
            findViewById<android.widget.RadioButton>(R.id.settings_kind_imin).apply {
                isEnabled = false
                setText(R.string.settings_kind_imin_missing)
            }
        }
        if (savedInstanceState == null) {
            kind.check(radioFor(store.printerKind))
            lan.setText(store.printerLan ?: "")
        }
        findViewById<Button>(R.id.settings_save).setOnClickListener { save() }
        findViewById<Button>(R.id.settings_test_print).setOnClickListener { testPrint() }
        findViewById<Button>(R.id.settings_drawer).setOnClickListener { openDrawer() }
        findViewById<Button>(R.id.settings_server).setOnClickListener { startActivity(SetupActivity.intent(this, null)) }
        findViewById<Button>(R.id.settings_close).setOnClickListener { finish() }
        lan.setOnEditorActionListener { _, actionId, event ->
            val enter = event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN
            if (actionId == EditorInfo.IME_ACTION_DONE || enter) {
                save()
                true
            } else {
                false
            }
        }
        kind.requestFocus()
    }

    override fun onDestroy() {
        printService?.shutdown()
        printService = null
        super.onDestroy()
    }

    private fun radioFor(value: String) = when (value) {
        "sunmi" -> R.id.settings_kind_sunmi
        "imin" -> R.id.settings_kind_imin
        "lan" -> R.id.settings_kind_lan
        else -> R.id.settings_kind_auto
    }

    private fun selectedKind() = when (kind.checkedRadioButtonId) {
        R.id.settings_kind_sunmi -> "sunmi"
        R.id.settings_kind_imin -> "imin"
        R.id.settings_kind_lan -> "lan"
        else -> "auto"
    }

    /** Validates and stores the form; true when saved. A blank address is fine unless the LAN kind is chosen. */
    private fun save(): Boolean {
        val typed = lan.text.toString().trim()
        val normalized = if (typed.isEmpty()) null else PrinterSelector.normalizeLan(typed)
        if (typed.isNotEmpty() && normalized == null) {
            status.text = getString(R.string.settings_lan_invalid)
            lan.requestFocus()
            return false
        }
        if (selectedKind() == "lan" && normalized == null) {
            status.text = getString(R.string.settings_lan_required)
            lan.requestFocus()
            return false
        }
        store.printerKind = selectedKind()
        store.printerLan = normalized
        if (normalized != null) lan.setText(normalized)
        status.text = getString(R.string.settings_saved)
        return true
    }

    private fun service(): PrintService {
        printService?.let { return it }
        val provider = PrinterProvider.get(this)
        val base = store.serverBase?.trimEnd('/')?.plus("/")
        val noA4 = object : A4Printer {
            override fun print(html: String, callback: (String?) -> Unit) = callback(PrintService.LABEL_UNSUPPORTED_TH)
        }
        return PrintService(
            printer = { provider.current() },
            slips = SlipRenderer(this, baseUrl = { base }),
            a4 = noA4,
            log = { Log.i(TAG, it) },
        ).also { printService = it }
    }

    private fun testPrint() {
        if (!save()) return
        status.text = getString(R.string.settings_working)
        service().printSilent(JSONObject().put("html", TEST_SLIP_HTML).put("format", "80mm"), ::showResult)
    }

    private fun openDrawer() {
        if (!save()) return
        status.text = getString(R.string.settings_working)
        service().kickDrawer(::showResult)
    }

    private fun showResult(result: JSONObject) {
        val text = if (result.optBoolean("success")) {
            getString(R.string.settings_print_ok, result.optString("printer"))
        } else {
            getString(R.string.settings_print_failed, result.optString("failureReason"))
        }
        runOnUiThread { if (!isDestroyed) status.text = text }
    }

    companion object {
        private const val TAG = "PurimPOS"

        private val TEST_SLIP_HTML = """<html><head><meta charset="utf-8"><style>
            body{margin:0;padding:8px;font:bold 22px sans-serif;color:#000}
            h1{font-size:28px;text-align:center;margin:4px 0}
            p{margin:6px 0;text-align:center}
            </style></head><body>
            <h1>ทดสอบเครื่องพิมพ์</h1>
            <p>Purim POS</p>
            <p>ภาษาไทย: กขคงจฉชซ ๐๑๒๓๔๕</p>
            <p>--------------------------------</p>
            </body></html>"""

        fun intent(context: Context) = Intent(context, SettingsActivity::class.java)
    }
}
