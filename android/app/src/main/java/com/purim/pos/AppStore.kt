package com.purim.pos

import android.content.Context
import androidx.core.content.edit
import com.purim.pos.bridge.BridgeStore

/** The app's durable settings (SharedPreferences): server base, terminal id, web-app config. */
class AppStore(context: Context) : BridgeStore {
    private val prefs = context.applicationContext.getSharedPreferences("purim_pos", Context.MODE_PRIVATE)

    override fun getString(key: String): String? = prefs.getString(key, null)

    override fun putString(key: String, value: String) {
        prefs.edit { putString(key, value) }
    }

    /** Normalized server base (ServerConfig.normalize), or null before the first setup. */
    var serverBase: String?
        get() = getString(KEY_SERVER_BASE)?.let { ServerConfig.normalize(it) }
        set(value) {
            if (value == null) prefs.edit { remove(KEY_SERVER_BASE) } else putString(KEY_SERVER_BASE, value)
        }

    /** Printer choice from the settings screen: `auto | sunmi | imin | lan` (default auto). */
    var printerKind: String
        get() = getString(KEY_PRINTER_KIND) ?: "auto"
        set(value) = putString(KEY_PRINTER_KIND, value)

    /** LAN printer "host:port" (PrinterSelector.normalizeLan), or null. */
    var printerLan: String?
        get() = getString(KEY_PRINTER_LAN)?.takeIf { it.isNotBlank() }
        set(value) {
            if (value.isNullOrBlank()) prefs.edit { remove(KEY_PRINTER_LAN) } else putString(KEY_PRINTER_LAN, value)
        }

    companion object {
        const val KEY_SERVER_BASE = "server_base"
        const val KEY_PRINTER_KIND = "printer_kind"
        const val KEY_PRINTER_LAN = "printer_lan"
    }
}
