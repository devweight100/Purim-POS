package com.purim.pos

import com.purim.pos.bridge.OriginRule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OriginRuleTest {
    @Test
    fun forServer_keepsOnlySchemeHostPort() {
        assertEquals(setOf("http://192.168.1.10:3000"), OriginRule.forServer("http://192.168.1.10:3000/pos"))
    }

    @Test
    fun forServer_fillsDefaultPortAndLowercasesHost() {
        assertEquals(setOf("https://pos.example.com:443"), OriginRule.forServer("HTTPS://POS.Example.com/start?x=1"))
        assertEquals(setOf("http://shop:80"), OriginRule.forServer("http://shop"))
    }

    @Test
    fun forServer_rejectsGarbageAndNonHttpSchemes() {
        assertEquals(emptySet<String>(), OriginRule.forServer(""))
        assertEquals(emptySet<String>(), OriginRule.forServer("not a url"))
        assertEquals(emptySet<String>(), OriginRule.forServer("file:///sdcard/x.html"))
        assertEquals(emptySet<String>(), OriginRule.forServer("javascript:alert(1)"))
    }

    @Test
    fun originOf_normalizesLikeForServer() {
        assertEquals("http://192.168.1.10:3000", OriginRule.originOf("http://192.168.1.10:3000/pos#x"))
        assertNull(OriginRule.originOf("about:blank"))
    }

    @Test
    fun matches_isExactOriginOnly() {
        val rules = OriginRule.forServer("http://192.168.1.10:3000")
        assertTrue(OriginRule.matches(rules, "http://192.168.1.10:3000/pos"))
        assertFalse(OriginRule.matches(rules, "http://192.168.1.10:3001/pos"))
        assertFalse(OriginRule.matches(rules, "https://192.168.1.10:3000/pos"))
        assertFalse(OriginRule.matches(rules, "http://192.168.1.100:3000/pos"))
        assertFalse(OriginRule.matches(rules, "http://192.168.1.10:3000.evil.com/pos"))
        assertFalse(OriginRule.matches(rules, "https://example.com"))
        assertFalse(OriginRule.matches(rules, null))
        assertFalse(OriginRule.matches(emptySet(), "http://192.168.1.10:3000/pos"))
    }
}
