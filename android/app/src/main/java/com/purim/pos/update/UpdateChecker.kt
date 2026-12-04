package com.purim.pos.update

import com.purim.pos.ServerConfig
import com.purim.pos.display.Downloader
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import org.json.JSONObject

/** A failed check or download; [message] is Thai and safe to show the cashier. */
class UpdateException(message: String) : Exception(message)

/** What `GET /api/client-app/android` announces (backend client-app.controller.ts). */
data class UpdateInfo(val version: String, val sha256: String, val size: Long)

/**
 * Update from the shop server only (pure Kotlin; the HTTP client is a [Downloader] so tests need no network):
 * [check] asks `<server>/api/client-app/android`, [download] fetches `<server>/api/client-app/android/file` into
 * [dir] (the app's private cache dir, never external storage) and returns it only when its size and sha256 equal what
 * the info endpoint announced. Anything else is deleted. The APK is never fetched from another origin: the URL is
 * always [base] plus a fixed path, and [HttpDownloader][com.purim.pos.display.HttpDownloader] follows no redirects.
 */
class UpdateChecker(
    private val base: String,
    private val currentVersion: String,
    private val dir: File,
    private val downloader: Downloader,
    private val maxBytes: Long = MAX_APK_BYTES,
) {
    /** The announced update, or null when this app is already up to date. */
    @Throws(UpdateException::class)
    fun check(): UpdateInfo? {
        val info = latest()
        return if (VersionCompare.isNewer(info.version, currentVersion)) info else null
    }

    /** What the server currently offers, newer or not. */
    @Throws(UpdateException::class)
    fun latest(): UpdateInfo {
        val body = try {
            readBounded(INFO_URL, MAX_INFO_BYTES)
        } catch (e: IOException) {
            if (e.message?.contains("HTTP 404") == true) throw UpdateException(MISSING_TH)
            throw UpdateException("$UNREACHABLE_TH (${e.message ?: e.javaClass.simpleName})")
        }
        val json = try {
            JSONObject(String(body, Charsets.UTF_8))
        } catch (_: Exception) {
            throw UpdateException(BAD_INFO_TH)
        }
        val version = json.optString("version")
        val sha = json.optString("sha256").lowercase()
        val size = json.optLong("size", 0)
        if (!VERSION_RE.matches(version) || !SHA_RE.matches(sha) || size <= 0) throw UpdateException(BAD_INFO_TH)
        if (size > maxBytes) throw UpdateException(TOO_BIG_TH)
        return UpdateInfo(version, sha, size)
    }

    /** Downloads and verifies [info]'s APK; older APKs in [dir] are deleted first. */
    @Throws(UpdateException::class)
    fun download(info: UpdateInfo): File {
        cleanOld()
        if (info.size <= 0 || info.size > maxBytes) throw UpdateException(TOO_BIG_TH)
        dir.mkdirs()
        val part = File(dir, "$APK_NAME.part")
        val target = File(dir, APK_NAME)
        try {
            val dl = open(FILE_URL)
            dl.use {
                if (it.contentLength != -1L && it.contentLength != info.size) throw UpdateException(CORRUPT_TH)
                val digest = MessageDigest.getInstance("SHA-256")
                var total = 0L
                part.outputStream().use { out ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val n = it.stream.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > info.size) throw UpdateException(CORRUPT_TH) // longer than announced
                        digest.update(buf, 0, n)
                        out.write(buf, 0, n)
                    }
                }
                val hex = digest.digest().joinToString("") { b -> "%02x".format(b) }
                if (total != info.size || hex != info.sha256) throw UpdateException(CORRUPT_TH)
            }
            if (!part.renameTo(target)) throw UpdateException(CORRUPT_TH)
            return target
        } catch (e: UpdateException) {
            part.delete()
            throw e
        } catch (e: Exception) {
            part.delete()
            throw UpdateException("$UNREACHABLE_TH (${e.message ?: e.javaClass.simpleName})")
        }
    }

    /** Deletes every earlier APK and partial download in [dir]. */
    fun cleanOld() {
        dir.listFiles()?.forEach { if (it.isFile && (it.name.endsWith(".apk") || it.name.endsWith(".part"))) it.delete() }
    }

    private val INFO_URL get() = base.trimEnd('/') + "/api/client-app/android"
    private val FILE_URL get() = base.trimEnd('/') + "/api/client-app/android/file"

    private fun open(url: String) = if (ServerConfig.isCleartextAllowed(url)) downloader.open(url) else throw UpdateException(CLEARTEXT_TH)

    private fun readBounded(url: String, limit: Int): ByteArray = open(url).use {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(2048)
        while (true) {
            val n = it.stream.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            if (out.size() > limit) throw UpdateException(BAD_INFO_TH)
        }
        out.toByteArray()
    }

    companion object {
        const val APK_NAME = "Purim-POS-update.apk"
        const val MAX_APK_BYTES = 200L * 1024 * 1024
        private const val MAX_INFO_BYTES = 16 * 1024
        private val VERSION_RE = Regex("^\\d{1,4}\\.\\d{1,4}\\.\\d{1,4}$")
        private val SHA_RE = Regex("^[0-9a-f]{64}$")

        const val MISSING_TH = "ยังไม่มีแอป Android บนเครื่องแม่"
        const val UNREACHABLE_TH = "เชื่อมต่อเครื่องแม่ไม่ได้"
        const val BAD_INFO_TH = "ข้อมูลเวอร์ชันจากเครื่องแม่ไม่ถูกต้อง"
        const val TOO_BIG_TH = "ไฟล์อัปเดตมีขนาดไม่ถูกต้อง"
        const val CORRUPT_TH = "ไฟล์อัปเดตไม่ครบหรือไม่ตรงกับที่เครื่องแม่แจ้ง จึงไม่ติดตั้ง"
        const val CLEARTEXT_TH = "ที่อยู่เครื่องแม่นอกวงแลนต้องใช้ https"
    }
}
