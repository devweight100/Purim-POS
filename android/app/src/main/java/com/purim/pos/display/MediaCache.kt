package com.purim.pos.display

import com.purim.pos.bridge.OriginRule
import java.io.Closeable
import java.io.File
import java.io.InputStream
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.Executor
import java.util.concurrent.RejectedExecutionException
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
    /** Cap on all cached files together; a download that would pass it is skipped. */
    private val maxTotalBytes: Long = Long.MAX_VALUE,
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
        try {
            executor.execute {
                try {
                    download(url, h)
                } catch (e: Exception) {
                    log("media: download failed (${e.javaClass.simpleName})")
                } finally {
                    synchronized(inFlight) { inFlight.remove(h) }
                }
            }
        } catch (_: RejectedExecutionException) { // shut down with the activity
            synchronized(inFlight) { inFlight.remove(h) }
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

    private fun cachedBytes(): Long = dir.listFiles()?.filter { HASH_RE.matches(it.name) }?.sumOf { it.length() } ?: 0L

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
                val used = cachedBytes()
                if (used + maxOf(d.contentLength, 0L) > maxTotalBytes) {
                    log("media: $h would pass the cache size cap; not cached")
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
                        if (total > maxBytes || used + total > maxTotalBytes) {
                            log("media: $h grew past a size cap; not cached")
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

/** Status line and headers of the answer for a cached file. */
class CachedAnswer(val status: Int, val reason: String, val headers: Map<String, String>)

/**
 * What to answer a request for a cached ad file, given its `Range` header. The body is always the whole file as a
 * plain stream from offset 0 (WebView skips to the start itself, reading `available()` as the full size) and no
 * Content-Length is set (WebView derives it; ours would be appended as a conflicting duplicate). Only the status and
 * Content-Range are decided here, with Chromium's bounds clamp (android_stream_reader_url_loader.cc ComputeBounds):
 * - no Range, multi-range, malformed, or `bytes=0-`: 200, `Accept-Ranges: bytes`
 * - one satisfiable range (`a-`, `a-b`, `-n`): 206 + `Content-Range: bytes start-end/size`, end clamped to size-1,
 *   suffix start = max(0, size-n)
 * - unsatisfiable (start past the end, inverted, `-0`, empty file): 416 + `Content-Range` with an unsatisfied-range value
 */
object CachedRange {
    private val RE = Regex("^bytes=([0-9]*)-([0-9]*)$")

    fun answer(header: String?, size: Long): CachedAnswer {
        val ok = mapOf("Accept-Ranges" to "bytes")
        val m = RE.matchEntire(header?.trim() ?: return CachedAnswer(200, "OK", ok)) ?: return CachedAnswer(200, "OK", ok)
        val firstText = m.groupValues[1]
        val lastText = m.groupValues[2]
        if (firstText.isEmpty() && lastText.isEmpty()) return CachedAnswer(200, "OK", ok)
        val start: Long
        val end: Long
        if (firstText.isEmpty()) {
            val n = lastText.toLongOrNull() ?: return CachedAnswer(200, "OK", ok)
            if (n == 0L || size == 0L) return unsatisfiable(size)
            start = maxOf(0L, size - n)
            end = size - 1
        } else {
            start = firstText.toLongOrNull() ?: return CachedAnswer(200, "OK", ok)
            val last = if (lastText.isEmpty()) null else lastText.toLongOrNull() ?: return CachedAnswer(200, "OK", ok)
            if (start >= size || (last != null && last < start)) return unsatisfiable(size)
            if (start == 0L && last == null) return CachedAnswer(200, "OK", ok)
            end = if (last == null) size - 1 else minOf(last, size - 1)
        }
        return CachedAnswer(206, "Partial Content", ok + ("Content-Range" to "bytes $start-$end/$size"))
    }

    private fun unsatisfiable(size: Long) =
        CachedAnswer(416, "Range Not Satisfiable", mapOf("Accept-Ranges" to "bytes", "Content-Range" to "bytes */$size"))
}

/**
 * Decides when the media cache is pruned. A snapshot's ad hashes are extracted on [executor] (never on the caller's
 * thread; snapshots arrive up to 20 per second and only the newest is parsed). Pruning waits until the keep-set has
 * been the same for [stableMs], skips a set equal to the last pruned one, and never prunes on an empty set: the
 * startup snapshot carries `ads.items = []` before the playlist is fetched, which must not wipe the cache.
 * (Consequence: removing every ad leaves the old files until another set is published or the app data is cleared.)
 */
class PrunePlanner(
    private val executor: Executor,
    /** Runs the task after the delay (any thread). */
    private val schedule: (delayMs: Long, task: () -> Unit) -> Unit,
    private val prune: (Set<String>) -> Unit,
    private val stableMs: Long = STABLE_MS,
) {
    private val latest = java.util.concurrent.atomic.AtomicReference<String?>(null)
    private val queued = java.util.concurrent.atomic.AtomicBoolean(false)
    private var pending: Set<String>? = null
    private var lastPruned: Set<String>? = null
    private var generation = 0

    fun onSnapshot(json: String) {
        latest.set(json)
        if (!queued.compareAndSet(false, true)) return
        try {
            executor.execute {
                queued.set(false)
                val j = latest.getAndSet(null) ?: return@execute
                MediaCache.hashesFromSnapshot(j)?.let { offer(it) }
            }
        } catch (_: RejectedExecutionException) {
            queued.set(false)
        }
    }

    internal fun offer(keep: Set<String>) {
        val gen: Int
        synchronized(this) {
            if (keep.isEmpty()) return
            if (keep == lastPruned) {
                pending = null
                generation++
                return
            }
            if (keep == pending) return
            pending = keep
            gen = ++generation
        }
        try {
            schedule(stableMs) {
                try {
                    executor.execute { fire(gen) }
                } catch (_: RejectedExecutionException) {
                }
            }
        } catch (_: RejectedExecutionException) {
        }
    }

    private fun fire(gen: Int) {
        val keep = synchronized(this) {
            if (gen != generation) return
            pending?.also { lastPruned = it; pending = null }
        } ?: return
        prune(keep)
    }

    companion object {
        const val STABLE_MS = 60_000L
    }
}

/** Delay before re-creating (one process-wide instance: a renderer crash also recreates the cashier activity) the customer screen after its renderer died: doubles per crash, resets after a quiet minute. */
class RestartBackoff(
    private val now: () -> Long,
    private val initialMs: Long = 2_000,
    private val maxMs: Long = 60_000,
    private val stableMs: Long = 60_000,
) {
    private var next = initialMs
    private var last = Long.MIN_VALUE
    private var notBefore = Long.MIN_VALUE

    @Synchronized
    fun nextDelay(): Long {
        val t = now()
        if (last != Long.MIN_VALUE && t - last >= stableMs) next = initialMs
        last = t
        return next.also {
            next = minOf(next * 2, maxMs)
            notBefore = t + it
        }
    }

    /** Milliseconds of the last [nextDelay] still to wait (0 when none is running). */
    @Synchronized
    fun remaining(): Long = if (notBefore == Long.MIN_VALUE) 0L else maxOf(0L, notBefore - now())
}
