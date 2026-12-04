package com.purim.pos.print

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PrintServiceTest {
    private class FakePrinter(var st: PrinterStatus = PrinterStatus.Ok) : PrinterAdapter {
        override val name = "fake"
        val calls = mutableListOf<String>()
        override fun printBitmap(bmp: Bitmap1Bit) { calls += "bitmap ${bmp.width}x${bmp.height}" }
        override fun cut() { calls += "cut" }
        override fun openDrawer() { calls += "drawer" }
        override fun status() = st
    }

    private val slips = object : SlipSource {
        var renders = 0
        var lastDots = 0
        override fun render(html: String, dots: Int, callback: (RenderedSlip?, String?) -> Unit) {
            renders++
            lastDots = dots
            callback(RenderedSlip(IntArray(16 * 4) { 0xff000000.toInt() }, 16, 4), null)
        }
    }
    private var a4Html: String? = null
    private val a4 = object : A4Printer {
        override fun print(html: String, callback: (String?) -> Unit) { a4Html = html; callback(null) }
    }

    private fun run(printer: FakePrinter?, opts: String, timeoutMs: Long = 5000, provider: (() -> PrinterAdapter?)? = null): JSONObject {
        val svc = PrintService(provider ?: { printer }, slips, a4, {}, Executors.newSingleThreadExecutor(), timeoutMs)
        val latch = CountDownLatch(1)
        var out: JSONObject? = null
        svc.printSilent(JSONObject(opts)) { out = it; latch.countDown() }
        assertTrue(latch.await(5, TimeUnit.SECONDS))
        return out!!
    }

    @Test
    fun receipt_printsRasterThenCuts() {
        val p = FakePrinter()
        val r = run(p, """{"html":"<p>x</p><script>alert(1)</script>","format":"80mm"}""")
        assertTrue(r.getBoolean("success"))
        assertEquals("raster", r.getString("mode"))
        assertEquals(listOf("bitmap 16x4", "cut"), p.calls)
    }

    @Test
    fun receipt_cutFalseSkipsCut() {
        val p = FakePrinter()
        run(p, """{"html":"<p>x</p>","cut":false}""")
        assertEquals(listOf("bitmap 16x4"), p.calls)
    }

    @Test
    fun noPaperAndCoverOpen_thaiReasons() {
        val a = run(FakePrinter(PrinterStatus.NoPaper), """{"html":"x"}""")
        assertFalse(a.getBoolean("success"))
        assertEquals("กระดาษหมด", a.getString("failureReason"))
        val b = run(FakePrinter(PrinterStatus.CoverOpen), """{"html":"x"}""")
        assertEquals("ฝาเครื่องพิมพ์เปิดอยู่", b.getString("failureReason"))
    }

    @Test
    fun label_notSupported_a4_usesDialog() {
        val l = run(FakePrinter(), """{"html":"x","format":"label"}""")
        assertFalse(l.getBoolean("success"))
        assertEquals("ไม่รองรับบนเครื่อง Android", l.getString("failureReason"))
        val a = run(FakePrinter(), """{"html":"<meta name=\"purim-print-format\" content=\"a4\">"}""")
        assertTrue(a.getBoolean("success"))
        assertEquals("a4-dialog", a.getString("mode"))
        assertEquals(0, slips.renders)
    }

    @Test
    fun blankCapture_failsInsteadOfPrintingBlankPaper() {
        val white = object : SlipSource {
            override fun render(html: String, dots: Int, callback: (RenderedSlip?, String?) -> Unit) = callback(RenderedSlip(IntArray(64) { -1 }, 8, 8), null)
        }
        val p = FakePrinter()
        val svc = PrintService({ p }, white, a4, {}, Executors.newSingleThreadExecutor())
        val latch = CountDownLatch(1)
        var out: JSONObject? = null
        svc.printSilent(JSONObject("""{"html":"x"}""")) { out = it; latch.countDown() }
        assertTrue(latch.await(5, TimeUnit.SECONDS))
        assertEquals("วาดใบเสร็จเพื่อพิมพ์ไม่สำเร็จ", out!!.getString("failureReason"))
        assertTrue(p.calls.isEmpty())
    }

    @Test
    fun hungPrinter_repliesUnresponsiveAfterJobTimeout() {
        val release = CountDownLatch(1)
        val hung = object : PrinterAdapter {
            override val name = "hung"
            override fun printBitmap(bmp: Bitmap1Bit) { release.await() }
            override fun cut() {}
            override fun openDrawer() {}
            override fun status() = PrinterStatus.Ok
        }
        val r = run(null, """{"html":"x"}""", timeoutMs = 300) { hung }
        release.countDown()
        assertFalse(r.getBoolean("success"))
        assertEquals("เครื่องพิมพ์ไม่ตอบสนอง", r.getString("failureReason"))
    }

    @Test
    fun providerOrDrawerThrowing_stillReplies() {
        val r = run(null, """{"html":"x"}""") { throw IllegalStateException("boom") }
        assertFalse(r.getBoolean("success"))
        val svc = PrintService({ object : PrinterAdapter {
            override val name = "p"
            override fun printBitmap(bmp: Bitmap1Bit) {}
            override fun cut() {}
            override fun openDrawer() { throw IllegalStateException("drawer") }
            override fun status() = PrinterStatus.Ok
        } }, slips, a4, {}, Executors.newSingleThreadExecutor())
        val latch = CountDownLatch(1)
        var out: JSONObject? = null
        svc.kickDrawer { out = it; latch.countDown() }
        assertTrue(latch.await(5, TimeUnit.SECONDS))
        assertFalse(out!!.getBoolean("success"))
        assertEquals("พิมพ์ไม่สำเร็จ", out!!.getString("error")) // raw message is logged, not shown
    }

    @Test
    fun cutFailureAfterImage_isStillSuccess() {
        val p = object : PrinterAdapter {
            val calls = mutableListOf<String>()
            override val name = "p"
            override fun printBitmap(bmp: Bitmap1Bit) { calls += "bitmap" }
            override fun cut() { throw java.io.IOException("cut") }
            override fun openDrawer() {}
            override fun status() = PrinterStatus.Ok
        }
        val svc = PrintService({ p }, slips, a4, {}, Executors.newSingleThreadExecutor())
        val latch = CountDownLatch(1)
        var out: JSONObject? = null
        svc.printSilent(JSONObject("""{"html":"x"}""")) { out = it; latch.countDown() }
        assertTrue(latch.await(5, TimeUnit.SECONDS))
        assertTrue(out!!.getBoolean("success"))
        assertEquals(listOf("bitmap"), p.calls)
    }

    @Test
    fun throwable_repliesThaiAndLogsRawMessage() {
        val logs = mutableListOf<String>()
        val svc = PrintService({ throw IllegalStateException("English boom") }, slips, a4, { logs += it }, Executors.newSingleThreadExecutor())
        val latch = CountDownLatch(1)
        var out: JSONObject? = null
        svc.printSilent(JSONObject("""{"html":"x"}""")) { out = it; latch.countDown() }
        assertTrue(latch.await(5, TimeUnit.SECONDS))
        assertEquals("พิมพ์ไม่สำเร็จ", out!!.getString("failureReason"))
        assertTrue(logs.any { it.contains("English boom") })
    }

    private class SlowPrinter(private val statusDelayMs: Long) : PrinterAdapter {
        val printed = java.util.concurrent.atomic.AtomicInteger()
        override val name = "slow"
        override fun printBitmap(bmp: Bitmap1Bit) { printed.incrementAndGet() }
        override fun cut() {}
        override fun openDrawer() {}
        override fun status(): PrinterStatus { Thread.sleep(statusDelayMs); return PrinterStatus.Ok }
    }

    @Test
    fun jobDeadline_countsFromStart_notFromQueueing() {
        val p = SlowPrinter(600)
        val svc = PrintService({ p }, slips, a4, {}, Executors.newSingleThreadExecutor(), jobTimeoutMs = 1000, queueTimeoutMs = 10_000)
        val latch = CountDownLatch(2)
        val outs = java.util.concurrent.CopyOnWriteArrayList<JSONObject>()
        repeat(2) { svc.printSilent(JSONObject("""{"html":"x"}""")) { outs += it; latch.countDown() } }
        assertTrue(latch.await(5, TimeUnit.SECONDS))
        // the second job waited ~600 ms in the queue then ran ~600 ms: over 1000 ms since queueing, under it since start
        assertTrue(outs.all { it.getBoolean("success") })
        assertEquals(2, p.printed.get())
    }

    @Test
    fun jobTimedOutInQueue_isSkippedLater() {
        val release = CountDownLatch(1)
        val hung = object : PrinterAdapter {
            override val name = "hung"
            override fun printBitmap(bmp: Bitmap1Bit) { release.await() }
            override fun cut() {}
            override fun openDrawer() {}
            override fun status() = PrinterStatus.Ok
        }
        val second = SlowPrinter(0)
        var calls = 0
        val svc = PrintService({ if (calls++ == 0) hung else second }, slips, a4, {}, Executors.newSingleThreadExecutor(), jobTimeoutMs = 5000, queueTimeoutMs = 300)
        val first = CountDownLatch(1)
        val secondDone = CountDownLatch(1)
        var out2: JSONObject? = null
        svc.printSilent(JSONObject("""{"html":"x"}""")) { first.countDown() }
        svc.printSilent(JSONObject("""{"html":"x"}""")) { out2 = it; secondDone.countDown() }
        assertTrue(secondDone.await(3, TimeUnit.SECONDS))
        assertEquals("เครื่องพิมพ์ไม่ตอบสนอง", out2!!.getString("failureReason"))
        release.countDown() // the first job now finishes; the timed-out second one must not start
        assertTrue(first.await(3, TimeUnit.SECONDS))
        Thread.sleep(300)
        assertEquals(0, second.printed.get())
    }

    @Test
    fun slipHtml_stripsHandlersAfterSlashOrQuote() {
        assertEquals("<svg>", SlipHtml.clean("<svg/onload=alert(1)>"))
        assertEquals("""<a href="x">y</a>""", SlipHtml.clean("""<a href="x"onclick=z()>y</a>"""))
        assertEquals("<img src=a.png>", SlipHtml.clean("<img/src=a.png/onerror=q>").replace("<img/src", "<img src"))
    }

    @Test
    fun paperWidth_comesFromAdapter() {
        val narrow = object : PrinterAdapter {
            override val name = "n"
            override fun printBitmap(bmp: Bitmap1Bit) {}
            override fun cut() {}
            override fun openDrawer() {}
            override fun status() = PrinterStatus.Ok
            override fun paperDots() = DOTS_58MM
        }
        val r = run(null, """{"html":"x"}""") { narrow }
        assertTrue(r.getBoolean("success"))
        assertEquals(384, slips.lastDots)
    }

    @Test
    fun thaiAdapterMessages_surface_englishOnesDoNot() {
        fun failing(msg: String) = object : PrinterAdapter {
            override val name = "v"
            override fun printBitmap(bmp: Bitmap1Bit) { throw java.io.IOException(msg) }
            override fun cut() {}
            override fun openDrawer() {}
            override fun status() = PrinterStatus.Ok
        }
        assertEquals("ไม่พบเครื่องพิมพ์ในตัว", run(null, """{"html":"x"}""") { failing("ไม่พบเครื่องพิมพ์ในตัว") }.getString("failureReason"))
        assertEquals("เชื่อมต่อเครื่องพิมพ์ไม่ได้ (v)", run(null, """{"html":"x"}""") { failing("Binder died") }.getString("failureReason"))
        val st = object : PrinterAdapter {
            override val name = "v"
            override fun printBitmap(bmp: Bitmap1Bit) {}
            override fun cut() {}
            override fun openDrawer() {}
            override fun status() = PrinterStatus.Error("เครื่องพิมพ์ร้อนเกินไป")
        }
        assertEquals("เครื่องพิมพ์ร้อนเกินไป", run(null, """{"html":"x"}""") { st }.getString("failureReason"))
    }

    @Test
    fun slipHtml_onAttributeWordsInTextAreKept() {
        val c = SlipHtml.clean("""<p>total on sale onclick=5 and one=1</p><div class="a" onclick="x()">y</div>""")
        assertEquals("""<p>total on sale onclick=5 and one=1</p><div class="a">y</div>""", c)
    }

    @Test
    fun slipHtml_stripsScriptsAndInlineHandlers() {
        val c = SlipHtml.clean("""<p onclick="x()">a</p><img src=a.png onerror='y()'><script>z()</script><b ONLOAD=q>b</b>""")
        assertEquals("<p>a</p><img src=a.png><b>b</b>", c)
    }

    @Test
    fun noPrinterConfigured_fails() {
        assertFalse(run(null, """{"html":"x"}""").getBoolean("success"))
    }

    @Test
    fun resolveFormat_matchesDesktopRules() {
        assertEquals(PrintService.Format.A4, PrintService.resolveFormat("A4", ""))
        assertEquals(PrintService.Format.RECEIPT, PrintService.resolveFormat("58mm", ""))
        assertEquals(PrintService.Format.RECEIPT, PrintService.resolveFormat(null, "<style>.a4{width:210mm}</style>"))
        assertEquals(PrintService.Format.A4, PrintService.resolveFormat(null, "<style>@page { size: A4 }</style>"))
    }
}
