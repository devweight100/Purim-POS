package com.purim.pos.print

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class RasterTest {
    private val black = 0xff000000.toInt()
    private val white = 0xffffffff.toInt()

    @Test
    fun toMono_halfBlackHalfWhite16x2() {
        // 16x2: left 8 columns black, right 8 white
        val px = IntArray(32) { if (it % 16 < 8) black else white }
        val m = Raster.toMono(px, 16, 2)
        // last dark row is 1 -> min(2, 1+16) = 2 rows kept
        assertEquals(2, m.height)
        assertArrayEquals(byteArrayOf(0xff.toByte(), 0x00, 0xff.toByte(), 0x00), m.rows)
    }

    @Test
    fun toMono_paddsWidthAndKeepsMsbFirst() {
        // width 10 -> 2 bytes per row; only x=0 and x=9 black
        val px = IntArray(10) { if (it == 0 || it == 9) black else white }
        val m = Raster.toMono(px, 10, 1)
        assertEquals(2, m.bytesPerRow)
        assertArrayEquals(byteArrayOf(0x80.toByte(), 0x40), m.rows)
    }

    @Test
    fun toMono_thresholdAndAlpha() {
        // luminance 159 is black, 160 is white; a fully transparent black pixel is white
        val gray159 = 0xff000000.toInt() or (159 shl 16) or (159 shl 8) or 159
        val gray160 = 0xff000000.toInt() or (160 shl 16) or (160 shl 8) or 160
        val transparentBlack = 0x00000000
        val m = Raster.toMono(intArrayOf(gray159, gray160, transparentBlack), 3, 1)
        assertArrayEquals(byteArrayOf(0x80.toByte()), m.rows)
    }

    @Test
    fun toMono_trimsBlankTailKeeping16Rows() {
        val px = IntArray(8 * 100) { white }
        px[8 * 10] = black // dark pixel on row 10
        assertEquals(26, Raster.toMono(px, 8, 100).height)
        assertEquals(100, Raster.contentHeight(IntArray(8 * 100) { white }, 8, 100)) // nothing dark: whole image
    }

    @Test
    fun gsV0_headerAndBands() {
        val m = Bitmap1Bit(16, 130, ByteArray(2 * 130) { 1 })
        val out = Raster.gsV0(m)
        assertArrayEquals(byteArrayOf(0x1d, 0x76, 0x30, 0x00, 2, 0, (128).toByte(), 0), out.copyOfRange(0, 8))
        val second = 8 + 2 * 128
        assertArrayEquals(byteArrayOf(0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0), out.copyOfRange(second, second + 8))
        assertEquals(second + 8 + 4, out.size)
    }

    /** Same synthetic bitmap as resources/golden/make-raster-golden.js (70x300, rows 200+ transparent). */
    private fun pattern(): IntArray {
        val w = 70
        val h = 300
        val px = IntArray(w * h)
        for (y in 0 until 200) for (x in 0 until w) {
            val b = (x * 13 + y * 2) and 255
            val g = (x * 5 + y * 11) and 255
            val r = (x * 7 + y * 3) and 255
            val a = if ((x + y) % 5 == 0) 128 else 255
            px[y * w + x] = (a shl 24) or (r shl 16) or (g shl 8) or b
        }
        return px
    }

    @Test
    fun golden_matchesDesktopBitmapToEscPos() {
        val golden = javaClass.getResourceAsStream("/golden/raster-golden.bin")!!.use { it.readBytes() }
        val mono = Raster.toMono(pattern(), 70, 300)
        val job = Raster.INIT + Raster.gsV0(mono) + Raster.feed() + Raster.CUT
        assertArrayEquals(golden, job)
    }
}
