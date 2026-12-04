package com.purim.pos.print

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Raw ESC/POS over TCP (port 9100): the fallback / external receipt printer. One short connection per operation. */
class EscPosLanPrinter(
    private val host: String,
    private val port: Int = DEFAULT_PORT,
    private val timeoutMs: Int = 5000,
    /** Whole-operation deadline for a receipt; a printer that stops reading is cut off here (socket closed). */
    private val printDeadlineMs: Long = 20_000,
    /** Whole-operation deadline for cut / drawer / status. */
    private val quickDeadlineMs: Long = 5_000,
) : PrinterAdapter {
    override val name: String get() = "$host:$port"

    override fun printBitmap(bmp: Bitmap1Bit) = send(Raster.INIT + Raster.gsV0(bmp) + Raster.feed(), printDeadlineMs)

    /** Image and cut over one connection: either the whole receipt reaches the printer or the caller sees a failure. */
    override fun printReceipt(bmp: Bitmap1Bit, cut: Boolean) =
        send(Raster.INIT + Raster.gsV0(bmp) + Raster.feed() + if (cut) Raster.CUT else ByteArray(0), printDeadlineMs)

    override fun cut() = send(Raster.CUT, quickDeadlineMs)

    override fun openDrawer() = send(Raster.DRAWER, quickDeadlineMs)

    /**
     * Real-time status (DLE EOT 4 paper, DLE EOT 2 cover/offline cause). A printer that does not answer within the
     * timeout counts as Ok; a connection failure is an Error.
     */
    override fun status(): PrinterStatus = try {
        withDeadline(quickDeadlineMs) { s ->
            s.soTimeout = STATUS_TIMEOUT_MS
            val paper = query(s, 4)
            val offline = query(s, 2)
            when {
                paper != null && paper.toInt() and 0x60 != 0 -> PrinterStatus.NoPaper // DLE EOT 4: bits 5-6 = paper end
                offline != null && offline.toInt() and 0x04 != 0 -> PrinterStatus.CoverOpen
                else -> PrinterStatus.Ok
            }
        }
    } catch (e: IOException) {
        PrinterStatus.Error(e.message ?: e.javaClass.simpleName)
    }

    private fun query(s: Socket, n: Int): Byte? {
        val input = s.getInputStream()
        while (input.available() > 0) input.read() // stale bytes must not be taken for this answer
        s.getOutputStream().apply { write(byteArrayOf(0x10, 0x04, n.toByte())); flush() }
        return try {
            s.getInputStream().read().takeIf { it >= 0 }?.toByte()
        } catch (_: java.net.SocketTimeoutException) {
            null
        }
    }

    private fun connect(): Socket {
        val s = Socket()
        try {
            s.connect(InetSocketAddress(host, port), timeoutMs)
            s.soTimeout = timeoutMs
        } catch (e: IOException) {
            s.close()
            throw e
        }
        return s
    }

    private fun send(bytes: ByteArray, deadlineMs: Long) {
        withDeadline(deadlineMs) { s -> s.getOutputStream().apply { write(bytes); flush() } }
    }

    /** Runs [block] on a fresh connection; a watchdog closes the socket after [deadlineMs] so a stuck write cannot hang. */
    private fun <T> withDeadline(deadlineMs: Long, block: (Socket) -> T): T {
        val s = connect()
        val watchdog = WATCHDOG.schedule({ runCatching { s.close() } }, deadlineMs, TimeUnit.MILLISECONDS)
        try {
            return block(s)
        } catch (e: IOException) {
            if (watchdog.isDone) throw java.net.SocketTimeoutException("printer did not respond within ${deadlineMs} ms")
            throw e
        } finally {
            watchdog.cancel(false)
            runCatching { s.close() }
        }
    }

    companion object {
        const val DEFAULT_PORT = 9100
        private val WATCHDOG = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "purim-print-watchdog").apply { isDaemon = true } }
        private const val STATUS_TIMEOUT_MS = 800

        /** `printerLanAddress` of the web-app config JSON (saveConfig) -> printer; null when unset or malformed. */
        fun fromConfig(configJson: String?): EscPosLanPrinter? {
            val address = runCatching { org.json.JSONObject(configJson ?: "").optString("printerLanAddress") }.getOrNull()
            return parse(address)
        }

        /** "ip", "ip:9100" or "host:port" -> printer; null for blank / malformed input. */
        fun parse(address: String?): EscPosLanPrinter? {
            val a = address?.trim().orEmpty()
            if (a.isEmpty() || a.any { it.isWhitespace() || it == '/' }) return null
            val i = a.lastIndexOf(':')
            if (i < 0) return EscPosLanPrinter(a)
            val host = a.substring(0, i)
            val port = a.substring(i + 1).toIntOrNull() ?: return null
            return if (host.isEmpty() || port !in 1..65535) null else EscPosLanPrinter(host, port)
        }
    }
}
