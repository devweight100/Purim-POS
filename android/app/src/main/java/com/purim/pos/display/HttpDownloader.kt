package com.purim.pos.display

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** [Downloader] over HttpURLConnection: plain GET, no redirects (the shop server serves the file itself). */
class HttpDownloader : Downloader {
    override fun open(url: String): Download {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.instanceFollowRedirects = false
        conn.connectTimeout = 10_000
        conn.readTimeout = 30_000
        try {
            if (conn.responseCode != 200) throw IOException("HTTP ${conn.responseCode}")
            return Download(conn.contentLengthLong, conn.inputStream) { conn.disconnect() }
        } catch (e: Exception) {
            conn.disconnect()
            throw e
        }
    }
}
