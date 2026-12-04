package com.purim.pos.print

import android.content.Context
import android.graphics.Bitmap
import java.io.IOException
import java.lang.reflect.InvocationTargetException

/**
 * iMin built-in printer through reflection on iMin's `com.imin.printer.PrinterHelper`, so the build has NO hard
 * dependency on the iMin SDK (it is not on Maven Central and its licence is not stated; see android/README.md).
 * When the class is not in the APK (the default) or the vendor service is absent, every call reports
 * "ไม่พบเครื่องพิมพ์ในตัว" and nothing crashes. To enable it on iMin hardware, the licensed SDK jar must be added to
 * the app; the reflective calls below follow the PrinterHelper API as documented by iMin and are UNVERIFIED on a device.
 */
class IMinPrinter(context: Context) : PrinterAdapter {
    private val app = context.applicationContext
    private var helper: Any? = null

    override val name: String get() = "iMin"

    private fun helper(): Any {
        helper?.let { return it }
        try {
            val cls = Class.forName(HELPER_CLASS)
            val h = cls.getMethod("getInstance").invoke(null) ?: throw IOException(BuiltInPrinterText.NOT_FOUND)
            cls.getMethod("initPrinterService", Context::class.java).invoke(h, app)
            helper = h
            return h
        } catch (e: ClassNotFoundException) {
            throw IOException(BuiltInPrinterText.NOT_FOUND, e)
        } catch (e: ReflectiveOperationException) {
            throw IOException(BuiltInPrinterText.NOT_FOUND, e)
        } catch (e: LinkageError) {
            throw IOException(BuiltInPrinterText.NOT_FOUND, e)
        }
    }

    /** Calls `name(args…)` with the first overload that takes [args].size parameters; callbacks are passed as null. */
    private fun call(name: String, vararg args: Any?): Any? {
        val h = helper()
        val m = h.javaClass.methods.firstOrNull { it.name == name && it.parameterCount == args.size }
            ?: throw IOException(BuiltInPrinterText.NOT_FOUND)
        try {
            return m.invoke(h, *args)
        } catch (e: InvocationTargetException) {
            helper = null
            throw IOException(e.targetException?.message ?: BuiltInPrinterText.COMM_ERROR, e.targetException)
        } catch (e: ReflectiveOperationException) {
            throw IOException(BuiltInPrinterText.NOT_FOUND, e)
        }
    }

    override fun printBitmap(bmp: Bitmap1Bit) {
        val pixels = IntArray(bmp.width * bmp.height)
        for (y in 0 until bmp.height) for (x in 0 until bmp.width) {
            val black = bmp.rows[y * bmp.bytesPerRow + (x shr 3)].toInt() and (0x80 shr (x and 7)) != 0
            pixels[y * bmp.width + x] = if (black) BLACK else WHITE
        }
        val bitmap = Bitmap.createBitmap(pixels, bmp.width, bmp.height, Bitmap.Config.ARGB_8888)
        try {
            call("printBitmap", bitmap, null)
            call("printAndFeedPaper", FEED_DOTS)
        } finally {
            bitmap.recycle()
        }
    }

    override fun cut() { call("partialCutPaper", null) }

    override fun openDrawer() { call("opencashBox") }

    override fun status(): PrinterStatus = try {
        helper()
        PrinterStatus.Ok
    } catch (e: IOException) {
        BuiltInPrinterText.notFound()
    }

    private companion object {
        const val HELPER_CLASS = "com.imin.printer.PrinterHelper"
        const val FEED_DOTS = 80
        const val BLACK = 0xff000000.toInt()
        const val WHITE = 0xffffffff.toInt()
    }
}
