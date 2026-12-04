package com.purim.pos

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Native server-address screen (Thai UI), shown on first start and when the server page cannot be loaded.
 * "ทดสอบการเชื่อมต่อ" requests `<server>/api/version`; "บันทึก" stores the normalized base and opens the POS.
 * Keyboard: Enter in the address field saves.
 */
class SetupActivity : Activity() {
    private val io = Executors.newSingleThreadExecutor()
    private lateinit var input: EditText
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_setup)
        input = findViewById(R.id.setup_server)
        status = findViewById(R.id.setup_status)

        val store = AppStore(this)
        if (savedInstanceState == null) input.setText(store.serverBase ?: "")
        intent.getStringExtra(EXTRA_MESSAGE)?.let { msg ->
            findViewById<TextView>(R.id.setup_message).apply {
                text = msg
                visibility = View.VISIBLE
            }
        }

        findViewById<Button>(R.id.setup_test).setOnClickListener { testConnection() }
        findViewById<Button>(R.id.setup_settings).setOnClickListener { startActivity(SettingsActivity.intent(this)) }
        findViewById<Button>(R.id.setup_save).setOnClickListener { save(store) }
        input.setOnEditorActionListener { _, actionId, event ->
            val enter = event?.keyCode == KeyEvent.KEYCODE_ENTER && event.action == KeyEvent.ACTION_DOWN
            if (actionId == EditorInfo.IME_ACTION_DONE || enter) {
                save(store)
                true
            } else {
                false
            }
        }
        input.requestFocus()
    }

    override fun onDestroy() {
        io.shutdownNow()
        super.onDestroy()
    }

    /** Normalized base, or null after showing why it cannot be used. */
    private fun validBase(): String? {
        val base = ServerConfig.normalize(input.text.toString())
        if (base == null) {
            status.text = getString(R.string.setup_invalid)
            return null
        }
        if (!ServerConfig.isCleartextAllowed(base)) {
            status.text = getString(R.string.setup_public_http)
            return null
        }
        input.setText(base)
        input.setSelection(base.length)
        return base
    }

    private fun testConnection() {
        val base = validBase() ?: return
        status.text = getString(R.string.setup_testing)
        io.execute {
            val text = try {
                getString(R.string.setup_ok, fetchVersion(ServerConfig.versionUrl(base)))
            } catch (e: Exception) {
                getString(R.string.setup_failed, e.message ?: e.javaClass.simpleName)
            }
            runOnUiThread { if (!isDestroyed) status.text = text }
        }
    }

    private fun save(store: AppStore) {
        val base = validBase() ?: return
        store.serverBase = base
        startActivity(
            Intent(this, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
        )
        finish()
    }

    /** GET /api/version: the running version label, or "?" when the reply has none. Throws on HTTP / network errors. */
    private fun fetchVersion(url: String): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 5000
            conn.readTimeout = 5000
            conn.instanceFollowRedirects = false
            val code = conn.responseCode
            if (code != 200) throw IllegalStateException("HTTP $code")
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            return JSONObject(body).optJSONObject("running")?.optString("label")?.takeIf { it.isNotBlank() } ?: "?"
        } finally {
            conn.disconnect()
        }
    }

    companion object {
        const val EXTRA_MESSAGE = "message"

        fun intent(context: Context, message: String?): Intent =
            Intent(context, SetupActivity::class.java).apply { if (message != null) putExtra(EXTRA_MESSAGE, message) }
    }
}
