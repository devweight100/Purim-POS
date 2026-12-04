package com.purim.pos.display

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DisplayRelayTest {
    private val queue = ArrayDeque<() -> Unit>()
    private val logs = mutableListOf<String>()
    private var available = false
    private val snapshotsSeen = mutableListOf<String>()
    private val relay = DisplayRelay(
        post = { queue.addLast(it) },
        log = { logs += it },
        availability = { available },
        onSnapshot = { snapshotsSeen += it },
    )
    private val toCustomer = mutableListOf<String>()
    private val toCashier = mutableListOf<String>()

    private fun drain() {
        while (queue.isNotEmpty()) queue.removeFirst()()
    }

    private val hello = """{"v":1,"type":"hello"}"""
    private fun snap(n: Int) = """{"v":1,"mode":"cart","n":$n}"""

    @Test
    fun publishStoresAndForwardsOnThePoster() {
        relay.customerSink = { toCustomer += it }
        relay.publish(snap(1))
        assertTrue("delivery must wait for the poster (main thread)", toCustomer.isEmpty())
        drain()
        assertEquals(listOf(snap(1)), toCustomer)
        assertEquals(snap(1), relay.lastSnapshotJson)
        assertEquals(listOf(snap(1)), snapshotsSeen)
    }

    @Test
    fun helloReplaysTheLastSnapshotImmediatelyAndReachesTheCashier() {
        relay.cashierSink = { toCashier += it }
        relay.publish(snap(1))
        relay.publish(snap(2))
        drain() // nobody was listening
        // the customer page loads later
        relay.customerSink = { toCustomer += it }
        relay.fromCustomer(hello)
        drain()
        assertEquals(listOf(snap(2)), toCustomer)
        assertEquals(listOf(hello), toCashier)
    }

    @Test
    fun helloBeforeAnySnapshotOnlyReachesTheCashier() {
        relay.customerSink = { toCustomer += it }
        relay.cashierSink = { toCashier += it }
        relay.fromCustomer(hello)
        drain()
        assertTrue(toCustomer.isEmpty())
        assertEquals(1, toCashier.size)
    }

    @Test
    fun memberRequestReachesTheCashierListener() {
        relay.cashierSink = { toCashier += it }
        val e = """{"v":1,"type":"memberRequest","query":"0812345678"}"""
        relay.fromCustomer(e)
        drain()
        assertEquals(listOf(e), toCashier)
        assertEquals("0812345678", JSONObject(toCashier[0]).getString("query"))
    }

    @Test
    fun invalidEventsAreDropped() {
        relay.cashierSink = { toCashier += it }
        relay.fromCustomer("not json")
        relay.fromCustomer("""{"v":2,"type":"hello"}""")
        relay.fromCustomer("""{"v":1,"type":"memberRequest","query":"12ab"}""")
        relay.fromCustomer("""{"v":1,"type":"memberRequest","query":"1234567890123456"}""")
        relay.fromCustomer("""{"v":1,"type":"print"}""")
        drain()
        assertTrue(toCashier.isEmpty())
    }

    @Test
    fun oversizeSnapshotIsDroppedWithALogLineAndKeepsThePreviousOne() {
        relay.customerSink = { toCustomer += it }
        relay.publish(snap(1))
        val big = """{"v":1,"pad":"${"x".repeat(512 * 1024)}"}"""
        relay.publish(big)
        drain()
        assertEquals(snap(1), relay.lastSnapshotJson)
        assertEquals(listOf(snap(1)), toCustomer)
        assertTrue(logs.any { it.contains("dropped") })
        assertFalse(logs.any { it.contains("xxxx") })
    }

    @Test
    fun oversizeEventIsDropped() {
        relay.cashierSink = { toCashier += it }
        relay.fromCustomer("""{"v":1,"type":"hello","pad":"${"x".repeat(512 * 1024)}"}""")
        drain()
        assertTrue(toCashier.isEmpty())
        assertTrue(logs.any { it.contains("dropped") })
    }

    @Test
    fun cashierSendIsIgnored() {
        relay.cashierSink = { toCashier += it }
        relay.send(hello)
        drain()
        assertTrue(toCashier.isEmpty())
    }

    @Test
    fun availabilityFollowsTheInjectedSource() {
        assertFalse(relay.available())
        available = true
        assertTrue(relay.available())
    }

    @Test
    fun replayLastPushesTheNewestSnapshotAgain() {
        relay.publish(snap(1))
        drain()
        relay.customerSink = { toCustomer += it }
        relay.replayLast()
        drain()
        assertEquals(listOf(snap(1)), toCustomer)
    }

    @Test
    fun noSinkIsFine() {
        relay.publish(snap(1))
        relay.fromCustomer(hello)
        drain()
        assertNull(relay.customerSink)
    }
}
