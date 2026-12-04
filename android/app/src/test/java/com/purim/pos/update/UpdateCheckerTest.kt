package com.purim.pos.update

import com.purim.pos.display.Download
import com.purim.pos.display.Downloader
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
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class UpdateCheckerTest {
    private lateinit var dir: File
    private val opened = mutableListOf<String>()
    private val apk = ByteArray(2000) { (it % 251).toByte() }
    private var infoJson: String? = null
    private var apkBody: ByteArray = apk
    private var declaredLength: Long? = null
    private var failWith: String? = null

    private fun sha(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }

    private fun info(version: String = "1.5.20", sha: String = sha(apk), size: Long = apk.size.toLong()) =
        """{"version":"$version","versionCode":10520,"sha256":"$sha","size":$size}"""

    private val downloader = Downloader { url ->
        opened += url
        failWith?.let { throw IOException(it) }
        if (url.endsWith("/api/client-app/android")) {
            val body = (infoJson ?: throw IOException("HTTP 404")).toByteArray()
            Download(body.size.toLong(), ByteArrayInputStream(body)) {}
        } else {
            Download(declaredLength ?: apkBody.size.toLong(), ByteArrayInputStream(apkBody)) {}
        }
    }

    private fun checker(current: String = "1.5.19", base: String = "http://192.168.1.10:3000", max: Long = 10_000) =
        UpdateChecker(base, current, dir, downloader, max)

    @Before
    fun setUp() {
        dir = File.createTempFile("updates", "").also { it.delete(); it.mkdirs() }
    }

    @After
    fun tearDown() {
        dir.deleteRecursively()
    }

    @Test
    fun newerServerVersionIsOffered() {
        infoJson = info("1.5.20")
        val found = checker().check()
        assertNotNull(found)
        assertEquals("1.5.20", found!!.version)
        assertEquals(apk.size.toLong(), found.size)
        assertEquals(listOf("http://192.168.1.10:3000/api/client-app/android"), opened)
    }

    @Test
    fun sameOrOlderServerVersionIsNothing() {
        infoJson = info("1.5.19")
        assertNull(checker().check())
        infoJson = info("1.4.0")
        assertNull(checker().check())
    }

    @Test
    fun serverWithoutAndroidAppExplainsInThai() {
        infoJson = null // the fake answers HTTP 404
        try {
            checker().check()
            fail("expected UpdateException")
        } catch (e: UpdateException) {
            assertEquals(UpdateChecker.MISSING_TH, e.message)
        }
    }

    @Test
    fun malformedInfoIsRejected() {
        for (bad in listOf("not json", """{"version":"1.5.20"}""", info("1.5.20", sha = "zz"), info("1.5.20", size = 0), info("1.5.20", size = 20_000), """{"version":"x","sha256":"${sha(apk)}","size":5}""")) {
            infoJson = bad
            try {
                checker().check()
                fail("expected UpdateException for $bad")
            } catch (_: UpdateException) {
            }
        }
    }

    @Test
    fun downloadVerifiesAndKeepsOnlyTheNewApk() {
        File(dir, "Purim-POS-1.5.0.apk").writeBytes(byteArrayOf(1))
        File(dir, "old.part").writeBytes(byteArrayOf(2))
        infoJson = info()
        val c = checker()
        val file = c.download(c.check()!!)
        assertArrayEquals(apk, file.readBytes())
        assertEquals(listOf(file.name), dir.list()!!.toList())
        assertEquals("http://192.168.1.10:3000/api/client-app/android/file", opened.last())
    }

    @Test
    fun shaMismatchDeletesTheFileAndNeverReturns() {
        infoJson = info(sha = sha(byteArrayOf(9)))
        val c = checker()
        try {
            c.download(c.check()!!)
            fail("expected UpdateException")
        } catch (e: UpdateException) {
            assertEquals(UpdateChecker.CORRUPT_TH, e.message)
        }
        assertEquals(emptyList<String>(), dir.list()!!.toList())
    }

    @Test
    fun bodyLongerThanAnnouncedIsCutOff() {
        infoJson = info()
        apkBody = apk + ByteArray(500)
        declaredLength = -1
        val c = checker()
        try {
            c.download(c.check()!!)
            fail("expected UpdateException")
        } catch (_: UpdateException) {
        }
        assertEquals(emptyList<String>(), dir.list()!!.toList())
    }

    @Test
    fun shortBodyAndLengthHeaderMismatchFail() {
        infoJson = info()
        apkBody = apk.copyOf(1000)
        declaredLength = -1
        val c = checker()
        try {
            c.download(c.check()!!)
            fail("expected UpdateException")
        } catch (_: UpdateException) {
        }
        apkBody = apk
        declaredLength = 5
        try {
            c.download(c.check()!!)
            fail("expected UpdateException")
        } catch (_: UpdateException) {
        }
        assertEquals(emptyList<String>(), dir.list()!!.toList())
    }

    @Test
    fun sizeCapIsEnforcedBeforeDownloading() {
        infoJson = info(size = 20_000)
        try {
            checker(max = 10_000).check()
            fail("expected UpdateException")
        } catch (_: UpdateException) {
        }
        assertEquals(1, opened.size) // info only, no file request
    }

    @Test
    fun networkFailureIsAThaiMessageNotACrash() {
        failWith = "connect timed out"
        try {
            checker().check()
            fail("expected UpdateException")
        } catch (e: UpdateException) {
            assertTrue(e.message!!.startsWith(UpdateChecker.UNREACHABLE_TH))
        }
    }

    @Test
    fun cleartextOutsideTheLanIsRefused() {
        val c = checker(base = "http://example.com")
        try {
            c.check()
            fail("expected UpdateException")
        } catch (_: UpdateException) {
        }
        assertEquals(emptyList<String>(), opened)
    }

    @Test
    fun cleanOldRemovesApksAndPartialFiles() {
        File(dir, "a.apk").writeBytes(byteArrayOf(1))
        File(dir, "b.apk.part").writeBytes(byteArrayOf(1))
        checker().cleanOld()
        assertFalse(dir.listFiles()!!.isNotEmpty())
    }
}
