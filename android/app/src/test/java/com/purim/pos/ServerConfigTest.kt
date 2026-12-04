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
        // numbers browsers would read as an IPv4 address in another notation
        assertNull(ServerConfig.normalize("3232235786"))
        assertNull(ServerConfig.normalize("0xc0a8010a"))
        assertNull(ServerConfig.normalize("http://0x7f000001:3000"))
        assertNull(ServerConfig.normalize("192.168.1"))
        assertNull(ServerConfig.normalize("192.168.1.010"))
        assertNull(ServerConfig.normalize("192.168.1.256"))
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
        // numeric aliases are not single-label PC names (172.016.0.1 = 172.14.0.1 to a browser)
        for (host in listOf("3232235786", "0xc0a8010a", "0x7f000001", "172.016.0.1", "192.168.1")) {
            assertFalse(host, ServerConfig.isPrivateLan("http://$host:3000"))
        }
    }

    @Test
    fun ipv6PrivateOnlyForLoopbackUniqueLocalAndLinkLocal() {
        for (host in listOf("::1", "fc00::1", "fd12:3456:789a::1", "fe80::1", "febf::1")) {
            assertTrue(host, ServerConfig.isPrivateLan("http://[$host]:3000/"))
        }
        for (host in listOf("2001:db8::1", "2606:4700::1111", "fec0::1", "::", "::ffff:8.8.8.8")) {
            assertFalse(host, ServerConfig.isPrivateLan("http://[$host]:3000/"))
        }
        assertFalse(ServerConfig.isCleartextAllowed("http://[2001:db8::1]/x.js"))
        assertTrue(ServerConfig.isCleartextAllowed("http://[fd00::5]:3000/pos"))
    }

    @Test
    fun cleartextOnlyForPrivateLan() {
        assertTrue(ServerConfig.isCleartextAllowed("http://192.168.1.10:3000/pos"))
        assertFalse(ServerConfig.isCleartextAllowed("http://example.com/x.js"))
        assertTrue(ServerConfig.isCleartextAllowed("https://example.com/x.js"))
        assertTrue(ServerConfig.isCleartextAllowed("data:text/plain,x"))
    }
}
