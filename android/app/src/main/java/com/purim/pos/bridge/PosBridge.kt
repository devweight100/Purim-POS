package com.purim.pos.bridge

import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

/** Key-value persistence the bridge needs (AppStore in the app, a map in tests). */
interface BridgeStore {
    fun getString(key: String): String?
    fun putString(key: String, value: String)
}

/** What an async bridge call resolves (`ok`) or rejects with. */
class BridgeResult private constructor(private val ok: Boolean, private val value: Any?, private val error: String?) {
    fun toJson(): String = JSONObject().apply {
        put("ok", ok)
        if (ok) put("value", value ?: JSONObject.NULL) else put("error", error)
    }.toString()

    companion object {
        /** [value]: JSONObject, JSONArray, String, Number, Boolean or null. */
        fun ok(value: Any?) = BridgeResult(true, value, null)
        fun error(message: String) = BridgeResult(false, null, message)
    }
}

/** One async method of `PurimNative.call`: reads its JSON args array and calls [reply] exactly once (any thread). */
fun interface BridgeHandler {
    fun handle(args: JSONArray, reply: (BridgeResult) -> Unit)
}

/**
 * The object added to the WebView as `PurimNative`; bridge-shim.js wraps it into `window.electronAPI`.
 *
 * Every method refuses (null / false / no-op / no reply) unless the page's current main-frame URL is on the
 * configured server origin ([isAllowedOrigin]) - the shim is only injected there, but `addJavascriptInterface`
 * itself exposes the object to any page the WebView shows.
 *
 * Async calls go through one dispatcher: [call] looks the method up in [handlers] (method name -> handler) and the
 * handler's result is delivered as `window.__purimNativeResolve(callbackId, json)` via [deliver]. Later tasks
 * (printing, drawer, update, customer display) only add or replace entries in that map.
 *
 * @JavascriptInterface methods run on the WebView's JavaBridge thread, not the UI thread.
 */
class PosBridge(
    private val store: BridgeStore,
    private val appVersion: String,
    private val isAllowedOrigin: () -> Boolean,
    /** Runs a JS snippet in the page; must hop to the UI thread and re-check the origin before evaluating. */
    private val deliver: (script: String) -> Unit,
    private val log: (String) -> Unit,
    handlers: Map<String, BridgeHandler>,
) {
    private val handlers = handlers.toMap()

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

    @JavascriptInterface
    fun call(method: String?, argsJson: String?, callbackId: String?) {
        if (!allowed("call")) return
        if (callbackId == null || !CALLBACK_ID_RE.matches(callbackId)) {
            log("bridge: call($method) with an invalid callback id ignored")
            return
        }
        val handler = method?.let { handlers[it] }
        if (handler == null) {
            reply(callbackId, BridgeResult.error("unknown method: $method"))
            return
        }
        val args = try {
            JSONArray(argsJson ?: "[]")
        } catch (_: Exception) {
            reply(callbackId, BridgeResult.error("invalid arguments"))
            return
        }
        var replied = false
        val once: (BridgeResult) -> Unit = { result ->
            synchronized(this) {
                if (!replied) {
                    replied = true
                    reply(callbackId, result)
                }
            }
        }
        try {
            handler.handle(args, once)
        } catch (e: Exception) {
            log("bridge: $method failed: ${e.javaClass.simpleName}")
            once(BridgeResult.error(e.message ?: e.javaClass.simpleName))
        }
    }

    /** A secondary (customer) display is attached. Task 14 implements the customer display. */
    @JavascriptInterface
    fun displayAvailable(): Boolean = false

    /** Cashier -> customer screen snapshot (fire-and-forget). Stub until Task 14; never logs the content. */
    @JavascriptInterface
    fun displayPublish(json: String?) {
        if (!allowed("displayPublish")) return
        log("bridge: displayPublish ignored (no customer display yet), ${json?.length ?: 0} chars")
    }

    /** Customer screen -> cashier event (fire-and-forget). Stub until Task 14; never logs the content. */
    @JavascriptInterface
    fun displaySend(json: String?) {
        if (!allowed("displaySend")) return
        log("bridge: displaySend ignored (no customer display yet), ${json?.length ?: 0} chars")
    }

    private fun allowed(method: String): Boolean {
        val ok = isAllowedOrigin()
        if (!ok) log("bridge: $method refused (page is not on the server origin)")
        return ok
    }

    private fun reply(callbackId: String, result: BridgeResult) {
        deliver(
            "window.__purimNativeResolve&&window.__purimNativeResolve(" +
                JSONObject.quote(callbackId) + "," + JSONObject.quote(result.toJson()) + ")",
        )
    }

    companion object {
        /** Same rule as desktop/main.js TERMINAL_ID_RE. */
        val TERMINAL_ID_RE = Regex("^[A-Za-z0-9_-]{8,100}$")
        private val CALLBACK_ID_RE = Regex("^[A-Za-z0-9_-]{1,64}$")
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
         * Handlers of this task. printSilent / kickDrawer / getPrinters / checkAppUpdate / installAppUpdate are
         * placeholders that resolve "not available" (never throw in the web app); later tasks replace them.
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
