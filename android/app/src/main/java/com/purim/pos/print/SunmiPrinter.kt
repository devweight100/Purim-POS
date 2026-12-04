package com.purim.pos.print

import android.content.Context
import com.sunmi.peripheral.printer.InnerPrinterCallback
import com.sunmi.peripheral.printer.InnerPrinterManager
import com.sunmi.peripheral.printer.InnerResultCallback
import com.sunmi.peripheral.printer.SunmiPrinterService
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Sunmi built-in printer through Sunmi's `com.sunmi:printerlibrary` (Apache-2.0, Maven Central): a thin AIDL wrapper
 * around the `woyou.aidlservice.jiuiv5` system service. The receipt goes out as one raw ESC/POS job
 * (`sendRAWData`: init + the same GS v 0 raster the LAN printer gets + feed + cut), so paper output matches LAN.
 * A missing service (not a Sunmi device) is [PrinterStatus.Error] / an [IOException], never a crash.
 * Blocking; called from the print worker thread only. Needs a Sunmi device to verify (no emulator in CI).
 */
class SunmiPrinter(context: Context, private val log: (String) -> Unit = {}) : PrinterAdapter {
    private val app = context.applicationContext
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()
    @Volatile private var service: SunmiPrinterService? = null
    private var binding = false

    private val callback = object : InnerPrinterCallback() {
        override fun onConnected(s: SunmiPrinterService) {
            lock.withLock { service = s; binding = false; changed.signalAll() }
        }

        override fun onDisconnected() {
            lock.withLock { service = null; binding = false; changed.signalAll() }
        }
    }

    override val name: String get() = "Sunmi"

    /** The bound service, binding first (waits up to [BIND_WAIT_MS]); null when this device has none. */
    private fun connect(): SunmiPrinterService? {
        service?.let { return it }
        return lock.withLock {
            if (!binding) {
                binding = try {
                    InnerPrinterManager.getInstance().bindService(app, callback)
                } catch (_: Exception) {
                    false // InnerPrinterException / SecurityException: no printer service here
                }
                if (!binding) return@withLock null
            }
            var left = TimeUnit.MILLISECONDS.toNanos(BIND_WAIT_MS)
            while (service == null && binding && left > 0) left = changed.awaitNanos(left)
            return@withLock service
        }
    }

    private fun require(): SunmiPrinterService = connect() ?: throw IOException(BuiltInPrinterText.NOT_FOUND)

    override fun printBitmap(bmp: Bitmap1Bit) = RawJobs.receipt(bmp, cut = false).forEach(::raw)

    /** One binder transaction per [RawJobs.MAX_ROWS] rows, so a long receipt stays under the binder size limit. */
    override fun printReceipt(bmp: Bitmap1Bit, cut: Boolean) = RawJobs.receipt(bmp, cut).forEach(::raw)

    /** `getPrinterPaper()`: 1 = 58 mm, 2 = 80 mm; anything else (or no service) = 80 mm. */
    override fun paperDots(): Int = try {
        if (connect()?.getPrinterPaper() == 1) DOTS_58MM else DEFAULT_DOTS
    } catch (_: Exception) {
        DEFAULT_DOTS
    }

    /** Drops the service connection (app closing); the next job binds again. */
    fun close() {
        lock.withLock {
            service = null
            binding = false
            try { InnerPrinterManager.getInstance().unBindService(app, callback) } catch (_: Exception) { }
        }
    }

    override fun cut() = raw(Raster.CUT)

    override fun openDrawer() = raw(Raster.DRAWER)

    private fun raw(bytes: ByteArray) {
        val s = require()
        val done = CountDownLatch(1)
        var failure: String? = null
        try {
            s.sendRAWData(bytes, object : InnerResultCallback() {
                override fun onRunResult(isSuccess: Boolean) { if (!isSuccess) failure = BuiltInPrinterText.COMM_ERROR; done.countDown() }
                override fun onReturnString(result: String?) = Unit
                override fun onRaiseException(code: Int, msg: String?) { failure = msg ?: "code $code"; done.countDown() }
                override fun onPrintResult(code: Int, msg: String?) { if (code != 0) failure = msg ?: "code $code"; done.countDown() }
            })
        } catch (e: android.os.RemoteException) {
            service = null
            throw IOException(BuiltInPrinterText.NOT_FOUND, e)
        }
        // Some firmware never calls back for raw data: a silent timeout counts as printed (a retry would double-print).
        if (!done.await(RESULT_WAIT_MS, TimeUnit.MILLISECONDS)) log("sunmi: no callback within ${RESULT_WAIT_MS} ms, assuming printed")
        failure?.let { throw IOException(it) }
    }

    override fun status(): PrinterStatus {
        val s = connect() ?: return BuiltInPrinterText.notFound()
        return try {
            mapState(s.updatePrinterState())
        } catch (e: android.os.RemoteException) {
            service = null
            BuiltInPrinterText.notFound()
        }
    }

    companion object {
        private const val BIND_WAIT_MS = 3000L
        private const val RESULT_WAIT_MS = 15_000L

        /** `SunmiPrinterService.updatePrinterState()` -> status. 1 normal, 2 preparing, 8 cutter ok, 9 black mark not found, 3 comms, 4 paper out, 5 overheated, 6 cover open, 7 cutter, 505 none. */
        fun mapState(state: Int): PrinterStatus = when (state) {
            1, 2 -> PrinterStatus.Ok
            4 -> PrinterStatus.NoPaper
            6 -> PrinterStatus.CoverOpen
            8 -> PrinterStatus.Ok // cutter normal
            9 -> PrinterStatus.Error(BuiltInPrinterText.NO_BLACK_MARK)
            5 -> PrinterStatus.Error(BuiltInPrinterText.OVERHEAT)
            7 -> PrinterStatus.Error(BuiltInPrinterText.CUTTER_ERROR)
            3 -> PrinterStatus.Error(BuiltInPrinterText.COMM_ERROR)
            else -> BuiltInPrinterText.notFound() // 505 (no printer) and anything unknown
        }
    }
}
