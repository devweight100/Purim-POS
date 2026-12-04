package com.purim.pos.display

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Presentation
import android.content.Context
import android.hardware.display.DisplayManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Display
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.purim.pos.ServerConfig
import com.purim.pos.bridge.OriginRule
import java.io.ByteArrayInputStream
import org.json.JSONObject

/**
 * The customer screen: `<server>/customer-display` full screen on a presentation display.
 *
 * Bridge: only `window.electronAPI.customerDisplay.send` (assets/customer-shim.js), on the server origin and main
 * frame only ([OriginRule]); there is no PurimNative and nothing for print / drawer / config / update. Snapshots
 * come in as `window.postMessage({type:'purim-display', snapshot})`.
 *
 * Window: not focusable, so the cashier activity keeps keyboard / scanner / IME focus; the page is touch only (the
 * keypad). Autoplay muted ad videos, no zoom, no selection or long-press menu, screen kept on, system bars hidden.
 */
class CustomerPresentation(
    outer: Context,
    display: Display,
    private val pageUrl: String,
    private val rules: Set<String>,
    private val relay: DisplayRelay,
    private val cache: MediaCache,
    private val onRendererGone: () -> Unit,
    private val log: (String) -> Unit,
) : Presentation(outer, display) {
    private var webView: WebView? = null
    private val sink: (String) -> Unit = { json -> deliverSnapshot(json) }

    @Volatile
    private var currentUrl: String? = null

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window?.addFlags(
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
        )
        // the Presentation's own context: the WebView must belong to the secondary display
        val view = WebView(context)
        webView = view
        view.isFocusable = false
        view.isFocusableInTouchMode = false
        view.isLongClickable = false
        view.isHapticFeedbackEnabled = false
        view.setOnLongClickListener { true } // no text selection / context menu
        view.overScrollMode = android.view.View.OVER_SCROLL_NEVER
        view.isVerticalScrollBarEnabled = false
        view.isHorizontalScrollBarEnabled = false
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false // muted ad videos autoplay
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            setSupportMultipleWindows(false)
        }
        setContentView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        hideSystemUi()

        val shim = context.assets.open(SHIM_ASSET).bufferedReader(Charsets.UTF_8).use { it.readText() }
        installBridge(view)
        val fallbackShim = if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(view, shim, rules)
            null
        } else {
            shim
        }
        view.webViewClient = CustomerClient(fallbackShim)
        currentUrl = pageUrl
        relay.customerSink = sink
        view.loadUrl(pageUrl)
    }

    /** Events from the page: `addWebMessageListener` (frame origin + main-frame checked by WebView), else a guarded JS interface. */
    @SuppressLint("RequiresFeature", "JavascriptInterface")
    private fun installBridge(view: WebView) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(view, MESSAGE_OBJECT, rules) { _, message, sourceOrigin, isMainFrame, _ ->
                if (!isMainFrame || !OriginRule.matches(rules, sourceOrigin.toString())) return@addWebMessageListener
                if (message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
                message.data?.let { relay.fromCustomer(it) }
            }
        } else {
            log("display: WEB_MESSAGE_LISTENER unsupported, customer events use a guarded JS interface")
            view.addJavascriptInterface(object {
                @JavascriptInterface
                fun send(json: String?) {
                    if (json != null && OriginRule.matches(rules, currentUrl)) relay.fromCustomer(json)
                }
            }, LEGACY_OBJECT)
        }
    }

    /** Main thread (the relay's poster). */
    private fun deliverSnapshot(json: String) {
        val view = webView ?: return
        if (!OriginRule.matches(rules, view.url ?: currentUrl)) return
        val js = "window.postMessage({type:'purim-display',snapshot:JSON.parse(" + JSONObject.quote(json) + ")},location.origin)"
        view.evaluateJavascript(js, null)
    }

    private fun hideSystemUi() {
        val w = window ?: return
        WindowCompat.setDecorFitsSystemWindows(w, false)
        WindowInsetsControllerCompat(w, w.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    /** Dialog.onStop runs on every dismiss: the WebView never outlives the presentation. */
    override fun onStop() {
        if (relay.customerSink === sink) relay.customerSink = null
        webView?.apply {
            stopLoading()
            (parent as? ViewGroup)?.removeView(this)
            removeJavascriptInterface(LEGACY_OBJECT)
            destroy()
        }
        webView = null
        super.onStop()
    }

    private inner class CustomerClient(private val fallbackShim: String?) : WebViewClient() {
        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
            currentUrl = url
            if (fallbackShim != null && OriginRule.matches(rules, url)) view.evaluateJavascript(fallbackShim, null)
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            currentUrl = url
        }

        /** Fallback for a missed `hello` (script injected late on old WebViews): show the current state anyway. */
        override fun onPageFinished(view: WebView, url: String?) {
            if (OriginRule.matches(rules, url)) relay.replayLast()
        }

        /** The customer screen never leaves the server origin (nobody can type a URL there, but links are refused too). */
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
            if (request.isForMainFrame) !OriginRule.matches(rules, request.url.toString()) else
                OriginRule.originOf(request.url.toString()) != null && !OriginRule.matches(rules, request.url.toString())

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url.toString()
            if (!ServerConfig.isCleartextAllowed(url)) {
                return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }
            if (request.method != "GET") return null
            val file = cache.cachedFile(url)
            if (file == null) {
                cache.ensureDownload(url) // no-op unless this is an ad file on the server origin
                return null // pass through: playback does not wait for the download
            }
            return try {
                cachedResponse(file, request.requestHeaders["Range"])
            } catch (e: Exception) {
                log("media: cached file unreadable (${e.javaClass.simpleName}), passing through")
                null
            }
        }

        /** The page reloads itself after a renderer crash; the host re-creates the presentation. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            log("customer renderer gone (crash=${detail.didCrash()}), recreating")
            Handler(Looper.getMainLooper()).post(onRendererGone)
            return true
        }
    }

    companion object {
        private const val SHIM_ASSET = "customer-shim.js"
        private const val MESSAGE_OBJECT = "PurimCustomerMsg"
        private const val LEGACY_OBJECT = "PurimCustomer"

        /**
         * A cached ad file as a WebView response: the whole file from offset 0, status / Content-Range per the
         * request's Range ([CachedRange]: 200, 206 or 416), never a Content-Length.
         */
        internal fun cachedResponse(file: java.io.File, rangeHeader: String?): WebResourceResponse? {
            val mime = MediaCache.mimeOf(file) ?: return null // unknown content: let the network answer
            val size = file.length()
            val answer = CachedRange.answer(rangeHeader, size)
            // Always the whole file from offset 0, no Content-Length: WebView skips to the range start itself and
            // derives the length from available() (see CachedRange); only the status and Content-Range are ours.
            val body = if (answer.status == 416) ByteArrayInputStream(ByteArray(0)) else file.inputStream()
            return WebResourceResponse(mime, null, answer.status, answer.reason, answer.headers, body)
        }
    }
}

/**
 * Owns the customer screen for one cashier [Activity]: shows a [CustomerPresentation] on the first presentation
 * display while the activity is started, follows hot-plug, and reports availability changes.
 * All methods run on the main thread; [available] may be read from any thread.
 */
class CustomerDisplayHost(
    private val activity: Activity,
    private val pageUrl: String,
    private val rules: Set<String>,
    private val relay: DisplayRelay,
    private val cache: MediaCache,
    private val onAvailabilityChanged: () -> Unit,
    private val log: (String) -> Unit,
) {
    private val manager = activity.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
    private val handler = Handler(Looper.getMainLooper())
    private var presentation: CustomerPresentation? = null
    private var listening = false
    private val delayedRefresh = Runnable { refresh() }
    private val backoff get() = SHARED_BACKOFF

    @Volatile
    private var shown = false

    fun available(): Boolean = shown

    private val listener = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = refreshWhenAllowed()
        override fun onDisplayRemoved(displayId: Int) = refreshWhenAllowed()
        override fun onDisplayChanged(displayId: Int) {
            if (presentation == null || displayId == presentation?.display?.displayId) refreshWhenAllowed()
        }
    }

    /** Activity onResume: listen for hot-plug and show the presentation if a display exists. */
    fun start() {
        if (!listening) {
            manager.registerDisplayListener(listener, handler)
            listening = true
        }
        refreshWhenAllowed()
    }

    /** Activity onStop / onDestroy: dismiss (destroys the customer WebView) and stop listening. */
    fun stop() {
        handler.removeCallbacks(delayedRefresh)
        if (listening) {
            manager.unregisterDisplayListener(listener)
            listening = false
        }
        dismiss()
    }

    /**
     * Re-creates the presentation after a renderer crash, delayed with a growing backoff (2 s doubling to 60 s,
     * reset after a quiet minute) so a page that crashes its renderer on load cannot loop.
     */
    fun recreate() {
        dismiss()
        val delay = backoff.nextDelay()
        log("display: customer screen restarts in $delay ms")
        handler.removeCallbacks(delayedRefresh)
        handler.postDelayed(delayedRefresh, delay)
    }

    /** [refresh] now, or once a still-running crash backoff (process-wide) has elapsed. */
    private fun refreshWhenAllowed() {
        val wait = backoff.remaining()
        if (wait <= 0L) {
            handler.removeCallbacks(delayedRefresh)
            refresh()
        } else {
            handler.removeCallbacks(delayedRefresh)
            handler.postDelayed(delayedRefresh, wait)
        }
    }

    private fun refresh() {
        if (!listening || activity.isFinishing || activity.isDestroyed) return
        val target = manager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)
            .firstOrNull { it.displayId != Display.DEFAULT_DISPLAY && it.state != Display.STATE_OFF }
        val current = presentation
        if (current != null && target != null && current.display.displayId == target.displayId && current.isShowing) return
        if (current != null) dismiss()
        if (target != null) show(target)
        setShown(presentation != null)
    }

    private fun show(display: Display) {
        try {
            val p = CustomerPresentation(activity, display, pageUrl, rules, relay, cache, { recreate() }, log)
            p.setOnDismissListener {
                if (presentation === p) {
                    presentation = null
                    setShown(false)
                }
            }
            p.show()
            presentation = p
        } catch (e: Exception) { // e.g. the display vanished between the query and show()
            log("display: customer screen could not be shown (${e.javaClass.simpleName})")
            presentation = null
        }
    }

    private fun dismiss() {
        val p = presentation ?: return
        presentation = null
        try {
            p.dismiss()
        } catch (e: Exception) {
            Log.w("PurimPOS", "customer presentation dismiss failed: ${e.javaClass.simpleName}")
        }
        setShown(false)
    }

    private fun setShown(value: Boolean) {
        if (shown == value) return
        shown = value
        onAvailabilityChanged()
    }
}

/** Process-wide: a customer renderer crash also recreates MainActivity (shared renderer), which must not reset it. */
private val SHARED_BACKOFF = RestartBackoff(now = { android.os.SystemClock.elapsedRealtime() })
