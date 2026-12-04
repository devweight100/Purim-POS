package com.purim.pos.print

/** 1 bit per pixel image, MSB first, each row padded to a whole byte ([bytesPerRow] bytes). Set bit = black dot. */
class Bitmap1Bit(val width: Int, val height: Int, val rows: ByteArray) {
    val bytesPerRow: Int get() = (width + 7) / 8

    init {
        require(rows.size == bytesPerRow * height) { "rows must hold ${bytesPerRow * height} bytes" }
    }

    /** True when at least one dot is black (a capture without any is a failed render, not an empty receipt). */
    fun hasInk(): Boolean = rows.any { it.toInt() != 0 }
}

/**
 * Port of `desktop/escpos-raster.js`, so Android receipts print exactly like the Windows client.
 * The desktop bitmap is BGRA bytes; here pixels are Android ARGB ints (`Bitmap.getPixels`, not premultiplied), so
 * B = bits 0..7, G = 8..15, R = 16..23, A = 24..31 map onto the same formula.
 */
object Raster {
    /** Default threshold, `bitmapToEscPos` option default (desktop/escpos-raster.js line 161). */
    const val DEFAULT_THRESHOLD = 160

    /** Rows per GS v 0 command (`const BAND = 128`, desktop/escpos-raster.js line ~166). */
    const val BAND = 128

    /** Blank-row margin kept below the last dark row (`y + 16`, desktop/escpos-raster.js line ~153). */
    const val BOTTOM_MARGIN = 16

    /** Feed lines after the image (`feedLines = 4`, desktop/escpos-raster.js line 161). */
    const val FEED_LINES = 4

    /** ESC @ initialise (desktop/escpos-raster.js line ~164). */
    val INIT = byteArrayOf(0x1b, 0x40)

    /** ESC d n feed n lines. */
    fun feed(lines: Int = FEED_LINES) = byteArrayOf(0x1b, 0x64, lines.toByte())

    /** GS V 66 0: feed to cutter + partial cut (desktop/escpos-raster.js line ~187). */
    val CUT = byteArrayOf(0x1d, 0x56, 0x42, 0x00)

    /** ESC p 0 25 250: drawer kick pulse on pin 2. */
    val DRAWER = byteArrayOf(0x1b, 0x70, 0x00, 25, 0xfa.toByte())

    /** Luminance of one pixel over a white background, as in desktop/escpos-raster.js lines ~151 and ~178. */
    private fun luminance(p: Int): Double {
        val a = (p ushr 24) / 255.0
        val r = (p shr 16) and 0xff
        val g = (p shr 8) and 0xff
        val b = p and 0xff
        return (0.114 * b + 0.587 * g + 0.299 * r) * a + 255 * (1 - a)
    }

    /**
     * Rows to print: everything up to 16 rows below the last row that has a dark pixel; the whole image when
     * nothing is dark (`contentHeight`, desktop/escpos-raster.js line 147).
     */
    fun contentHeight(argb: IntArray, width: Int, height: Int, threshold: Int = DEFAULT_THRESHOLD): Int {
        for (y in height - 1 downTo 0) {
            for (x in 0 until width) {
                if (luminance(argb[y * width + x]) < threshold) return minOf(height, y + BOTTOM_MARGIN)
            }
        }
        return height
    }

    /** Thresholds [argb] (row-major, [width] x [height]) to 1 bit and trims the blank tail (`contentHeight`). */
    fun toMono(argb: IntArray, width: Int, height: Int, threshold: Int = DEFAULT_THRESHOLD): Bitmap1Bit {
        require(width > 0 && height >= 0 && argb.size >= width * height) { "bitmap size mismatch" }
        val used = contentHeight(argb, width, height, threshold)
        val bytesPerRow = (width + 7) / 8
        val rows = ByteArray(bytesPerRow * used)
        for (y in 0 until used) {
            for (x in 0 until width) {
                if (luminance(argb[y * width + x]) < threshold) {
                    val i = y * bytesPerRow + (x shr 3)
                    rows[i] = (rows[i].toInt() or (0x80 shr (x and 7))).toByte()
                }
            }
        }
        return Bitmap1Bit(width, used, rows)
    }

    /** GS v 0 raster commands in bands of [BAND] rows (`bitmapToEscPos`, desktop/escpos-raster.js lines ~166-183). */
    fun gsV0(b: Bitmap1Bit): ByteArray {
        val bpr = b.bytesPerRow
        val out = java.io.ByteArrayOutputStream()
        var y0 = 0
        while (y0 < b.height) {
            val rows = minOf(BAND, b.height - y0)
            out.write(
                byteArrayOf(
                    0x1d, 0x76, 0x30, 0x00,
                    (bpr and 0xff).toByte(), ((bpr shr 8) and 0xff).toByte(),
                    (rows and 0xff).toByte(), ((rows shr 8) and 0xff).toByte(),
                ),
            )
            out.write(b.rows, y0 * bpr, rows * bpr)
            y0 += BAND
        }
        return out.toByteArray()
    }
}

/** Splits a receipt into raw ESC/POS byte jobs for vendor services that take one binder transaction per call. */
object RawJobs {
    const val MAX_ROWS = 1000

    /** Row-wise slices of [b], each at most [maxRows] rows (a blank bitmap gives no slice). */
    fun slices(b: Bitmap1Bit, maxRows: Int = MAX_ROWS): List<Bitmap1Bit> {
        require(maxRows > 0)
        val out = mutableListOf<Bitmap1Bit>()
        var y = 0
        while (y < b.height) {
            val n = minOf(maxRows, b.height - y)
            out += Bitmap1Bit(b.width, n, b.rows.copyOfRange(y * b.bytesPerRow, (y + n) * b.bytesPerRow))
            y += n
        }
        return out
    }

    /** init + raster slices + feed (+ cut): the first job starts with INIT, the last one ends with the feed / cut. */
    fun receipt(b: Bitmap1Bit, cut: Boolean, maxRows: Int = MAX_ROWS): List<ByteArray> {
        val parts = slices(b, maxRows).map { Raster.gsV0(it) }.toMutableList()
        if (parts.isEmpty()) parts += ByteArray(0)
        parts[0] = Raster.INIT + parts[0]
        parts[parts.lastIndex] = parts.last() + Raster.feed() + if (cut) Raster.CUT else ByteArray(0)
        return parts
    }
}
