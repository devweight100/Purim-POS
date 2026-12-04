package com.purim.pos.print

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket

/** Raw ESC/POS over TCP (port 9100): the fallback / external receipt printer. One short connection per operation. */
class EscPosLanPrinter(
    private val host: String,
    private val port: Int = DEFAULT_PORT,
    private val timeoutMs: Int = 5000,
) : PrinterAdapter {
    override val name: String get() = "$host:$port"

    override fun printBitmap(bmp: Bitmap1Bit) = send(Raster.INIT + Raster.gsV0(bmp) + Raster.feed())

    override fun cut() = send(Raster.CUT)

    override fun openDrawer() = send(Raster.DRAWER)

    /**
     * Real-time status (DLE EOT 4 paper, DLE EOT 2 cover/offline cause). A printer that does not answer within the
     * timeout counts as Ok; a connection failure is an Error.
     */
    override fun status(): PrinterStatus = try {
        connect().use { s ->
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

    private fun send(bytes: ByteArray) {
        connect().use { s ->
            s.getOutputStream().apply { write(bytes); flush() }
        }
    }

    companion object {
        const val DEFAULT_PORT = 9100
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
