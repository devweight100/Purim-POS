package com.purim.pos.print

import com.purim.pos.bridge.BridgeHandler
import com.purim.pos.bridge.BridgeResult
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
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
) {
    fun handlers(): Map<String, BridgeHandler> = mapOf(
        "printSilent" to BridgeHandler { args, reply -> printSilent(args.optJSONObject(0) ?: JSONObject()) { reply(BridgeResult.ok(it)) } },
        "kickDrawer" to BridgeHandler { _, reply -> kickDrawer { reply(BridgeResult.ok(it)) } },
        "getPrinters" to BridgeHandler { _, reply -> reply(BridgeResult.ok(getPrinters())) },
    )

    fun getPrinters(): JSONArray {
        val p = printer() ?: return JSONArray()
        return JSONArray().put(JSONObject().put("name", p.name).put("displayName", p.name).put("isDefault", true).put("status", 0))
    }

    fun kickDrawer(done: (JSONObject) -> Unit) {
        executor.execute {
            val p = printer()
            done(
                if (p == null) failure(null, NO_PRINTER_TH) else try {
                    p.openDrawer()
                    JSONObject().put("success", true).put("printer", p.name)
                } catch (e: IOException) {
                    failure(p.name, connectFailure(p, e))
                },
            )
        }
    }

    /** [done] is called once, from the worker thread (or the A4 dialog callback). */
    fun printSilent(opts: JSONObject, done: (JSONObject) -> Unit) {
        val html = opts.optString("html").replace(Regex("<script[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), "")
        when (resolveFormat(opts.optString("format"), html)) {
            Format.LABEL -> done(failure(null, LABEL_UNSUPPORTED_TH))
            Format.A4 -> a4.print(html) { error ->
                done(if (error == null) JSONObject().put("success", true).put("printer", "A4").put("mode", "a4-dialog") else failure("A4", error))
            }
            Format.RECEIPT -> {
                val cut = opts.optBoolean("cut", true)
                executor.execute { done(printReceipt(html, cut)) }
            }
        }
    }

    private fun printReceipt(html: String, cut: Boolean): JSONObject {
        val p = printer() ?: return failure(null, NO_PRINTER_TH)
        try {
            when (val s = p.status()) {
                PrinterStatus.NoPaper -> return failure(p.name, NO_PAPER_TH)
                PrinterStatus.CoverOpen -> return failure(p.name, COVER_OPEN_TH)
                is PrinterStatus.Error -> return failure(p.name, CONNECT_FAILED_TH + " (" + p.name + ")").also { log("print: status error ${s.msg}") }
                PrinterStatus.Ok -> Unit
            }
            val slip = renderBlocking(html) ?: return failure(p.name, RENDER_FAILED_TH)
            p.printBitmap(Raster.toMono(slip.argb, slip.width, slip.height))
            if (cut) p.cut()
            return JSONObject().put("success", true).put("printer", p.name).put("mode", "raster")
        } catch (e: IOException) {
            return failure(p.name, connectFailure(p, e))
        } catch (e: RuntimeException) {
            log("print: failed ${e.javaClass.simpleName}")
            return failure(p.name, e.message ?: e.javaClass.simpleName)
        }
    }

    private fun renderBlocking(html: String): RenderedSlip? {
        val latch = CountDownLatch(1)
        var result: RenderedSlip? = null
        slips.render(html) { slip, error ->
            result = slip
            if (slip == null) log("print: render failed: $error")
            latch.countDown()
        }
        return if (latch.await(RENDER_WAIT_S, TimeUnit.SECONDS)) result else null
    }

    private fun connectFailure(p: PrinterAdapter, e: IOException): String {
        log("print: ${p.name} I/O failed: ${e.javaClass.simpleName}")
        return CONNECT_FAILED_TH + " (" + p.name + ")"
    }

    private fun failure(printerName: String?, reason: String) = JSONObject().apply {
        put("success", false)
        put("printer", printerName ?: "")
        put("failureReason", reason)
    }

    enum class Format { RECEIPT, A4, LABEL }

    companion object {
        const val NO_PAPER_TH = "กระดาษหมด"
        const val COVER_OPEN_TH = "ฝาเครื่องพิมพ์เปิดอยู่"
        const val LABEL_UNSUPPORTED_TH = "ไม่รองรับบนเครื่อง Android"
        const val NO_PRINTER_TH = "ยังไม่ได้ตั้งค่าเครื่องพิมพ์"
        const val CONNECT_FAILED_TH = "เชื่อมต่อเครื่องพิมพ์ไม่ได้"
        const val RENDER_FAILED_TH = "วาดใบเสร็จเพื่อพิมพ์ไม่สำเร็จ"
        private const val RENDER_WAIT_S = 30L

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
