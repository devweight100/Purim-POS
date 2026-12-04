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
        override fun render(html: String, callback: (RenderedSlip?, String?) -> Unit) {
            renders++
            callback(RenderedSlip(IntArray(16 * 4) { 0xff000000.toInt() }, 16, 4), null)
        }
    }
    private var a4Html: String? = null
    private val a4 = object : A4Printer {
        override fun print(html: String, callback: (String?) -> Unit) { a4Html = html; callback(null) }
    }

    private fun run(printer: FakePrinter?, opts: String): JSONObject {
        val svc = PrintService({ printer }, slips, a4, {}, Executors.newSingleThreadExecutor())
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
