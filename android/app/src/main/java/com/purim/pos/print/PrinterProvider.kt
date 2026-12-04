package com.purim.pos.print

import android.content.Context
import android.os.Build
import android.util.Log
import com.purim.pos.AppStore

/**
 * Resolves the printer for every job from the native settings ([AppStore.printerKind] / [AppStore.printerLan]) and
 * `Build.MANUFACTURER`, so a change in the settings screen applies to the next print without a restart. One instance
 * per process ([get]): the vendor adapters keep a single service connection shared by the cashier screen and the
 * settings screen. A LAN printer is cheap and rebuilt per call.
 */
class PrinterProvider private constructor(context: Context, private val store: AppStore) {
    private val app = context.applicationContext
    private var sunmi: SunmiPrinter? = null
    private var imin: IMinPrinter? = null

    init {
        store.migrateLegacyPrinter()
    }

    fun kind(): PrinterKind =
        PrinterSelector.choose(Build.MANUFACTURER, store.printerKind, store.printerLan, IMinPrinter.isAvailable())

    @Synchronized
    fun current(): PrinterAdapter? = when (kind()) {
        PrinterKind.SUNMI -> sunmi ?: SunmiPrinter(app) { Log.i(TAG, it) }.also { sunmi = it }
        PrinterKind.IMIN -> imin ?: IMinPrinter(app) { Log.i(TAG, it) }.also { imin = it }
        PrinterKind.LAN -> EscPosLanPrinter.parse(store.printerLan)
        PrinterKind.NONE -> null
    }

    /** Unbinds the vendor services; call when the cashier screen is really finishing. A later job binds again. */
    @Synchronized
    fun release() {
        sunmi?.close()
        imin?.close()
        sunmi = null
        imin = null
    }

    companion object {
        private const val TAG = "PurimPOS"
        @Volatile private var instance: PrinterProvider? = null

        fun get(context: Context): PrinterProvider = instance ?: synchronized(this) {
            instance ?: PrinterProvider(context, AppStore(context)).also { instance = it }
        }
    }
}
