package com.purim.pos

import com.purim.pos.bridge.BridgeDispatcher
import com.purim.pos.bridge.BridgeHandler
import com.purim.pos.bridge.BridgeResult
import com.purim.pos.bridge.BridgeStore
import com.purim.pos.bridge.DisplayPort
import com.purim.pos.bridge.PosBridge
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BridgeDispatcherTest {
    private val store = object : BridgeStore {
        val map = mutableMapOf<String, String>()
        override fun getString(key: String) = map[key]
        override fun putString(key: String, value: String) {
            map[key] = value
        }
    }

    private class FakeDisplay : DisplayPort {
        var isAvailable = false
        val published = mutableListOf<String>()
        val sent = mutableListOf<String>()
        var availableAsked = 0
        override fun available(): Boolean {
            availableAsked++
            return isAvailable
        }
        override fun publish(snapshotJson: String) {
            published += snapshotJson
        }
        override fun send(eventJson: String) {
            sent += eventJson
        }
    }

    private val display = FakeDisplay()
    private val replies = mutableListOf<JSONObject>()
    private var reloads = 0

    private fun dispatcher(extra: Map<String, BridgeHandler> = emptyMap()) =
        BridgeDispatcher(PosBridge.coreHandlers(store) { reloads++ } + extra, display) {}

    private fun BridgeDispatcher.send(json: String, isMainFrame: Boolean = true, originAllowed: Boolean = true) =
        onMessage(json, isMainFrame, originAllowed) { replies += JSONObject(it) }

    private fun call(method: String, args: String = "[]", id: String = "tok-1") =
        """{"t":"call","id":"$id","method":"$method","args":$args}"""

    @Test
    fun call_repliesWithIdAndValue() {
        val d = dispatcher(mapOf("echo" to BridgeHandler { args, reply -> reply(BridgeResult.ok(args.getString(0))) }))
        d.send(call("echo", "[\"he said \\\"hi\\\"</script>\"]", "a1b2c3-7"))
        val r = replies.single()
        assertEquals("reply", r.getString("t"))
        assertEquals("a1b2c3-7", r.getString("id"))
        assertTrue(r.getBoolean("ok"))
        assertEquals("he said \"hi\"</script>", r.getString("value"))
    }

    @Test
    fun refusedUnlessMainFrameOnServerOrigin() {
        val d = dispatcher()
        for ((mainFrame, origin) in listOf(false to true, true to false, false to false)) {
            d.send(call("getConfig"), mainFrame, origin)
            d.send("""{"t":"hello"}""", mainFrame, origin)
            d.send("""{"t":"publish","data":{"v":1}}""", mainFrame, origin)
            d.send("""{"t":"send","data":{"v":1,"type":"hello"}}""", mainFrame, origin)
        }
        assertTrue(replies.isEmpty())
        assertTrue(display.published.isEmpty())
        assertTrue(display.sent.isEmpty())
        assertEquals(0, display.availableAsked)
        d.postToPage(JSONObject().put("t", "displayEvent"))
        assertTrue(replies.isEmpty())
    }

    @Test
    fun unknownMethodBadArgsAndBadIds() {
        val d = dispatcher()
        d.send(call("nope"))
        assertFalse(replies.last().getBoolean("ok"))
        d.send(call("getConfig", "{\"not\":\"an array\"}", "tok-2"))
        assertEquals("tok-2", replies.last().getString("id"))
        assertFalse(replies.last().getBoolean("ok"))
        val before = replies.size
        d.send(call("getConfig", id = "x\\\");alert(1);//"))
        d.send("""{"t":"call","method":"getConfig","args":[]}""")
        d.send("not json")
        d.send("""{"t":"whatever"}""")
        assertEquals(before, replies.size)
    }

    @Test
    fun handlerRepliesOnceEvenIfItThrows() {
        val d = dispatcher(mapOf("boom" to BridgeHandler { _, reply ->
            reply(BridgeResult.error("first"))
            throw IllegalStateException("second")
        }))
        d.send(call("boom"))
        assertEquals(1, replies.size)
        assertEquals("first", replies.single().getString("error"))
    }

    @Test
    fun laterTaskFeaturesResolveNotAvailable() {
        val d = dispatcher()
        for (m in listOf("printSilent", "kickDrawer", "checkAppUpdate", "installAppUpdate")) {
            d.send(call(m, "[{}]"))
            val value = replies.last().getJSONObject("value")
            assertFalse(m, value.getBoolean("success"))
            assertEquals(m, "ยังไม่รองรับ", value.getString("failureReason"))
        }
        d.send(call("getPrinters"))
        assertEquals(0, replies.last().getJSONArray("value").length())
    }

    @Test
    fun configMergesAndPersists_reloadCallsBack() {
        val d = dispatcher()
        d.send(call("saveConfig", "[{\"printerName\":\"built-in\"}]"))
        d.send(call("saveConfig", "[{\"kickMethod\":\"printer\"}]"))
        d.send(call("getConfig"))
        val cfg = replies.last().getJSONObject("value")
        assertEquals("built-in", cfg.getString("printerName"))
        assertEquals("printer", cfg.getString("kickMethod"))
        d.send(call("saveConfig", "[\"not an object\"]"))
        assertFalse(replies.last().getBoolean("ok"))
        d.send(call("reloadApp"))
        assertEquals(1, reloads)
        assertTrue(replies.last().getBoolean("ok"))
    }

    @Test
    fun helloReportsDisplayStateAndOpensThePageChannel() {
        val d = dispatcher()
        display.isAvailable = true
        d.send("""{"t":"hello"}""")
        assertEquals("display", replies.last().getString("t"))
        assertTrue(replies.last().getBoolean("available"))
        d.postToPage(JSONObject().put("t", "displayEvent").put("event", JSONObject().put("v", 1)))
        assertEquals("displayEvent", replies.last().getString("t"))
    }

    @Test
    fun publishAndSendGoToTheDisplayWithoutReply() {
        val d = dispatcher()
        d.send("""{"t":"publish","data":{"v":1,"mode":"cart"}}""")
        d.send("""{"t":"send","data":{"v":1,"type":"memberRequest","query":"0812"}}""")
        assertEquals("cart", JSONObject(display.published.single()).getString("mode"))
        assertEquals("0812", JSONObject(display.sent.single()).getString("query"))
        assertTrue(replies.isEmpty())
    }
}
