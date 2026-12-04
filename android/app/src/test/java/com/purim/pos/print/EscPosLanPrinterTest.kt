package com.purim.pos.print

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.ServerSocket
import java.util.concurrent.Callable
import java.util.concurrent.Executors

class EscPosLanPrinterTest {
    private val server = ServerSocket(0, 5, java.net.InetAddress.getByName("127.0.0.1"))
    private val pool = Executors.newCachedThreadPool()

    @After
    fun tearDown() {
        server.close()
        pool.shutdownNow()
    }

    private fun printer() = EscPosLanPrinter("127.0.0.1", server.localPort, timeoutMs = 2000)

    /** Accepts one connection and returns everything it sends until the client closes. */
    private fun receiveOne() = pool.submit(Callable { server.accept().use { it.getInputStream().readBytes() } })

    @Test
    fun printBitmap_sendsInitRasterFeed_thenCutIsSeparate() {
        val bmp = Bitmap1Bit(8, 2, byteArrayOf(0xf0.toByte(), 0x0f))
        val first = receiveOne()
        printer().printBitmap(bmp)
        val expected = byteArrayOf(0x1b, 0x40) + byteArrayOf(0x1d, 0x76, 0x30, 0, 1, 0, 2, 0, 0xf0.toByte(), 0x0f) + byteArrayOf(0x1b, 0x64, 4)
        assertArrayEquals(expected, first.get())

        val second = receiveOne()
        printer().cut()
        assertArrayEquals(byteArrayOf(0x1d, 0x56, 0x42, 0x00), second.get())
    }

    @Test
    fun openDrawer_sendsEscP() {
        val got = receiveOne()
        printer().openDrawer()
        assertArrayEquals(byteArrayOf(0x1b, 0x70, 0x00, 25, 0xfa.toByte()), got.get())
    }

    @Test
    fun status_decodesPaperEndAndCover() {
        fun statusWith(paper: Int, offline: Int): PrinterStatus {
            val srv = pool.submit {
                server.accept().use { s ->
                    val i = s.getInputStream()
                    i.readNBytes(3)
                    s.getOutputStream().write(paper)
                    i.readNBytes(3)
                    s.getOutputStream().write(offline)
                    s.getOutputStream().flush()
                    i.read()
                }
            }
            val st = printer().status()
            srv.cancel(true)
            return st
        }
        assertEquals(PrinterStatus.Ok, statusWith(0x12, 0x12))
        assertEquals(PrinterStatus.NoPaper, statusWith(0x72, 0x12))
        assertEquals(PrinterStatus.CoverOpen, statusWith(0x12, 0x16))
    }

    @Test
    fun printReceipt_sendsImageAndCutOnOneConnection() {
        val got = receiveOne()
        printer().printReceipt(Bitmap1Bit(8, 1, byteArrayOf(0x81.toByte())), true)
        val expected = byteArrayOf(0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 1, 0, 1, 0, 0x81.toByte(), 0x1b, 0x64, 4, 0x1d, 0x56, 0x42, 0)
        assertArrayEquals(expected, got.get())
    }

    @Test
    fun stuckPrinter_isCutOffByWatchdog() {
        // accepts but never reads: the socket buffers fill up and write() blocks until the watchdog closes it
        val held = pool.submit(Callable { server.accept().also { Thread.sleep(8000) } })
        val big = Bitmap1Bit(8000, 20000, ByteArray(1000 * 20000))
        val p = EscPosLanPrinter("127.0.0.1", server.localPort, timeoutMs = 2000, printDeadlineMs = 500)
        val t0 = System.currentTimeMillis()
        try {
            p.printBitmap(big)
            org.junit.Assert.fail("expected IOException")
        } catch (e: java.io.IOException) {
            assertTrue(System.currentTimeMillis() - t0 < 5000)
        }
        held.cancel(true)
    }

    @Test
    fun status_connectionRefusedIsError() {
        val port = server.localPort
        server.close()
        assertTrue(EscPosLanPrinter("127.0.0.1", port, timeoutMs = 500).status() is PrinterStatus.Error)
    }

    @Test
    fun parse_addresses() {
        assertEquals("192.168.1.50:9100", EscPosLanPrinter.parse("192.168.1.50")!!.name)
        assertEquals("192.168.1.50:9101", EscPosLanPrinter.parse(" 192.168.1.50:9101 ")!!.name)
        assertNull(EscPosLanPrinter.parse(""))
        assertNull(EscPosLanPrinter.parse("1.2.3.4:abc"))
        assertNull(EscPosLanPrinter.parse("1.2.3.4:70000"))
        assertNull(EscPosLanPrinter.parse("http://1.2.3.4"))
        assertEquals("10.0.0.2:9100", EscPosLanPrinter.fromConfig("""{"printerLanAddress":"10.0.0.2"}""")!!.name)
        assertNull(EscPosLanPrinter.fromConfig("{}"))
        assertNull(EscPosLanPrinter.fromConfig(null))
    }
}
