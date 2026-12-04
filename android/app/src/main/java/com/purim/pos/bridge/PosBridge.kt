package com.purim.pos.bridge

import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

/** Key-value persistence the bridge needs (AppStore in the app, a map in tests). */
interface BridgeStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
}

/**
 * The object added to the WebView as `PurimNative`: only what must be synchronous for the web app
 * (terminal id get/set, as in desktop/preload.js `sendSync`) plus the app version.
 * Async calls and the customer display go through [BridgeDispatcher] over `addWebMessageListener`, which knows the
 * calling frame. `addJavascriptInterface` does not (it is visible in every frame of every page), so each method
 * here refuses unless the current main-frame URL is on the server origin ([isAllowedOrigin]).
 *
 * [fallback]: only on WebViews without WEB_MESSAGE_LISTENER, `postMessage` carries the dispatcher messages instead
 * and replies are evaluated as `window.__purimNativeMessage(json)` via [deliver]; otherwise `postMessage` refuses.
 *
 * @JavascriptInterface methods run on the WebView's JavaBridge thread, not the UI thread.
 */
class PosBridge(
    private val store: BridgeStore,
    private val appVersion: String,
    private val isAllowedOrigin: () -> Boolean,
    private val log: (String) -> Unit,
    private val fallback: BridgeDispatcher? = null,
    /** Runs a JS snippet in the page; must hop to the UI thread and re-check the origin before evaluating. */
    private val deliver: (script: String) -> Unit = {},
) {
    @JavascriptInterface
    fun getTerminalId(): String? {
        if (!allowed("getTerminalId")) return null
        return store.getString(KEY_TERMINAL_ID)?.takeIf { TERMINAL_ID_RE.matches(it) }
    }

    @JavascriptInterface
    fun setTerminalId(id: String?): Boolean {
        if (!allowed("setTerminalId")) return false
        if (id == null || !TERMINAL_ID_RE.matches(id)) return false
        if (store.getString(KEY_TERMINAL_ID) != id) store.putString(KEY_TERMINAL_ID, id)
        return true
    }

    @JavascriptInterface
    fun getAppVersion(): String = if (allowed("getAppVersion")) appVersion else ""

    /** Fallback transport for [BridgeDispatcher] messages (see class doc). */
    @JavascriptInterface
    fun postMessage(json: String?) {
        val dispatcher = fallback
        if (dispatcher == null) {
            log("bridge: postMessage refused (the web message listener is in use)")
            return
        }
        if (!allowed("postMessage")) return
        dispatcher.onMessage(json, isMainFrame = true, originAllowed = true) { reply ->
            deliver("window.__purimNativeMessage&&window.__purimNativeMessage(" + JSONObject.quote(reply) + ")")
        }
    }

    private fun allowed(method: String): Boolean {
        val ok = isAllowedOrigin()
        if (!ok) log("bridge: $method refused (page is not on the server origin)")
        return ok
    }

    companion object {
        /** Same rule as desktop/main.js TERMINAL_ID_RE. */
        val TERMINAL_ID_RE = Regex("^[A-Za-z0-9_-]{8,100}$")
        const val KEY_TERMINAL_ID = "terminal_id"
        const val KEY_CONFIG = "web_config"

        /** Thai "not supported yet": what features of later tasks resolve with until they are implemented. */
        const val NOT_AVAILABLE_TH = "ยังไม่รองรับ"

        private fun notAvailable() = BridgeResult.ok(
            JSONObject()
                .put("success", false)
                .put("started", false)
                .put("failureReason", NOT_AVAILABLE_TH)
                .put("error", NOT_AVAILABLE_TH),
        )

        private fun readConfig(store: BridgeStore): JSONObject =
            store.getString(KEY_CONFIG)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()

        /**
         * Async handlers of this task for [BridgeDispatcher]. printSilent / kickDrawer / getPrinters / checkAppUpdate /
         * installAppUpdate are placeholders that resolve "not available" (never throw in the web app); MainActivity
         * overrides them with PrintService.handlers() and AppUpdater.handlers().
         */
        fun coreHandlers(store: BridgeStore, reloadPage: () -> Unit): Map<String, BridgeHandler> = mapOf(
            "getPrinters" to BridgeHandler { _, reply -> reply(BridgeResult.ok(JSONArray())) },
            "printSilent" to BridgeHandler { _, reply -> reply(notAvailable()) },
            "kickDrawer" to BridgeHandler { _, reply -> reply(notAvailable()) },
            "checkAppUpdate" to BridgeHandler { _, reply -> reply(notAvailable()) },
            "installAppUpdate" to BridgeHandler { _, reply -> reply(notAvailable()) },
            "getConfig" to BridgeHandler { _, reply -> reply(BridgeResult.ok(readConfig(store))) },
            "saveConfig" to BridgeHandler { args, reply ->
                val updates = args.optJSONObject(0)
                if (updates == null) {
                    reply(BridgeResult.error("saveConfig expects an object"))
                } else {
                    val config = readConfig(store)
                    updates.keys().forEach { key -> config.put(key, updates.get(key)) }
                    store.putString(KEY_CONFIG, config.toString())
                    reply(BridgeResult.ok(config))
                }
            },
            "reloadApp" to BridgeHandler { _, reply ->
                reloadPage()
                reply(BridgeResult.ok(null))
            },
        )
    }
}
