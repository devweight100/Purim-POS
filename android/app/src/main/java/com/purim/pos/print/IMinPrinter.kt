package com.purim.pos.print

import android.content.Context
import java.io.IOException
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import java.lang.reflect.Proxy
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * iMin built-in printer through reflection on iMin's `com.imin.printer.PrinterHelper` (SDK 2.0), so the build has NO
 * hard dependency on the iMin SDK (it is not on Maven Central and its licence is not stated; see android/README.md).
 * When the class is not in the APK (the default) or the vendor service is absent, every call reports
 * "ไม่พบเครื่องพิมพ์ในตัว" and nothing crashes; [isAvailable] tells the selector / settings screen.
 *
 * The receipt is the same raw ESC/POS job as the Sunmi adapter (`sendRAWData(byte[], callback)`). Method names follow
 * iMin's PrinterDemo: `getInstance`, `initPrinterService(Context[, InitPrinterCallback])` (binds asynchronously),
 * `deInitPrinterService`, `sendRAWData`, `partialCut`, `openDrawer`, `getPrinterStatus(): int`,
 * `getPrinterPaperType(): int`. UNVERIFIED on a device (no SDK / hardware in CI). Overloads are picked by exact
 * parameter types, never by count.
 */
class IMinPrinter(context: Context, private val log: (String) -> Unit = {}) : PrinterAdapter {
    private val app = context.applicationContext
    private var helper: Any? = null

    override val name: String get() = "iMin"

    @Synchronized
    private fun helper(): Any {
        helper?.let { return it }
        try {
            val cls = Class.forName(HELPER_CLASS)
            val h = cls.getMethod("getInstance").invoke(null) ?: throw IOException(BuiltInPrinterText.NOT_FOUND)
            bind(cls, h)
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

    /** Binds the vendor service: the callback overload when it has one (wait for onConnected), else a short wait. */
    private fun bind(cls: Class<*>, h: Any) {
        val withCallback = cls.methods.firstOrNull {
            it.name == "initPrinterService" && it.parameterTypes.size == 2 &&
                it.parameterTypes[0] == Context::class.java && it.parameterTypes[1].isInterface
        }
        if (withCallback != null) {
            val connected = CountDownLatch(1)
            val cb = Proxy.newProxyInstance(cls.classLoader, arrayOf(withCallback.parameterTypes[1])) { _, m, _ ->
                if (m.name == "onConnected") connected.countDown()
                null
            }
            withCallback.invoke(h, app, cb)
            if (!connected.await(BIND_WAIT_MS, TimeUnit.MILLISECONDS)) log("imin: service did not connect in ${BIND_WAIT_MS} ms")
        } else {
            cls.getMethod("initPrinterService", Context::class.java).invoke(h, app)
            Thread.sleep(LEGACY_BIND_WAIT_MS) // no callback to wait for
        }
    }

    /** First public method [name] whose parameter types are exactly [types]. */
    private fun find(h: Any, name: String, vararg types: Class<*>): Method =
        h.javaClass.methods.firstOrNull { it.name == name && it.parameterTypes.contentEquals(arrayOf(*types)) }
            ?: throw IOException(BuiltInPrinterText.NOT_FOUND)

    private fun invoke(name: String, vararg types: Class<*>, args: Array<Any?> = emptyArray()): Any? {
        val h = helper()
        try {
            return find(h, name, *types).invoke(h, *args)
        } catch (e: InvocationTargetException) {
            synchronized(this) { helper = null }
            throw IOException(BuiltInPrinterText.COMM_ERROR, e.targetException)
        } catch (e: ReflectiveOperationException) {
            throw IOException(BuiltInPrinterText.NOT_FOUND, e)
        }
    }

    /** `sendRAWData(byte[], INeoPrinterCallback)`: the callback type is whatever the SDK declares; null is passed. */
    private fun raw(bytes: ByteArray) {
        val h = helper()
        val m = h.javaClass.methods.firstOrNull {
            it.name == "sendRAWData" && it.parameterTypes.size == 2 && it.parameterTypes[0] == ByteArray::class.java
        } ?: throw IOException(BuiltInPrinterText.NOT_FOUND)
        try {
            m.invoke(h, bytes, null)
        } catch (e: InvocationTargetException) {
            synchronized(this) { helper = null }
            throw IOException(BuiltInPrinterText.COMM_ERROR, e.targetException)
        } catch (e: ReflectiveOperationException) {
            throw IOException(BuiltInPrinterText.NOT_FOUND, e)
        }
    }

    override fun printBitmap(bmp: Bitmap1Bit) = RawJobs.receipt(bmp, cut = false).forEach(::raw)

    override fun printReceipt(bmp: Bitmap1Bit, cut: Boolean) = RawJobs.receipt(bmp, cut).forEach(::raw)

    override fun cut() { invoke("partialCut") }

    override fun openDrawer() { invoke("openDrawer") }

    /** `getPrinterPaperType()` reports millimetres: 58 = 58 mm (iMin PrinterDemo `PRINTER_TYPE_58 = 58`); anything else = 80 mm. */
    override fun paperDots(): Int = try {
        if ((invoke("getPrinterPaperType") as? Int) == PAPER_58MM) DOTS_58MM else DEFAULT_DOTS
    } catch (_: IOException) {
        DEFAULT_DOTS
    }

    override fun status(): PrinterStatus = try {
        mapState((invoke("getPrinterStatus") as? Int) ?: -1)
    } catch (e: IOException) {
        if (e.message == BuiltInPrinterText.NOT_FOUND) BuiltInPrinterText.notFound() else PrinterStatus.Error(e.message ?: BuiltInPrinterText.COMM_ERROR)
    }

    /** Unbinds the vendor service (app closing). */
    @Synchronized
    fun close() {
        val h = helper ?: return
        helper = null
        try { h.javaClass.methods.firstOrNull { it.name == "deInitPrinterService" }?.let { if (it.parameterCount == 1) it.invoke(h, app) else it.invoke(h) } } catch (_: Exception) { }
    }

    companion object {
        private const val HELPER_CLASS = "com.imin.printer.PrinterHelper"
        private const val BIND_WAIT_MS = 3000L
        private const val LEGACY_BIND_WAIT_MS = 1000L
        private const val PAPER_58MM = 58

        /** True when the iMin SDK class is part of the APK (it is not bundled by default). */
        fun isAvailable(): Boolean = try {
            Class.forName(HELPER_CLASS)
            true
        } catch (_: Throwable) {
            false
        }

        /** `getPrinterStatus()`: 0 ok, 3 cover open, 4 low power, 5 overheated, 6 cutter error, 7 paper out. */
        fun mapState(state: Int): PrinterStatus = when (state) {
            0 -> PrinterStatus.Ok
            3 -> PrinterStatus.CoverOpen
            7 -> PrinterStatus.NoPaper
            4 -> PrinterStatus.Error(BuiltInPrinterText.LOW_POWER)
            5 -> PrinterStatus.Error(BuiltInPrinterText.OVERHEAT)
            6 -> PrinterStatus.Error(BuiltInPrinterText.CUTTER_ERROR)
            else -> PrinterStatus.Error(BuiltInPrinterText.COMM_ERROR)
        }
    }
}
