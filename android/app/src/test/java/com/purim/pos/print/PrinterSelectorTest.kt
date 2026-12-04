package com.purim.pos.print

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PrinterSelectorTest {
    @Test
    fun auto_followsManufacturer() {
        assertEquals(PrinterKind.SUNMI, PrinterSelector.choose("SUNMI", null, null))
        assertEquals(PrinterKind.IMIN, PrinterSelector.choose("iMin", null, null))
        assertEquals(PrinterKind.IMIN, PrinterSelector.choose(" IMIN ", "auto", null))
        assertEquals(PrinterKind.LAN, PrinterSelector.choose("Samsung", null, "10.0.0.5:9100"))
        assertEquals(PrinterKind.NONE, PrinterSelector.choose("Samsung", null, null))
        assertEquals(PrinterKind.NONE, PrinterSelector.choose("Samsung", "auto", "  "))
    }

    @Test
    fun override_wins() {
        assertEquals(PrinterKind.LAN, PrinterSelector.choose("SUNMI", "lan", "192.168.1.9:9100"))
        assertEquals(PrinterKind.SUNMI, PrinterSelector.choose("Samsung", "sunmi", null))
        assertEquals(PrinterKind.IMIN, PrinterSelector.choose("SUNMI", "IMIN", "10.0.0.5"))
    }

    @Test
    fun lanOverrideWithoutAddress_isNone() {
        assertEquals(PrinterKind.NONE, PrinterSelector.choose("SUNMI", "lan", null))
    }

    @Test
    fun unknownOverride_behavesLikeAuto() {
        assertEquals(PrinterKind.SUNMI, PrinterSelector.choose("Sunmi", "garbage", null))
    }

    @Test
    fun auto_iminWithoutSdk_fallsBackToLan() {
        assertEquals(PrinterKind.LAN, PrinterSelector.choose("iMin", null, "10.0.0.5:9100", iminAvailable = false))
        assertEquals(PrinterKind.IMIN, PrinterSelector.choose("iMin", null, null, iminAvailable = false))
        assertEquals(PrinterKind.IMIN, PrinterSelector.choose("iMin", null, "10.0.0.5:9100", iminAvailable = true))
        assertEquals(PrinterKind.IMIN, PrinterSelector.choose("Samsung", "imin", "10.0.0.5:9100", iminAvailable = false)) // explicit choice kept
    }

    @Test
    fun lanAddress_loopbackRejected_linkLocalAccepted() {
        assertNull(PrinterSelector.normalizeLan("localhost:9100"))
        assertNull(PrinterSelector.normalizeLan("127.0.0.1"))
        assertEquals("169.254.10.2:9100", PrinterSelector.normalizeLan("169.254.10.2"))
    }

    @Test
    fun legacyWebConfig_lanAddressMigrates() {
        assertEquals("192.168.1.50:9100", PrinterSelector.lanFromWebConfig("""{"printerLanAddress":"192.168.1.50"}"""))
        assertNull(PrinterSelector.lanFromWebConfig("""{"printerLanAddress":"8.8.8.8"}"""))
        assertNull(PrinterSelector.lanFromWebConfig("{}"))
        assertNull(PrinterSelector.lanFromWebConfig(null))
        assertNull(PrinterSelector.lanFromWebConfig("not json"))
    }

    @Test
    fun iminStatus_mapsToThai() {
        assertEquals(PrinterStatus.Ok, IMinPrinter.mapState(0))
        assertEquals(PrinterStatus.CoverOpen, IMinPrinter.mapState(3))
        assertEquals(PrinterStatus.NoPaper, IMinPrinter.mapState(7))
        assertEquals(PrinterStatus.Error("เครื่องพิมพ์ร้อนเกินไป"), IMinPrinter.mapState(5))
        assertEquals(PrinterStatus.Error("ตัวตัดกระดาษขัดข้อง"), IMinPrinter.mapState(6))
        assertEquals(PrinterStatus.Error("แบตเตอรี่เครื่องพิมพ์ต่ำ"), IMinPrinter.mapState(4))
    }

    @Test
    fun sunmiStates_cutterOkAndBlackMark() {
        assertEquals(PrinterStatus.Ok, SunmiPrinter.mapState(8))
        assertEquals(PrinterStatus.Error("ไม่พบเครื่องหมายบนกระดาษ"), SunmiPrinter.mapState(9))
    }

    @Test
    fun rawJobs_chunkedAndFramed() {
        val bpr = 2
        val b = Bitmap1Bit(16, 2500, ByteArray(bpr * 2500) { 1 })
        val jobs = RawJobs.receipt(b, cut = true, maxRows = 1000)
        assertEquals(3, jobs.size)
        assertEquals(listOf<Byte>(0x1b, 0x40), jobs[0].take(2))
        assertEquals(Raster.CUT.toList(), jobs.last().takeLast(Raster.CUT.size))
        assertEquals(listOf(1000, 1000, 500), RawJobs.slices(b, 1000).map { it.height })
        assertEquals(Raster.INIT.toList() + Raster.gsV0(b).toList() + Raster.feed().toList(), RawJobs.receipt(b, cut = false, maxRows = 5000).single().toList())
    }

    @Test
    fun lanAddress_validation() {
        assertEquals("10.0.0.5:9100", PrinterSelector.normalizeLan("10.0.0.5"))
        assertEquals("192.168.1.20:9101", PrinterSelector.normalizeLan(" 192.168.1.20:9101 "))
        assertEquals("printer-pc:9100", PrinterSelector.normalizeLan("printer-pc"))
        assertNull(PrinterSelector.normalizeLan(""))
        assertNull(PrinterSelector.normalizeLan("8.8.8.8:9100")) // not a private LAN address
        assertNull(PrinterSelector.normalizeLan("10.0.0.5:0"))
        assertNull(PrinterSelector.normalizeLan("10.0.0.5:99999"))
        assertNull(PrinterSelector.normalizeLan("10.0.0.5:abc"))
        assertNull(PrinterSelector.normalizeLan("http://10.0.0.5:9100"))
        assertNull(PrinterSelector.normalizeLan("10.0.0.5/x"))
    }

    @Test
    fun sunmiStatus_mapsToThai() {
        assertEquals(PrinterStatus.Ok, SunmiPrinter.mapState(1))
        assertEquals(PrinterStatus.Ok, SunmiPrinter.mapState(2))
        assertEquals(PrinterStatus.NoPaper, SunmiPrinter.mapState(4))
        assertEquals(PrinterStatus.CoverOpen, SunmiPrinter.mapState(6))
        assertEquals(PrinterStatus.Error("ไม่พบเครื่องพิมพ์ในตัว"), SunmiPrinter.mapState(505))
        assertEquals(PrinterStatus.Error("เครื่องพิมพ์ร้อนเกินไป"), SunmiPrinter.mapState(5))
    }
}
