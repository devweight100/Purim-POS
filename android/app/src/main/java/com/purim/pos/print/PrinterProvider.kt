package com.purim.pos.print

import android.content.Context
import android.os.Build
import com.purim.pos.AppStore

/**
 * Resolves the printer for every job from the native settings ([AppStore.printerKind] / [AppStore.printerLan]) and
 * `Build.MANUFACTURER`, so a change in the settings screen applies to the next print without a restart. The vendor
 * adapters keep their service connection between jobs; a LAN printer is cheap and rebuilt per call.
 */
class PrinterProvider(context: Context, private val store: AppStore, private val manufacturer: () -> String = { Build.MANUFACTURER }) {
    private val app = context.applicationContext
    private var sunmi: SunmiPrinter? = null
    private var imin: IMinPrinter? = null

    fun kind(): PrinterKind = PrinterSelector.choose(manufacturer(), store.printerKind, store.printerLan)

    @Synchronized
    fun current(): PrinterAdapter? = when (kind()) {
        PrinterKind.SUNMI -> sunmi ?: SunmiPrinter(app).also { sunmi = it }
        PrinterKind.IMIN -> imin ?: IMinPrinter(app).also { imin = it }
        PrinterKind.LAN -> EscPosLanPrinter.parse(store.printerLan)
        PrinterKind.NONE -> null
    }
}
