package com.purim.pos

import com.purim.pos.bridge.BridgeDispatcher
import com.purim.pos.bridge.BridgeStore
import com.purim.pos.bridge.NoCustomerDisplay
import com.purim.pos.bridge.PosBridge
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PosBridgeTest {
    private class MapStore : BridgeStore {
        val map = mutableMapOf<String, String>()
        override fun getString(key: String) = map[key]
        override fun putString(key: String, value: String) {
            map[key] = value
        }
    }

    private val store = MapStore()
    private val delivered = mutableListOf<String>()
    private var onOrigin = true

    private fun bridge(withFallback: Boolean = false) = PosBridge(
        store = store,
        appVersion = "1.2.3",
        isAllowedOrigin = { onOrigin },
        log = {},
        fallback = if (withFallback) BridgeDispatcher(PosBridge.coreHandlers(store) {}, NoCustomerDisplay {}) {} else null,
        deliver = { delivered += it },
    )

    @Test
    fun terminalId_validatedLikeDesktop() {
        val b = bridge()
        assertNull(b.getTerminalId())
        assertFalse(b.setTerminalId("short"))
        assertFalse(b.setTerminalId("has space 123"))
        assertFalse(b.setTerminalId(null))
        assertTrue(b.setTerminalId("abcdef0123456789"))
        assertEquals("abcdef0123456789", b.getTerminalId())
        assertEquals("1.2.3", b.getAppVersion())
        store.map[PosBridge.KEY_TERMINAL_ID] = "bad id!"
        assertNull(b.getTerminalId())
    }

    @Test
    fun everythingRefusedOffOrigin() {
        val b = bridge(withFallback = true)
        assertTrue(b.setTerminalId("abcdef0123456789"))
        onOrigin = false
        assertNull(b.getTerminalId())
        assertFalse(b.setTerminalId("zzzzzzzz0123456789"))
        assertEquals("", b.getAppVersion())
        b.postMessage("""{"t":"hello"}""")
        b.postMessage("""{"t":"call","id":"t-1","method":"getConfig","args":[]}""")
        b.postMessage("""{"t":"publish","data":{"v":1}}""")
        assertTrue(delivered.isEmpty())
        assertEquals("abcdef0123456789", store.map[PosBridge.KEY_TERMINAL_ID])
    }

    @Test
    fun postMessageRefusedWhenTheMessageListenerIsInUse() {
        val b = bridge(withFallback = false)
        b.postMessage("""{"t":"hello"}""")
        b.postMessage("""{"t":"call","id":"t-1","method":"getConfig","args":[]}""")
        assertTrue(delivered.isEmpty())
    }

    @Test
    fun fallbackRepliesAreQuotedIntoTheMessageCallback() {
        val b = bridge(withFallback = true)
        b.postMessage("""{"t":"call","id":"t-1","method":"saveConfig","args":[{"printerName":"\");alert(1);//"}]}""")
        val script = delivered.single()
        assertTrue(script.startsWith("window.__purimNativeMessage&&window.__purimNativeMessage("))
        val arg = JSONArray("[" + script.substringAfter("__purimNativeMessage(").removeSuffix(")") + "]").getString(0)
        val reply = JSONObject(arg)
        assertEquals("t-1", reply.getString("id"))
        assertEquals("\");alert(1);//", reply.getJSONObject("value").getString("printerName"))
    }
}
