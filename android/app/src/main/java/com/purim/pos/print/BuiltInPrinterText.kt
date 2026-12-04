package com.purim.pos.print

/** Thai texts shared by the built-in printer adapters. */
internal object BuiltInPrinterText {
    const val NOT_FOUND = "ไม่พบเครื่องพิมพ์ในตัว"
    const val NO_BLACK_MARK = "ไม่พบเครื่องหมายบนกระดาษ"
    const val LOW_POWER = "แบตเตอรี่เครื่องพิมพ์ต่ำ"
    const val OVERHEAT = "เครื่องพิมพ์ร้อนเกินไป"
    const val CUTTER_ERROR = "ตัวตัดกระดาษขัดข้อง"
    const val COMM_ERROR = "สื่อสารกับเครื่องพิมพ์ไม่ได้"
    fun notFound() = PrinterStatus.Error(NOT_FOUND)
}
