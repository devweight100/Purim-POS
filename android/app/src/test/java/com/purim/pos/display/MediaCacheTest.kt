package com.purim.pos.display

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class MediaCacheTest {
    private lateinit var dir: File
    private val logs = mutableListOf<String>()
    private val opened = mutableListOf<String>()
    private var body = ByteArray(0)
    private var declaredLength: Long? = null
    private var fail = false
    private val rules = setOf("http://192.168.1.10:3000")

    private fun sha16(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }.take(16)

    private val downloader = Downloader { url ->
        opened += url
        if (fail) throw IOException("boom")
        Download(declaredLength ?: body.size.toLong(), ByteArrayInputStream(body)) {}
    }

    private fun cache(max: Long = 1000) = MediaCache(dir, rules, downloader, { it.run() }, { logs += it }, max)

    @Before
    fun setUp() {
        dir = File.createTempFile("ads", "").also { it.delete(); it.mkdirs() }
    }

    @After
    fun tearDown() {
        dir.deleteRecursively()
    }

    private fun urlFor(h: String, origin: String = "http://192.168.1.10:3000") = "$origin/api/customer-display/media/abc123/file?h=$h"

    @Test
    fun hashFromUrlParsesAMediaFileUrl() {
        assertEquals("0123456789abcdef", MediaCache.hashFromUrl(urlFor("0123456789abcdef")))
        assertEquals("0123456789abcdef", MediaCache.hashFromUrl("/api/customer-display/media/x-1/file?h=0123456789abcdef"))
        assertEquals("0123456789abcdef", MediaCache.hashFromUrl("/api/customer-display/media/x/file?a=1&h=0123456789abcdef"))
    }

    @Test
    fun hashFromUrlRejectsAnythingElse() {
        assertNull(MediaCache.hashFromUrl(urlFor("0123456789abcde"))) // 15
        assertNull(MediaCache.hashFromUrl(urlFor("0123456789abcdef0"))) // 17
        assertNull(MediaCache.hashFromUrl(urlFor("0123456789ABCDEF"))) // upper case is not what the backend sends
        assertNull(MediaCache.hashFromUrl(urlFor("../../../etc/passw")))
        assertNull(MediaCache.hashFromUrl(urlFor("..%2f..%2f..%2fabcd")))
        assertNull(MediaCache.hashFromUrl("http://h/api/customer-display/media/abc/file"))
        assertNull(MediaCache.hashFromUrl("http://h/api/other/media/abc/file?h=0123456789abcdef"))
        assertNull(MediaCache.hashFromUrl("http://h/api/customer-display/media/abc/thumb?h=0123456789abcdef"))
        assertNull(MediaCache.hashFromUrl("http://h/api/customer-display/media/../file?h=0123456789abcdef"))
        assertNull(MediaCache.hashFromUrl("::::"))
    }

    @Test
    fun hashesFromSnapshotReadsAdsItems() {
        val json = """{"v":1,"ads":{"items":[{"id":"a","url":"/api/customer-display/media/a/file?h=0123456789abcdef"},
            {"id":"b","url":"/api/customer-display/media/b/file?h=fedcba9876543210"},{"id":"c","url":"junk"}]}}"""
        assertEquals(setOf("0123456789abcdef", "fedcba9876543210"), MediaCache.hashesFromSnapshot(json))
        assertEquals(emptySet<String>(), MediaCache.hashesFromSnapshot("""{"ads":{"items":[]}}"""))
        assertNull(MediaCache.hashesFromSnapshot("not json"))
        assertNull(MediaCache.hashesFromSnapshot("""{"v":1}"""))
    }

    @Test
    fun missingFilePassesThroughAndDownloadsAndVerifiesTheHash() {
        body = "hello video".toByteArray()
        val h = sha16(body)
        val c = cache()
        assertNull(c.cachedFile(urlFor(h)))
        c.ensureDownload(urlFor(h))
        val f = c.cachedFile(urlFor(h))
        assertNotNull(f)
        assertEquals(File(dir, h), f)
        assertArrayEquals(body, f!!.readBytes())
        assertEquals(listOf(h), dir.list()!!.toList())
        c.ensureDownload(urlFor(h))
        assertEquals("a cached file is not downloaded again", 1, opened.size)
    }

    @Test
    fun hashMismatchIsDiscarded() {
        body = "tampered".toByteArray()
        val h = "0123456789abcdef"
        val c = cache()
        c.ensureDownload(urlFor(h))
        assertNull(c.cachedFile(urlFor(h)))
        assertEquals(emptyList<String>(), dir.list()!!.toList())
    }

    @Test
    fun otherOriginIsNeverFetched() {
        body = "x".toByteArray()
        val c = cache()
        c.ensureDownload(urlFor(sha16(body), origin = "http://evil.example:3000"))
        assertTrue(opened.isEmpty())
        assertNull(c.cachedFile(urlFor(sha16(body), origin = "http://evil.example:3000")))
    }

    @Test
    fun declaredOversizeIsNotDownloaded() {
        body = ByteArray(10)
        declaredLength = 1001
        val c = cache(max = 1000)
        c.ensureDownload(urlFor(sha16(body)))
        assertEquals(emptyList<String>(), dir.list()!!.toList())
    }

    @Test
    fun streamLongerThanTheCapIsAbortedAndLeavesNoFile() {
        body = ByteArray(2000) { 7 }
        declaredLength = 10 // a lying server
        val c = cache(max = 1000)
        c.ensureDownload(urlFor(sha16(body)))
        assertEquals(emptyList<String>(), dir.list()!!.toList())
    }

    @Test
    fun failedDownloadLeavesNothingAndCanRetry() {
        body = "abc".toByteArray()
        fail = true
        val c = cache()
        c.ensureDownload(urlFor(sha16(body)))
        assertEquals(emptyList<String>(), dir.list()!!.toList())
        fail = false
        c.ensureDownload(urlFor(sha16(body)))
        assertNotNull(c.cachedFile(urlFor(sha16(body))))
    }

    @Test
    fun invalidHashNeverTouchesTheFilesystem() {
        val c = cache()
        c.ensureDownload(urlFor("../../evil"))
        assertNull(c.cachedFile(urlFor("../../evil")))
        assertTrue(opened.isEmpty())
    }

    @Test
    fun pruneDeletesOthersOnly() {
        val keep = "0123456789abcdef"
        val drop = "fedcba9876543210"
        File(dir, keep).writeText("k")
        File(dir, drop).writeText("d")
        File(dir, "notes.txt").writeText("foreign")
        cache().prune(setOf(keep))
        assertTrue(File(dir, keep).exists())
        assertFalse(File(dir, drop).exists())
        assertTrue("files that are not cache entries are left alone", File(dir, "notes.txt").exists())
    }

    @Test
    fun startupRemovesStalePartFiles() {
        File(dir, "0123456789abcdef.part").writeText("half")
        cache()
        assertFalse(File(dir, "0123456789abcdef.part").exists())
    }

    @Test
    fun mimeIsSniffedFromTheFileHeader() {
        fun mime(bytes: ByteArray) = File(dir, "f").also { it.writeBytes(bytes) }.let { MediaCache.mimeOf(it) }
        assertEquals("image/png", mime(byteArrayOf(0x89.toByte(), 'P'.code.toByte(), 'N'.code.toByte(), 'G'.code.toByte(), 0, 0, 0, 0, 0, 0, 0, 0)))
        assertEquals("image/jpeg", mime(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 0, 0, 0, 0, 0, 0, 0, 0)))
        assertEquals("image/webp", mime("RIFF\u0000\u0000\u0000\u0000WEBP".toByteArray(Charsets.ISO_8859_1)))
        assertEquals("video/mp4", mime("\u0000\u0000\u0000\u0018ftypmp42".toByteArray(Charsets.ISO_8859_1)))
        assertNull(mime("garbage-bytes".toByteArray()))
    }

    private fun ans(h: String?, size: Long = 1000) = CachedRange.answer(h, size)

    @Test
    fun noRangeOrNonsenseRangeIsA200WithoutContentLength() {
        for (h in listOf(null, "bytes=0-", "bytes=abc", "items=0-1", "bytes=0-1,5-9", "bytes=-", "")) {
            val a = ans(h)
            assertEquals(h, 200, a.status)
            assertEquals("OK", a.reason)
            assertEquals(mapOf("Accept-Ranges" to "bytes"), a.headers)
        }
    }

    @Test
    fun satisfiableRangesAre206WithClampedContentRange() {
        fun cr(h: String, size: Long = 1000) = ans(h, size).also { assertEquals(h, 206, it.status); assertEquals("Partial Content", it.reason) }.headers["Content-Range"]
        assertEquals("bytes 0-99/1000", cr("bytes=0-99"))
        assertEquals("bytes 500-999/1000", cr("bytes=500-"))
        assertEquals("bytes 500-600/1000", cr("bytes=500-600"))
        assertEquals("bytes 900-999/1000", cr("bytes=-100"))
        assertEquals("bytes 0-999/1000", cr("bytes=-5000"))
        assertEquals("bytes 0-999/1000", cr("bytes=0-5000"))
        assertEquals("bytes 999-999/1000", cr("bytes=999-"))
        assertFalse(ans("bytes=0-99").headers.containsKey("Content-Length"))
        assertEquals("bytes", ans("bytes=0-99").headers["Accept-Ranges"])
    }

    @Test
    fun unsatisfiableRangesAre416() {
        for (h in listOf("bytes=1000-1010", "bytes=1000-", "bytes=5-2", "bytes=-0")) {
            val a = ans(h)
            assertEquals(h, 416, a.status)
            assertEquals("Range Not Satisfiable", a.reason)
            assertEquals("bytes */1000", a.headers["Content-Range"])
        }
        assertEquals(416, ans("bytes=-5", 0).status)
    }

    @Test
    fun totalCapSkipsADownloadThatWouldPassIt() {
        val first = "first file".toByteArray()
        val second = "second file".toByteArray()
        val c = MediaCache(dir, rules, downloader, { it.run() }, { logs += it }, maxTotalBytes = (first.size + second.size - 1).toLong())
        body = first
        c.ensureDownload(urlFor(sha16(first)))
        assertNotNull(c.cachedFile(urlFor(sha16(first))))
        body = second
        c.ensureDownload(urlFor(sha16(second)))
        assertNull(c.cachedFile(urlFor(sha16(second))))
        assertEquals(listOf(sha16(first)), dir.list()!!.toList())
    }

    @Test
    fun totalCapAlsoStopsALyingStream() {
        body = ByteArray(500) { 1 }
        declaredLength = 1
        val c = MediaCache(dir, rules, downloader, { it.run() }, { logs += it }, maxTotalBytes = 100)
        c.ensureDownload(urlFor(sha16(body)))
        assertEquals(emptyList<String>(), dir.list()!!.toList())
    }

    @Test
    fun executorShutdownDoesNotThrowAndAllowsALaterRetry() {
        body = "abc".toByteArray()
        var reject = true
        val c = MediaCache(dir, rules, downloader, { if (reject) throw java.util.concurrent.RejectedExecutionException() else it.run() }, { logs += it })
        c.ensureDownload(urlFor(sha16(body)))
        reject = false
        c.ensureDownload(urlFor(sha16(body)))
        assertNotNull("inFlight was cleared by the rejected attempt", c.cachedFile(urlFor(sha16(body))))
    }
}

class PrunePlannerTest {
    private val pruned = mutableListOf<Set<String>>()
    private val scheduled = mutableListOf<Pair<Long, () -> Unit>>()
    private val planner = PrunePlanner({ it.run() }, { d, t -> scheduled += d to t }, { pruned += it })
    private fun snap(vararg h: String) =
        """{"ads":{"items":[${h.joinToString(",") { """{"url":"/api/customer-display/media/a/file?h=$it"}""" }}]}}"""
    private fun runScheduled() {
        val all = scheduled.toList()
        scheduled.clear()
        all.forEach { it.second() }
    }

    @Test
    fun emptyKeepSetNeverPrunesOrSchedules() {
        planner.onSnapshot(snap())
        assertTrue(scheduled.isEmpty())
        assertTrue(pruned.isEmpty())
    }

    @Test
    fun prunesOnlyAfterTheSetHasBeenStableForTheDelay() {
        planner.onSnapshot(snap("0123456789abcdef"))
        assertEquals(60_000L, scheduled.single().first)
        assertTrue(pruned.isEmpty())
        runScheduled()
        assertEquals(listOf(setOf("0123456789abcdef")), pruned)
    }

    @Test
    fun aChangedSetSupersedesThePendingPrune() {
        planner.onSnapshot(snap("0123456789abcdef"))
        planner.onSnapshot(snap("0123456789abcdef", "fedcba9876543210"))
        runScheduled()
        assertEquals(listOf(setOf("0123456789abcdef", "fedcba9876543210")), pruned)
    }

    @Test
    fun theSameSetIsNotScheduledTwiceNorPrunedAgain() {
        planner.onSnapshot(snap("0123456789abcdef"))
        planner.onSnapshot(snap("0123456789abcdef"))
        assertEquals(1, scheduled.size)
        runScheduled()
        planner.onSnapshot(snap("0123456789abcdef"))
        assertTrue(scheduled.isEmpty())
        assertEquals(1, pruned.size)
    }

    @Test
    fun anEmptyStartupSnapshotDoesNotCancelThePendingSet() {
        planner.onSnapshot(snap("0123456789abcdef"))
        planner.onSnapshot(snap())
        runScheduled()
        assertEquals(1, pruned.size)
    }

    @Test
    fun snapshotsAreParsedOnTheExecutorNotTheCaller() {
        val queued = ArrayDeque<Runnable>()
        val p = PrunePlanner({ queued.addLast(it) }, { d, t -> scheduled += d to t }, { pruned += it })
        p.onSnapshot(snap("0123456789abcdef"))
        p.onSnapshot(snap("fedcba9876543210"))
        assertEquals("one parse task for a burst", 1, queued.size)
        assertTrue(scheduled.isEmpty())
        queued.removeFirst().run()
        assertEquals(1, scheduled.size) // only the newest snapshot was parsed
    }

    @Test
    fun rejectedExecutorIsIgnored() {
        val p = PrunePlanner({ throw java.util.concurrent.RejectedExecutionException() }, { _, _ -> }, { pruned += it })
        p.onSnapshot(snap("0123456789abcdef"))
        assertTrue(pruned.isEmpty())
    }
}

class RestartBackoffTest {
    @Test
    fun doublesToTheCapAndResetsAfterAQuietMinute() {
        var t = 0L
        val b = RestartBackoff({ t })
        assertEquals(2_000L, b.nextDelay())
        t += 1_000
        assertEquals(4_000L, b.nextDelay())
        t += 1_000
        assertEquals(8_000L, b.nextDelay())
        repeat(4) { t += 1_000; b.nextDelay() }
        t += 1_000
        assertEquals(60_000L, b.nextDelay())
        t += 61_000
        assertEquals(2_000L, b.nextDelay())
    }

    @Test
    fun remainingCountsDownTheRunningDelay() {
        var t = 1_000L
        val b = RestartBackoff({ t })
        assertEquals(0L, b.remaining())
        assertEquals(2_000L, b.nextDelay())
        assertEquals(2_000L, b.remaining())
        t += 500
        assertEquals(1_500L, b.remaining())
        t += 5_000
        assertEquals(0L, b.remaining())
    }
}
