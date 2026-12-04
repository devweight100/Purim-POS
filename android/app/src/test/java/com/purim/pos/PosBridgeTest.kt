package com.purim.pos

import com.purim.pos.bridge.BridgeHandler
import com.purim.pos.bridge.BridgeResult
import com.purim.pos.bridge.BridgeStore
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
    private var reloads = 0

    private fun bridge(extra: Map<String, BridgeHandler> = emptyMap()) = PosBridge(
        store = store,
        appVersion = "1.2.3",
        isAllowedOrigin = { onOrigin },
        deliver = { delivered += it },
        log = {},
        handlers = PosBridge.coreHandlers(store) { reloads++ } + extra,
    )

    /** Parses `window.__purimNativeResolve&&window.__purimNativeResolve("id","{json}")` back into (id, json). */
    private fun lastReply(): Pair<String, JSONObject> {
        val script = delivered.last()
        val argList = JSONArray("[" + script.substringAfter("__purimNativeResolve(").removeSuffix(")") + "]")
        return argList.getString(0) to JSONObject(argList.getString(1))
    }

    @Test
    fun terminalId_validatedLikeDesktop() {
        val b = bridge()
        assertNull(b.getTerminalId())
        assertFalse(b.setTerminalId("short"))
        assertFalse(b.setTerminalId("has space 123"))
        assertFalse(b.setTerminalId(null))
        assertTrue(b.setTerminalId("abcdef0123456789"))
        assertEquals("abcdef0123456789", b.getTerminalId())
        store.map[PosBridge.KEY_TERMINAL_ID] = "bad id!"
        assertNull(b.getTerminalId())
    }

    @Test
    fun everythingRefusedOffOrigin() {
        val b = bridge()
        assertTrue(b.setTerminalId("abcdef0123456789"))
        onOrigin = false
        assertNull(b.getTerminalId())
        assertFalse(b.setTerminalId("zzzzzzzz0123456789"))
        assertEquals("", b.getAppVersion())
        b.call("getConfig", "[]", "cb1")
        assertTrue(delivered.isEmpty())
        assertEquals("abcdef0123456789", store.map[PosBridge.KEY_TERMINAL_ID])
    }

    @Test
    fun call_resolvesThroughTheDispatcher() {
        val b = bridge(mapOf("echo" to BridgeHandler { args, reply -> reply(BridgeResult.ok(args.getString(0))) }))
        b.call("echo", "[\"he said \\\"hi\\\"</script>\"]", "cb7")
        val (id, res) = lastReply()
        assertEquals("cb7", id)
        assertTrue(res.getBoolean("ok"))
        assertEquals("he said \"hi\"</script>", res.getString("value"))
    }

    @Test
    fun call_unknownMethodAndBadArgsReject_badCallbackIdIgnored() {
        val b = bridge()
        b.call("nope", "[]", "cb1")
        assertFalse(lastReply().second.getBoolean("ok"))
        b.call("getConfig", "{not json", "cb2")
        assertEquals("cb2", lastReply().first)
        assertFalse(lastReply().second.getBoolean("ok"))
        val before = delivered.size
        b.call("getConfig", "[]", "x\");alert(1);//")
        b.call("getConfig", "[]", null)
        assertEquals(before, delivered.size)
    }

    @Test
    fun call_handlerThatThrowsRejectsOnce() {
        val b = bridge(mapOf("boom" to BridgeHandler { _, reply ->
            reply(BridgeResult.error("first"))
            throw IllegalStateException("second")
        }))
        b.call("boom", "[]", "cb1")
        assertEquals(1, delivered.size)
        assertEquals("first", lastReply().second.getString("error"))
    }

    @Test
    fun laterTaskFeaturesResolveNotAvailable() {
        val b = bridge()
        for (m in listOf("printSilent", "kickDrawer", "checkAppUpdate", "installAppUpdate")) {
            b.call(m, "[{}]", "cb")
            val value = lastReply().second.getJSONObject("value")
            assertFalse(m, value.getBoolean("success"))
            assertEquals(m, "ยังไม่รองรับ", value.getString("failureReason"))
        }
        b.call("getPrinters", "[]", "cb")
        assertEquals(0, lastReply().second.getJSONArray("value").length())
    }

    @Test
    fun config_mergesAndPersists_reloadCallsBack() {
        val b = bridge()
        b.call("saveConfig", "[{\"printerName\":\"built-in\"}]", "cb1")
        b.call("saveConfig", "[{\"kickMethod\":\"printer\"}]", "cb2")
        b.call("getConfig", "[]", "cb3")
        val cfg = lastReply().second.getJSONObject("value")
        assertEquals("built-in", cfg.getString("printerName"))
        assertEquals("printer", cfg.getString("kickMethod"))
        b.call("saveConfig", "[\"not an object\"]", "cb4")
        assertFalse(lastReply().second.getBoolean("ok"))
        b.call("reloadApp", "[]", "cb5")
        assertEquals(1, reloads)
        assertTrue(lastReply().second.getBoolean("ok"))
    }

    @Test
    fun displayStubs() {
        val b = bridge()
        assertFalse(b.displayAvailable())
        b.displayPublish("{}")
        b.displaySend("{}")
        assertTrue(delivered.isEmpty())
    }
}
