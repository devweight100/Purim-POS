package com.purim.pos

import java.net.URI
import java.net.URISyntaxException

/**
 * Shop-server address rules (pure Kotlin, unit-tested on the JVM). Mirrors desktop/start-url.js: the app opens
 * `<server>/start`, and the setup screen tests `<server>/api/version`.
 *
 * A stored server base is always `scheme://host[:port]` with no path and no trailing slash. A bare host typed in the
 * setup screen ("192.168.1.10", "shop-pc") means the shop server on the LAN: `http://` and port 3000 are added.
 */
object ServerConfig {
    const val DEFAULT_PORT = 3000

    private val HOST_RE = Regex("^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$")
    private val IPV4_RE = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")

    /** Server base from what the user typed, or null when it is not a usable http(s) address. */
    fun normalize(input: String): String? {
        val raw = input.trim()
        val implicitScheme = !raw.contains("://")
        var text = raw.trimEnd('/')
        if (text.isEmpty()) return null
        if (implicitScheme) text = "http://$text"
        val uri = parse(text) ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        val host = uri.host?.lowercase() ?: return null
        if (!HOST_RE.matches(host)) return null
        val port = when {
            uri.port == -1 && implicitScheme -> DEFAULT_PORT
            uri.port == -1 -> null
            uri.port in 1..65535 -> uri.port
            else -> return null
        }
        return if (port == null) "$scheme://$host" else "$scheme://$host:$port"
    }

    /** Where the app goes once a server is set (the start screen routes POS users on to /pos). */
    fun startUrl(base: String): String = base.trimEnd('/') + "/start"

    /** What the setup screen's "ทดสอบการเชื่อมต่อ" button requests. */
    fun versionUrl(base: String): String = base.trimEnd('/') + "/api/version"

    /**
     * True when the url's host is on the shop LAN: IPv4 10/8, 172.16/12, 192.168/16, loopback 127/8, `localhost`,
     * a single-label name (Windows PC name such as `shop-pc`) or a `.local` mDNS name.
     */
    fun isPrivateLan(url: String): Boolean {
        val host = parse(url)?.host?.lowercase() ?: return false
        if (host == "localhost" || host.endsWith(".local")) return true
        val ip = IPV4_RE.matchEntire(host)
        if (ip != null) {
            val o = ip.groupValues.drop(1).map { it.toInt() }
            if (o.any { it > 255 }) return false
            return o[0] == 10 || o[0] == 127 || (o[0] == 172 && o[1] in 16..31) || (o[0] == 192 && o[1] == 168)
        }
        return !host.contains('.')
    }

    /** Cleartext (http/ws) is allowed only to private-LAN hosts; every other scheme is not cleartext-restricted here. */
    fun isCleartextAllowed(url: String): Boolean {
        val scheme = url.substringBefore(':', "").lowercase()
        return if (scheme == "http" || scheme == "ws") isPrivateLan(url) else true
    }

    private fun parse(text: String): URI? = try {
        URI(text)
    } catch (_: URISyntaxException) {
        null
    }
}
