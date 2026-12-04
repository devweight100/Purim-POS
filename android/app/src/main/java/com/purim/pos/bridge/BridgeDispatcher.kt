package com.purim.pos.bridge

import org.json.JSONArray
import org.json.JSONObject

/** What an async bridge call resolves (`ok`) or rejects with. */
class BridgeResult private constructor(val ok: Boolean, val value: Any?, val error: String?) {
    companion object {
        /** [value]: JSONObject, JSONArray, String, Number, Boolean or null. */
        fun ok(value: Any?) = BridgeResult(true, value, null)
        fun error(message: String) = BridgeResult(false, null, message)
    }
}

/** One async method of the bridge: reads its JSON args array and calls [reply] once (from any thread). */
fun interface BridgeHandler {
    fun handle(args: JSONArray, reply: (BridgeResult) -> Unit)
}

/** The customer (secondary) display as the bridge sees it. Task 14 provides the real one. */
interface DisplayPort {
    fun available(): Boolean
    /** Cashier -> customer screen snapshot (JSON text, fire-and-forget). */
    fun publish(snapshotJson: String)
    /** Customer screen -> cashier event (JSON text, fire-and-forget). */
    fun send(eventJson: String)
}

/** No customer display yet: unavailable, messages dropped (only their size is logged, never the content). */
class NoCustomerDisplay(private val log: (String) -> Unit) : DisplayPort {
    override fun available() = false
    override fun publish(snapshotJson: String) = log("display: publish ignored (no customer display), ${snapshotJson.length} chars")
    override fun send(eventJson: String) = log("display: send ignored (no customer display), ${eventJson.length} chars")
}

/**
 * The async half of the bridge: messages from bridge-shim.js, as JSON text, arriving either through
 * `WebViewCompat.addWebMessageListener` (normal path; per-frame source origin + isMainFrame) or through
 * `PurimNative.postMessage` (fallback for WebViews without WEB_MESSAGE_LISTENER).
 *
 * Page -> native:
 * - `{t:'hello'}`                              -> `{t:'display', available}`; this document becomes the page channel
 * - `{t:'call', id, method, args:[...]}`       -> `{t:'reply', id, ok:true, value}` | `{t:'reply', id, ok:false, error}`
 * - `{t:'publish', data}` / `{t:'send', data}` -> [DisplayPort] (no reply)
 * Native -> page (later tasks, via [postToPage]): e.g. `{t:'displayEvent', event}`, `{t:'display', available}`.
 *
 * Messages are ignored unless they come from the main frame on the server origin. [handlers] maps method name ->
 * handler; later tasks (print, drawer, update) only add or replace entries.
 */
class BridgeDispatcher(
    handlers: Map<String, BridgeHandler>,
    private val display: DisplayPort,
    private val log: (String) -> Unit,
) {
    private val handlers = handlers.toMap()

    /** Reply channel of the last main-frame document that said hello (for native -> page messages). */
    @Volatile
    private var pageChannel: ((String) -> Unit)? = null

    /**
     * One message from the page. [reply] must post a JSON text back to that same document (any thread may call it).
     */
    fun onMessage(json: String?, isMainFrame: Boolean, originAllowed: Boolean, reply: (String) -> Unit) {
        if (!originAllowed || !isMainFrame) {
            log("bridge: message refused (main frame on the server origin only)")
            return
        }
        val msg = try {
            JSONObject(json ?: "")
        } catch (_: Exception) {
            log("bridge: malformed message ignored")
            return
        }
        when (msg.optString("t")) {
            "hello" -> {
                pageChannel = reply
                reply(JSONObject().put("t", "display").put("available", display.available()).toString())
            }
            "call" -> call(msg, reply)
            "publish" -> display.publish(msg.opt("data")?.toString() ?: "null")
            "send" -> display.send(msg.opt("data")?.toString() ?: "null")
            else -> log("bridge: unknown message type ignored")
        }
    }

    /** Sends a message to the current page (no-op before its hello). */
    fun postToPage(message: JSONObject) {
        pageChannel?.invoke(message.toString())
    }

    private fun call(msg: JSONObject, reply: (String) -> Unit) {
        val id = msg.optString("id")
        if (!CALLBACK_ID_RE.matches(id)) {
            log("bridge: call with an invalid id ignored")
            return
        }
        var replied = false
        val once: (BridgeResult) -> Unit = { result ->
            val first = synchronized(this) { (!replied).also { replied = true } }
            if (first) reply(replyJson(id, result))
        }
        val method = msg.optString("method")
        val handler = handlers[method]
        val args = msg.opt("args")
        when {
            handler == null -> once(BridgeResult.error("unknown method: $method"))
            args !is JSONArray -> once(BridgeResult.error("invalid arguments"))
            else -> try {
                handler.handle(args, once)
            } catch (e: Exception) {
                log("bridge: $method failed: ${e.javaClass.simpleName}")
                once(BridgeResult.error(e.message ?: e.javaClass.simpleName))
            }
        }
    }

    private fun replyJson(id: String, result: BridgeResult): String = JSONObject().apply {
        put("t", "reply")
        put("id", id)
        put("ok", result.ok)
        if (result.ok) put("value", result.value ?: JSONObject.NULL) else put("error", result.error)
    }.toString()

    companion object {
        private val CALLBACK_ID_RE = Regex("^[A-Za-z0-9_-]{1,64}$")
    }
}
