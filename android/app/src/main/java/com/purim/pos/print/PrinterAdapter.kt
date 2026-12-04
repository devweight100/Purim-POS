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

    /**
     * A whole receipt: image (+ feed), then the cut. A failing cut after the image went out is swallowed: the receipt
     * is on paper and a retry by the cashier would print it twice. Adapters that can send both in one go override this.
     */
    fun printReceipt(bmp: Bitmap1Bit, cut: Boolean) {
        printBitmap(bmp)
        if (cut) try { cut() } catch (_: java.io.IOException) { }
    }
    fun cut()
    fun openDrawer()
    fun status(): PrinterStatus
}
