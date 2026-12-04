package com.purim.pos.bridge

import java.net.URI
import java.net.URISyntaxException

/**
 * The bridge (window.electronAPI / PurimNative) exists only on the configured shop server's origin.
 * An origin here is always `scheme://host:port` with the port written out (80 / 443 filled in), lower case.
 */
object OriginRule {
    /** Allowed origins for a server url: exactly its own `scheme://host:port`, or none if it is not http(s). */
    fun forServer(url: String): Set<String> = originOf(url)?.let { setOf(it) } ?: emptySet()

    /** `scheme://host:port` of an http(s) url, or null (about:blank, data:, file:, malformed...). */
    fun originOf(url: String): String? {
        val uri = try {
            URI(url.trim())
        } catch (_: URISyntaxException) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        val defaultPort = when (scheme) {
            "http" -> 80
            "https" -> 443
            else -> return null
        }
        val host = uri.host?.lowercase() ?: return null
        if (host.isEmpty()) return null
        val port = if (uri.port == -1) defaultPort else uri.port
        if (port !in 1..65535) return null
        return "$scheme://$host:$port"
    }

    /** True when [url]'s origin is one of [rules]. */
    fun matches(rules: Set<String>, url: String?): Boolean {
        if (url == null || rules.isEmpty()) return false
        val origin = originOf(url) ?: return false
        return origin in rules
    }
}
