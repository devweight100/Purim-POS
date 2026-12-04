package com.purim.pos

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerConfigTest {
    @Test
    fun normalize_bareIpGetsHttpAndPort3000() {
        assertEquals("http://192.168.1.10:3000", ServerConfig.normalize("192.168.1.10"))
        assertEquals("http://192.168.1.10:3000", ServerConfig.normalize("  192.168.1.10:3000/ "))
    }

    @Test
    fun normalize_keepsExplicitSchemeAndPortAndDropsPath() {
        assertEquals("http://192.168.1.10:3000", ServerConfig.normalize("http://192.168.1.10:3000/pos"))
        assertEquals("http://10.0.0.5:8080", ServerConfig.normalize("http://10.0.0.5:8080"))
        assertEquals("https://pos.example.com", ServerConfig.normalize("https://POS.example.com/"))
        assertEquals("http://shop-pc:3000", ServerConfig.normalize("SHOP-PC"))
    }

    @Test
    fun normalize_rejectsEmptyAndInvalid() {
        assertNull(ServerConfig.normalize(""))
        assertNull(ServerConfig.normalize("   "))
        assertNull(ServerConfig.normalize("ftp://192.168.1.10"))
        assertNull(ServerConfig.normalize("http://"))
        assertNull(ServerConfig.normalize("192.168.1.10:99999"))
        assertNull(ServerConfig.normalize("bad host name"))
    }

    @Test
    fun startAndVersionUrls() {
        assertEquals("http://192.168.1.10:3000/start", ServerConfig.startUrl("http://192.168.1.10:3000"))
        assertEquals("http://192.168.1.10:3000/api/version", ServerConfig.versionUrl("http://192.168.1.10:3000"))
    }

    @Test
    fun publicHostIsAllowedButNotPrivateLan() {
        val base = ServerConfig.normalize("http://example.com")
        assertEquals("http://example.com", base)
        assertFalse(ServerConfig.isPrivateLan(base!!))
    }

    @Test
    fun privateLanRanges() {
        for (host in listOf("10.0.0.1", "10.255.255.254", "172.16.0.1", "172.31.255.1", "192.168.1.10", "127.0.0.1", "localhost", "shop-pc", "server.local")) {
            assertTrue(host, ServerConfig.isPrivateLan("http://$host:3000"))
        }
        for (host in listOf("172.15.0.1", "172.32.0.1", "8.8.8.8", "192.169.1.1", "11.0.0.1", "example.com", "10.example.com")) {
            assertFalse(host, ServerConfig.isPrivateLan("http://$host:3000"))
        }
    }

    @Test
    fun cleartextOnlyForPrivateLan() {
        assertTrue(ServerConfig.isCleartextAllowed("http://192.168.1.10:3000/pos"))
        assertFalse(ServerConfig.isCleartextAllowed("http://example.com/x.js"))
        assertTrue(ServerConfig.isCleartextAllowed("https://example.com/x.js"))
        assertTrue(ServerConfig.isCleartextAllowed("data:text/plain,x"))
    }
}
