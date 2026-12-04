package com.purim.pos.print

import com.purim.pos.ServerConfig

enum class PrinterKind { SUNMI, IMIN, LAN, NONE }

/** Which receipt printer to use. Pure Kotlin (unit-tested on the JVM). */
object PrinterSelector {
    const val DEFAULT_LAN_PORT = EscPosLanPrinter.DEFAULT_PORT
    private val LINK_LOCAL = Regex("""169\.254\.(\d{1,3})\.(\d{1,3})""")

    /** `printerLanAddress` of the old web-app config JSON, normalised; null when absent or not a valid LAN address. */
    fun lanFromWebConfig(configJson: String?): String? {
        val raw = runCatching { org.json.JSONObject(configJson ?: "").optString("printerLanAddress") }.getOrNull()
        return raw?.let { normalizeLan(it) }
    }

    /**
     * [override] is the settings choice `auto | sunmi | imin | lan` (null / unknown = auto). `auto` follows
     * [manufacturer] (Build.MANUFACTURER) for the built-in printers and otherwise uses the LAN printer when an address
     * is saved. A `lan` choice without an address is [PrinterKind.NONE].
     */
    fun choose(manufacturer: String, override: String?, lanAddress: String?, iminAvailable: Boolean = true): PrinterKind {
        val hasLan = !lanAddress.isNullOrBlank()
        return when (override?.trim()?.lowercase()) {
            "sunmi" -> PrinterKind.SUNMI
            "imin" -> PrinterKind.IMIN
            "lan" -> if (hasLan) PrinterKind.LAN else PrinterKind.NONE
            else -> when (manufacturer.trim().lowercase()) {
                "sunmi" -> PrinterKind.SUNMI
                // iMin device without the vendor SDK in the APK: use the saved LAN printer instead of failing every print
                "imin" -> if (!iminAvailable && hasLan) PrinterKind.LAN else PrinterKind.IMIN
                else -> if (hasLan) PrinterKind.LAN else PrinterKind.NONE
            }
        }
    }

    /**
     * "host" or "host:port" -> "host:port" (port 9100 when omitted) when the host is on the shop LAN
     * ([ServerConfig.isPrivateLan]) and the port is 1..65535; null otherwise (blank, scheme, path, public host).
     */
    fun normalizeLan(input: String): String? {
        val a = input.trim()
        if (a.isEmpty() || a.any { it.isWhitespace() || it == '/' || it == '@' } || a.contains("://")) return null
        val i = a.lastIndexOf(':')
        val host = if (i < 0) a else a.substring(0, i)
        val port = if (i < 0) DEFAULT_LAN_PORT else a.substring(i + 1).toIntOrNull() ?: return null
        if (host.isEmpty() || host.contains(':') || port !in 1..65535) return null
        val h = host.lowercase()
        if (h == "localhost" || h.startsWith("127.")) return null // the printer is never this tablet
        if (ServerConfig.normalize(host) == null) return null
        val linkLocal = LINK_LOCAL.matchEntire(h)?.groupValues?.drop(1)?.all { it.toInt() <= 255 } == true
        if (!ServerConfig.isPrivateLan("http://$host") && !linkLocal) return null
        return "${host.lowercase()}:$port"
    }
}
