package com.purim.pos.bridge

import android.content.Context

/**
 * The document-start script (assets/bridge-shim.js) that turns `PurimNative` into `window.electronAPI`.
 *
 * Injection (MainActivity): `WebViewCompat.addDocumentStartJavaScript(webView, script, OriginRule.forServer(base))`
 * when `WebViewFeature.DOCUMENT_START_SCRIPT` is supported, so it runs before any page script and only on the
 * server origin. On an older WebView without that feature the fallback evaluates the same script from
 * `onPageStarted` - only when the URL's origin matches - which can run after the page's first scripts; the web app
 * reads `window.electronAPI` lazily, and the shim is idempotent.
 */
object BridgeScript {
    const val ASSET = "bridge-shim.js"

    fun load(context: Context): String =
        context.assets.open(ASSET).bufferedReader(Charsets.UTF_8).use { it.readText() }
}
