package com.purim.pos.print

import com.purim.pos.bridge.BridgeHandler
import com.purim.pos.bridge.BridgeResult
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * `printSilent` / `kickDrawer` / `getPrinters` of the bridge. Jobs run one at a time on a single worker thread
 * (never the UI thread): render slip (UI thread, waited for) -> 1-bit raster -> [PrinterAdapter]. The adapter comes
 * from [printer] on every job, so the printer selection of later tasks needs no change here.
 *
 * Resolves like desktop `print-silent`: `{ success, printer, mode: 'raster' | 'a4-dialog', failureReason? }`.
 */
class PrintService(
    private val printer: () -> PrinterAdapter?,
    private val slips: SlipSource,
    private val a4: A4Printer,
    private val log: (String) -> Unit,
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { r -> Thread(r, "purim-print").apply { isDaemon = true } },
    /** A job that has not finished this long after it STARTED running is answered with [UNRESPONSIVE_TH]. */
    private val jobTimeoutMs: Long = 45_000,
    /** A job still waiting in the queue after this long is answered with [UNRESPONSIVE_TH] and never runs. */
    private val queueTimeoutMs: Long = 90_000,
) {
    fun handlers(): Map<String, BridgeHandler> = mapOf(
        "printSilent" to BridgeHandler { args, reply -> printSilent(args.optJSONObject(0) ?: JSONObject()) { reply(BridgeResult.ok(it)) } },
        "kickDrawer" to BridgeHandler { _, reply -> kickDrawer { reply(BridgeResult.ok(it)) } },
        "getPrinters" to BridgeHandler { _, reply -> reply(BridgeResult.ok(getPrinters())) },
    )

    fun shutdown() {
        executor.shutdownNow()
    }

    fun getPrinters(): JSONArray {
        val p = try { printer() } catch (e: Exception) { null } ?: return JSONArray()
        return JSONArray().put(JSONObject().put("name", p.name).put("displayName", p.name).put("isDefault", true).put("status", 0))
    }

    fun kickDrawer(done: (JSONObject) -> Unit) {
        runJob(done) {
            val p = printer() ?: return@runJob failure(null, NO_PRINTER_TH)
            try {
                p.openDrawer()
                JSONObject().put("success", true).put("printer", p.name)
            } catch (e: IOException) {
                failure(p.name, connectFailure(p, e))
            }
        }
    }

    /** [done] is called exactly once: from the worker thread, the job watchdog or the A4 dialog callback. */
    fun printSilent(opts: JSONObject, done: (JSONObject) -> Unit) {
        val html = SlipHtml.clean(opts.optString("html"))
        when (resolveFormat(opts.optString("format"), html)) {
            Format.LABEL -> done(failure(null, LABEL_UNSUPPORTED_TH))
            Format.A4 -> a4.print(html) { error ->
                done(if (error == null) JSONObject().put("success", true).put("printer", "A4").put("mode", "a4-dialog") else failure("A4", error))
            }
            Format.RECEIPT -> {
                val cut = opts.optBoolean("cut", true)
                runJob(done) { printReceipt(html, cut) }
            }
        }
    }

    /**
     * Queues [work] on the single worker; whatever happens (exception, hang) [done] gets one failure or result.
     * Two deadlines: [queueTimeoutMs] from queueing until the job starts (a job that timed out waiting is skipped),
     * then [jobTimeoutMs] from the moment it starts running.
     */
    private fun runJob(done: (JSONObject) -> Unit, work: () -> JSONObject) {
        val replied = AtomicBoolean(false)
        val started = AtomicBoolean(false) // set by whichever of the worker / the queue watchdog gets there first
        val once: (JSONObject) -> Unit = { if (replied.compareAndSet(false, true)) done(it) }
        val queueTimer = WATCHDOG.schedule({
            if (started.compareAndSet(false, true)) {
                log("print: job waited ${queueTimeoutMs} ms in the queue, skipped")
                once(failure(null, UNRESPONSIVE_TH))
            }
        }, queueTimeoutMs, TimeUnit.MILLISECONDS)
        try {
            executor.execute {
                if (!started.compareAndSet(false, true)) return@execute // timed out while queued: never run it late
                queueTimer.cancel(false)
                val runTimer = WATCHDOG.schedule({
                    log("print: job exceeded ${jobTimeoutMs} ms")
                    once(failure(null, UNRESPONSIVE_TH))
                }, jobTimeoutMs, TimeUnit.MILLISECONDS)
                val result = try {
                    work()
                } catch (e: Throwable) {
                    log("print: job failed ${e.javaClass.simpleName}: ${e.message}")
                    failure(null, PRINT_FAILED_TH)
                }
                runTimer.cancel(false)
                once(result)
            }
        } catch (e: RejectedExecutionException) {
            queueTimer.cancel(false)
            once(failure(null, UNRESPONSIVE_TH))
        }
    }

    private fun printReceipt(html: String, cut: Boolean): JSONObject {
        val p = printer() ?: return failure(null, NO_PRINTER_TH)
        try {
            when (val s = p.status()) {
                PrinterStatus.NoPaper -> return failure(p.name, NO_PAPER_TH)
                PrinterStatus.CoverOpen -> return failure(p.name, COVER_OPEN_TH)
                is PrinterStatus.Error -> return failure(p.name, thaiOr(s.msg, CONNECT_FAILED_TH + " (" + p.name + ")")).also { log("print: status error ${s.msg}") }
                PrinterStatus.Ok -> Unit
            }
            val dots = p.paperDots()
            val slip = renderBlocking(html, dots) ?: return failure(p.name, RENDER_FAILED_TH)
            val mono = Raster.toMono(slip.argb, slip.width, slip.height)
            if (!mono.hasInk()) {
                log("print: render produced a blank bitmap, nothing sent")
                return failure(p.name, RENDER_FAILED_TH)
            }
            p.printReceipt(mono, cut)
            return JSONObject().put("success", true).put("printer", p.name).put("mode", "raster")
        } catch (e: IOException) {
            return failure(p.name, connectFailure(p, e))
        } catch (e: RuntimeException) {
            log("print: failed ${e.javaClass.simpleName}: ${e.message}")
            return failure(p.name, PRINT_FAILED_TH)
        }
    }

    private fun renderBlocking(html: String, dots: Int): RenderedSlip? {
        val latch = CountDownLatch(1)
        var result: RenderedSlip? = null
        slips.render(html, dots) { slip, error ->
            result = slip
            if (slip == null) log("print: render failed: $error")
            latch.countDown()
        }
        return if (latch.await(RENDER_WAIT_S, TimeUnit.SECONDS)) result else null
    }

    private fun connectFailure(p: PrinterAdapter, e: IOException): String {
        log("print: ${p.name} I/O failed: ${e.javaClass.simpleName}")
        return thaiOr(e.message, CONNECT_FAILED_TH + " (" + p.name + ")")
    }

    /** Vendor adapters raise Thai messages for known conditions; any other (English) raw text is replaced by [generic]. */
    private fun thaiOr(msg: String?, generic: String) = if (msg != null && THAI.containsMatchIn(msg)) msg else generic

    private fun failure(printerName: String?, reason: String) = JSONObject().apply {
        put("success", false)
        put("printer", printerName ?: "")
        put("failureReason", reason)
        put("error", reason) // cash-drawer-service.ts reads res.error || res.output
    }

    enum class Format { RECEIPT, A4, LABEL }

    companion object {
        const val NO_PAPER_TH = "กระดาษหมด"
        const val COVER_OPEN_TH = "ฝาเครื่องพิมพ์เปิดอยู่"
        const val LABEL_UNSUPPORTED_TH = "ไม่รองรับบนเครื่อง Android"
        const val NO_PRINTER_TH = "ยังไม่ได้ตั้งค่าเครื่องพิมพ์"
        const val CONNECT_FAILED_TH = "เชื่อมต่อเครื่องพิมพ์ไม่ได้"
        const val UNRESPONSIVE_TH = "เครื่องพิมพ์ไม่ตอบสนอง"
        const val PRINT_FAILED_TH = "พิมพ์ไม่สำเร็จ"
        const val RENDER_FAILED_TH = "วาดใบเสร็จเพื่อพิมพ์ไม่สำเร็จ"
        private val THAI = Regex("[\u0E00-\u0E7F]")
        private const val RENDER_WAIT_S = 30L
        private val WATCHDOG = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "purim-print-job-watchdog").apply { isDaemon = true } }

        private val META = Regex("""<meta\s+name=["']purim-print-format["']\s+content=["'](80mm|a4)["']""", RegexOption.IGNORE_CASE)
        private val PAGE_A4 = Regex("""@page\s*\{[^}]*size:\s*A4""", RegexOption.IGNORE_CASE)

        /** Port of desktop/print-route.js `resolveFormat`: explicit format, else the purim-print-format meta, else @page. */
        fun resolveFormat(format: String?, html: String): Format {
            when (format.orEmpty().lowercase()) {
                "label" -> return Format.LABEL
                "a4" -> return Format.A4
                "80mm", "58mm" -> return Format.RECEIPT
            }
            META.find(html)?.let { return if (it.groupValues[1].lowercase() == "a4") Format.A4 else Format.RECEIPT }
            return if (PAGE_A4.containsMatchIn(html)) Format.A4 else Format.RECEIPT
        }
    }
}

/** Slip HTML sanitising shared by the receipt renderer and the A4 dialog. */
object SlipHtml {
    private val SCRIPT = Regex("<script[\\s\\S]*?</script>", RegexOption.IGNORE_CASE)
    // Attributes only: inside a start tag, quoted values are matched first (and kept) so that text like
    // "total on sale onclick=5" outside tags, or inside an attribute value, is never touched.
    private val START_TAG = Regex("""<[a-zA-Z][^\s/>]*(?:"[^"]*"|'[^']*'|[^>"'])*>""")
    private val HANDLER_OR_QUOTED = Regex("""("[^"]*"|'[^']*')|(?:\s|/|(?<=["']))+on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", RegexOption.IGNORE_CASE)

    /** Like desktop print-silent (scripts removed, the document never prints itself) plus inline `on*=` handlers. */
    fun clean(html: String): String = html.replace(SCRIPT, "").replace(START_TAG) { tag ->
        HANDLER_OR_QUOTED.replace(tag.value) { m -> m.groups[1]?.value ?: "" }
    }
}
