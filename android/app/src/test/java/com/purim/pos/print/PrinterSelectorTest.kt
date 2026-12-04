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
