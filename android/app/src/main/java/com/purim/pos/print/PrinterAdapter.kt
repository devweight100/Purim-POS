package com.purim.pos.print

sealed class PrinterStatus {
    object Ok : PrinterStatus()
    object NoPaper : PrinterStatus()
    object CoverOpen : PrinterStatus()
    data class Error(val msg: String) : PrinterStatus()
}

/**
 * One receipt printer. Methods block (network / service I/O) and throw [java.io.IOException] on failure; callers run
 * them off the UI thread. A receipt is `printBitmap` (init + image + feed) then optionally `cut`.
 */
interface PrinterAdapter {
    val name: String
    fun printBitmap(bmp: Bitmap1Bit)
    fun cut()
    fun openDrawer()
    fun status(): PrinterStatus
}
