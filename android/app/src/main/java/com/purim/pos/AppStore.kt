package com.purim.pos

import android.content.Context
import com.purim.pos.bridge.BridgeStore

/** The app's durable settings (SharedPreferences): server base, terminal id, web-app config. */
class AppStore(context: Context) : BridgeStore {
    private val prefs = context.applicationContext.getSharedPreferences("purim_pos", Context.MODE_PRIVATE)

    override fun getString(key: String): String? = prefs.getString(key, null)

    override fun putString(key: String, value: String) {
        prefs.edit().putString(key, value).apply()
    }

    /** Normalized server base (ServerConfig.normalize), or null before the first setup. */
    var serverBase: String?
        get() = getString(KEY_SERVER_BASE)?.let { ServerConfig.normalize(it) }
        set(value) {
            if (value == null) prefs.edit().remove(KEY_SERVER_BASE).apply() else putString(KEY_SERVER_BASE, value)
        }

    companion object {
        const val KEY_SERVER_BASE = "server_base"
    }
}
