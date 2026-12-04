package com.purim.pos.display

import com.purim.pos.bridge.DisplayPort
import org.json.JSONObject

/**
 * Pure-Kotlin hub between the cashier page and the customer-screen page (protocol v1, JSON text both ways).
 *
 * - Cashier -> customer: [publish] keeps the newest snapshot ([lastSnapshotJson]) and forwards it to [customerSink].
 * - Customer -> cashier: [fromCustomer] validates the event, replays [lastSnapshotJson] on `hello` (so a customer page
 *   that loads late, reloads or is re-created on hot-plug is never blank) and forwards the event to [cashierSink].
 *
 * Thread-safe: publish runs on the bridge thread, fromCustomer on the customer WebView's thread. Both sinks are
 * invoked through [post] (the main-thread poster), never on the calling thread. Messages over [maxMessageBytes]
 * are dropped with a log line (size only, never content: snapshots carry names and points).
 */
class DisplayRelay(
    private val post: (() -> Unit) -> Unit,
    private val log: (String) -> Unit,
    private val availability: () -> Boolean,
    /** Called (on the publishing thread) with every accepted snapshot, e.g. to prune the media cache. */
    private val onSnapshot: (String) -> Unit = {},
    private val maxMessageBytes: Int = MAX_MESSAGE_BYTES,
) : DisplayPort {
    @Volatile
    var customerSink: ((String) -> Unit)? = null

    @Volatile
    var cashierSink: ((String) -> Unit)? = null

    @Volatile
    var lastSnapshotJson: String? = null
        private set

    override fun available(): Boolean = availability()

    override fun publish(snapshotJson: String) {
        if (tooBig(snapshotJson, "snapshot")) return
        lastSnapshotJson = snapshotJson
        try {
            onSnapshot(snapshotJson)
        } catch (e: Exception) {
            log("display: snapshot listener failed: ${e.javaClass.simpleName}")
        }
        post { customerSink?.invoke(snapshotJson) }
    }

    /** Pushes the newest snapshot to the customer page again (its page finished loading: covers a missed hello). */
    fun replayLast() {
        val snapshot = lastSnapshotJson ?: return
        post { customerSink?.invoke(snapshot) }
    }

    /** The cashier page has no reason to inject events into itself: ignored. */
    override fun send(eventJson: String) {
        log("display: send from the cashier page ignored")
    }

    /** One event from the customer page (JSON text). */
    fun fromCustomer(eventJson: String) {
        if (tooBig(eventJson, "event")) return
        val type = validType(eventJson)
        if (type == null) {
            log("display: invalid customer event ignored")
            return
        }
        if (type == "hello") {
            val snapshot = lastSnapshotJson
            if (snapshot != null) post { customerSink?.invoke(snapshot) }
        }
        post { cashierSink?.invoke(eventJson) }
    }

    private fun tooBig(text: String, what: String): Boolean {
        // UTF-8 size; a char is at most 3 bytes so only text that might be near the limit is measured exactly
        val size = if (text.length * 3 <= maxMessageBytes) text.length else text.toByteArray(Charsets.UTF_8).size
        if (size <= maxMessageBytes) return false
        log("display: $what dropped, $size bytes exceeds $maxMessageBytes")
        return true
    }

    /** Mirrors frontend protocol.ts parseDisplayEvent: v 1, `hello`, or `memberRequest` with 1-15 digits. */
    private fun validType(json: String): String? {
        val o = try {
            JSONObject(json)
        } catch (_: Exception) {
            return null
        }
        if (o.opt("v") != 1) return null
        return when (o.opt("type")) {
            "hello" -> "hello"
            "memberRequest" -> if ((o.opt("query") as? String)?.let { QUERY_RE.matches(it) } == true) "memberRequest" else null
            else -> null
        }
    }

    companion object {
        const val MAX_MESSAGE_BYTES = 512 * 1024
        private val QUERY_RE = Regex("^[0-9]{1,15}$")
    }
}
