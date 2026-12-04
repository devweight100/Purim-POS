package com.purim.pos.display

import com.purim.pos.bridge.OriginRule
import java.io.Closeable
import java.io.File
import java.io.FilterInputStream
import java.io.InputStream
import java.io.RandomAccessFile
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.Executor
import org.json.JSONObject

/** An open HTTP body: declared length (-1 unknown), the stream, and how to release the connection. */
class Download(val contentLength: Long, val stream: InputStream, private val onClose: () -> Unit) : Closeable {
    override fun close() {
        try {
            stream.close()
        } finally {
            onClose()
        }
    }
}

/** Opens a GET of [url]; throws on any failure or non-200. */
fun interface Downloader {
    fun open(url: String): Download
}

/**
 * Local copies of the customer-display ad files, so video seeks and repeats do not hit the shop server.
 *
 * Files live in [dir] named by their hash `h`, the first 16 hex chars of the file's sha256 (backend
 * customer-display.service.ts `?h=`); the name is only ever built from a validated hash. Download: only from the
 * server origin ([rules]), at most [maxBytes], written to `<h>.part` and renamed once the sha256 prefix matches.
 * Until a file is cached the WebView request passes through to the network (the caller returns null), so playback
 * never waits for the download. Pure Kotlin except the real [Downloader] ([HttpDownloader]).
 */
class MediaCache(
    private val dir: File,
    private val rules: Set<String>,
    private val downloader: Downloader,
    /** Runs downloads and prunes off the WebView IO thread. */
    private val executor: Executor,
    private val log: (String) -> Unit,
    private val maxBytes: Long = MAX_FILE_BYTES,
) {
    private val inFlight = HashSet<String>()

    init {
        dir.mkdirs()
        dir.listFiles()?.forEach { if (it.name.endsWith(PART_SUFFIX)) it.delete() } // a killed download
    }

    /** The cached file for a media-file [url] on the server origin, or null. */
    fun cachedFile(url: String): File? {
        val h = hashIfAllowed(url) ?: return null
        return File(dir, h).takeIf { it.isFile }
    }

    /** Downloads [url] in the background unless cached or already running (nothing for another origin / bad hash). */
    fun ensureDownload(url: String) {
        val h = hashIfAllowed(url) ?: return
        if (File(dir, h).isFile) return
        synchronized(inFlight) { if (!inFlight.add(h)) return }
        executor.execute {
            try {
                download(url, h)
            } catch (e: Exception) {
                log("media: download failed (${e.javaClass.simpleName})")
            } finally {
                synchronized(inFlight) { inFlight.remove(h) }
            }
        }
    }

    /** Deletes cached files whose hash is not in [keep]; files that are not cache entries are left alone. */
    fun prune(keep: Set<String>) {
        val running = synchronized(inFlight) { inFlight.toSet() }
        dir.listFiles()?.forEach { f ->
            if (HASH_RE.matches(f.name) && f.name !in keep && f.name !in running) {
                if (f.delete()) log("media: pruned ${f.name}")
            }
        }
    }

    /** Prunes on the executor (the file listing and deletes stay off the calling thread). */
    fun pruneAsync(keep: Set<String>) = executor.execute { prune(keep) }

    private fun hashIfAllowed(url: String): String? {
        if (!OriginRule.matches(rules, url)) return null
        return hashFromUrl(url)
    }

    private fun download(url: String, h: String) {
        val part = File(dir, h + PART_SUFFIX)
        try {
            downloader.open(url).use { d ->
                if (d.contentLength > maxBytes) {
                    log("media: $h is ${d.contentLength} bytes, over the cap; not cached")
                    return
                }
                val digest = MessageDigest.getInstance("SHA-256")
                var total = 0L
                part.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = d.stream.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > maxBytes) {
                            log("media: $h grew past the cap; not cached")
                            return
                        }
                        digest.update(buf, 0, n)
                        out.write(buf, 0, n)
                    }
                }
                val actual = digest.digest().joinToString("") { "%02x".format(it) }.take(HASH_LENGTH)
                if (actual != h) {
                    log("media: $h content hash mismatch; not cached")
                    return
                }
                if (!part.renameTo(File(dir, h))) log("media: $h could not be moved into place")
            }
        } finally {
            if (part.exists()) part.delete()
        }
    }

    companion object {
        /** Above the backend's 100 MB upload limit. */
        const val MAX_FILE_BYTES = 200L * 1024 * 1024
        const val HASH_LENGTH = 16
        private const val PART_SUFFIX = ".part"
        private val HASH_RE = Regex("^[0-9a-f]{16}$")
        private val PATH_RE = Regex("^/api/customer-display/media/[A-Za-z0-9_-]+/file$")

        /** `h` of `/api/customer-display/media/<id>/file?h=<16 hex>` (absolute or relative url), else null. */
        fun hashFromUrl(url: String): String? {
            val uri = try {
                URI(url.trim())
            } catch (_: Exception) {
                return null
            }
            if (uri.rawPath == null || !PATH_RE.matches(uri.rawPath)) return null
            val query = uri.rawQuery ?: return null
            val h = query.split('&').firstOrNull { it.startsWith("h=") }?.substring(2) ?: return null
            return h.takeIf { HASH_RE.matches(it) }
        }

        /** Hashes of `ads.items[].url` in a snapshot; null when the JSON is unusable (never prune on that). */
        fun hashesFromSnapshot(json: String): Set<String>? {
            val items = try {
                JSONObject(json).optJSONObject("ads")?.optJSONArray("items")
            } catch (_: Exception) {
                null
            } ?: return null
            val out = HashSet<String>()
            for (i in 0 until items.length()) {
                items.optJSONObject(i)?.optString("url")?.let { hashFromUrl(it) }?.let { out += it }
            }
            return out
        }

        /** Content type from the file's first bytes (cached files have no extension), or null. */
        fun mimeOf(file: File): String? {
            val head = ByteArray(12)
            val n = file.inputStream().use { it.read(head) }
            if (n < 12) return null
            fun b(i: Int) = head[i].toInt() and 0xFF
            fun ascii(from: Int, s: String) = s.indices.all { b(from + it) == s[it].code }
            return when {
                b(0) == 0x89 && ascii(1, "PNG") -> "image/png"
                b(0) == 0xFF && b(1) == 0xD8 && b(2) == 0xFF -> "image/jpeg"
                ascii(0, "RIFF") && ascii(8, "WEBP") -> "image/webp"
                ascii(4, "ftyp") -> "video/mp4"
                else -> null
            }
        }
    }
}

/**
 * HTTP byte ranges for serving a cached file to a `<video>` element (seeking needs 206). Only a single
 * `bytes=a-b` / `a-` / `-n` range is honoured; multi-range or malformed headers get the whole file (RFC 9110 allows
 * ignoring Range).
 */
object ByteRange {
    private val RE = Regex("^bytes=([0-9]*)-([0-9]*)$")

    /** The inclusive range to serve of a [size]-byte file, or null for "serve it all" (also when unsatisfiable). */
    fun parse(header: String?, size: Long): LongRange? {
        val m = RE.matchEntire(header?.trim() ?: return null) ?: return null
        val first = m.groupValues[1]
        val last = m.groupValues[2]
        if (size <= 0 || (first.isEmpty() && last.isEmpty())) return null
        val start: Long
        val end: Long
        if (first.isEmpty()) {
            val suffix = last.toLongOrNull() ?: return null
            if (suffix == 0L) return null
            start = maxOf(0L, size - suffix)
            end = size - 1
        } else {
            start = first.toLongOrNull() ?: return null
            end = if (last.isEmpty()) size - 1 else minOf(last.toLongOrNull() ?: return null, size - 1)
        }
        return if (start in 0..end) start..end else null
    }

    /** True when the header is a single well-formed range that starts past the end or is inverted (answer 416). */
    fun isUnsatisfiable(header: String?, size: Long): Boolean {
        val m = RE.matchEntire(header?.trim() ?: return false) ?: return false
        val first = m.groupValues[1].toLongOrNull() ?: return false
        val last = m.groupValues[2].toLongOrNull()
        return first >= size || (last != null && last < first)
    }

    /** A stream of exactly [range] of [file]; closing it closes the file. */
    fun open(file: File, range: LongRange): InputStream {
        val raf = RandomAccessFile(file, "r")
        raf.seek(range.first)
        var left = range.last - range.first + 1
        return object : FilterInputStream(null) {
            override fun read(): Int {
                if (left <= 0) return -1
                val v = raf.read()
                if (v >= 0) left--
                return v
            }

            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (left <= 0) return -1
                val n = raf.read(b, off, minOf(len.toLong(), left).toInt())
                if (n > 0) left -= n
                return n
            }

            override fun available(): Int = minOf(left, Int.MAX_VALUE.toLong()).toInt()
            override fun close() = raf.close()
        }
    }
}
