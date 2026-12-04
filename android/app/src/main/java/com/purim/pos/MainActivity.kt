package com.purim.pos

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.util.DisplayMetrics
import android.util.Log
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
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
import com.purim.pos.bridge.BridgeDispatcher
import com.purim.pos.bridge.BridgeScript
import com.purim.pos.bridge.OriginRule
import com.purim.pos.bridge.PosBridge
import com.purim.pos.update.AppUpdater
import com.purim.pos.print.A4DialogPrinter
import com.purim.pos.print.PrinterProvider
import com.purim.pos.print.PrintService
import com.purim.pos.print.SlipRenderer
import com.purim.pos.display.CustomerDisplayHost
import com.purim.pos.display.DisplayRelay
import com.purim.pos.display.HttpDownloader
import com.purim.pos.display.MediaCache
import com.purim.pos.display.PrunePlanner
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import org.json.JSONObject
import java.io.ByteArrayInputStream
import android.os.Handler
import android.os.Looper

/**
 * Cashier screen: the shop server's web app full screen (landscape, immersive, screen kept on), with
 * `window.electronAPI` injected on the server origin only. Mirrors desktop/main.js: stored server -> `<server>/start`;
 * no server or the start page fails to load -> [SetupActivity].
 */
class MainActivity : Activity() {
    private var webView: WebView? = null
    private var printService: PrintService? = null
    private var displayHost: CustomerDisplayHost? = null
    private var mediaExecutor: ExecutorService? = null
    private var updater: AppUpdater? = null
    private lateinit var rules: Set<String>
    private val settingsHandler = Handler(Looper.getMainLooper())
    private val openSettings = Runnable { startActivity(SettingsActivity.intent(this)) }

    /** Main-frame URL the page is on (updated from WebViewClient callbacks; read by the bridge on its own thread). */
    @Volatile
    private var currentUrl: String? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // scanner / hardware keyboard input: the soft keyboard must not cover the POS (device checklist verifies)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)

        val store = AppStore(this)
        val base = store.serverBase
        rules = base?.let { OriginRule.forServer(it) } ?: emptySet()
        if (base == null || rules.isEmpty()) {
            openSetup(null)
            return
        }

        val view = WebView(this)
        webView = view
        setContentView(view)
        enterImmersive()

        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            setSupportMultipleWindows(false)
        }
        val metrics = screenMetrics()
        view.setInitialScale(ViewportPolicy.initialScale(metrics.widthPixels, metrics.density))

        installSettingsGesture(view)

        val printers = PrinterProvider.get(this)
        val serverBaseUrl = { base.trimEnd('/') + "/" }
        val printService = PrintService(
            printer = { printers.current() },
            slips = SlipRenderer(this, baseUrl = serverBaseUrl),
            a4 = A4DialogPrinter(this, serverBaseUrl),
            log = { Log.i(TAG, it) },
        )
        this.printService = printService
        val mainHandler = Handler(Looper.getMainLooper())
        val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "purim-media").apply { isDaemon = true } }
        mediaExecutor = executor
        val cache = MediaCache(
            File(filesDir, "ads"), rules, HttpDownloader(), executor, { Log.i(TAG, it) },
            maxTotalBytes = minOf(MAX_CACHE_BYTES, filesDir.usableSpace / 4),
        )
        val pruner = PrunePlanner(
            executor = executor,
            schedule = { delayMs, task -> mainHandler.postDelayed(task, delayMs) },
            prune = { cache.prune(it) },
        )
        val appUpdater = AppUpdater(this, base) { Log.i(TAG, it) }
        updater = appUpdater
        // set below, once the dispatcher exists; both are only used after onCreate returns
        lateinit var dispatcher: BridgeDispatcher
        val host = arrayOfNulls<CustomerDisplayHost>(1)
        val relay = DisplayRelay(
            post = { mainHandler.post(it) },
            log = { Log.i(TAG, it) },
            availability = { host[0]?.available() == true },
            onSnapshot = pruner::onSnapshot,
        )
        relay.cashierSink = { json ->
            runCatching { JSONObject(json) }.getOrNull()?.let { dispatcher.postToPage(JSONObject().put("t", "displayEvent").put("event", it)) }
        }
        dispatcher = BridgeDispatcher(
            handlers = PosBridge.coreHandlers(store) { view.post { view.reload() } } + printService.handlers() + appUpdater.handlers(),
            display = relay,
            log = { Log.i(TAG, it) },
        )
        host[0] = CustomerDisplayHost(
            activity = this,
            pageUrl = base.trimEnd('/') + "/customer-display",
            rules = rules,
            relay = relay,
            cache = cache,
            onAvailabilityChanged = {
                dispatcher.postToPage(JSONObject().put("t", "display").put("available", relay.available()))
            },
            log = { Log.i(TAG, it) },
        )
        displayHost = host[0]
        val messageListener = installMessageListener(view, dispatcher)
        if (!messageListener) {
            Log.w(TAG, "WEB_MESSAGE_LISTENER unsupported: bridge messages go through PurimNative.postMessage")
        }
        val bridge = PosBridge(
            store = store,
            appVersion = BuildConfig.VERSION_NAME,
            isAllowedOrigin = { OriginRule.matches(rules, currentUrl) },
            log = { Log.i(TAG, it) },
            fallback = if (messageListener) null else dispatcher,
            deliver = { script ->
                view.post { if (OriginRule.matches(rules, view.url)) view.evaluateJavascript(script, null) }
            },
        )
        view.addJavascriptInterface(bridge, "PurimNative")

        val shim = BridgeScript.load(this)
        val fallbackShim = if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(view, shim, rules)
            null
        } else {
            Log.w(TAG, "DOCUMENT_START_SCRIPT unsupported: injecting the bridge from onPageStarted")
            shim
        }
        view.webViewClient = PosWebViewClient(fallbackShim)
        val start = ServerConfig.startUrl(base)
        currentUrl = start // the bridge's origin check must not see null before the first onPageStarted
        appUpdater.checkAtStart()
        view.loadUrl(start)
    }

    /**
     * Opens [SettingsActivity] after a 3 s press on the top-left corner. The listener only observes touches and
     * returns false, so the page gets every event unchanged: no overlay view, no focus change, no blocked taps.
     */
    @SuppressLint("ClickableViewAccessibility")
    private fun installSettingsGesture(view: WebView) {
        val handler = settingsHandler
        val open = openSettings
        val corner = (CORNER_DP * resources.displayMetrics.density)
        val slop = ViewConfiguration.get(this).scaledTouchSlop
        var downX = 0f
        var downY = 0f
        view.setOnTouchListener { _, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    handler.removeCallbacks(open)
                    downX = e.x
                    downY = e.y
                    if (e.x <= corner && e.y <= corner) handler.postDelayed(open, SETTINGS_HOLD_MS)
                }
                MotionEvent.ACTION_MOVE ->
                    if (Math.abs(e.x - downX) > slop || Math.abs(e.y - downY) > slop) handler.removeCallbacks(open)
                MotionEvent.ACTION_POINTER_DOWN, MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> handler.removeCallbacks(open)
            }
            false
        }
    }

    /**
     * Bridge messages through `addWebMessageListener`: WebView itself reports each message's frame origin and
     * isMainFrame, and the reply proxy answers the sending document only. False when the WebView lacks the feature.
     */
    // replyProxy.postMessage only runs inside a listener that exists only when WEB_MESSAGE_LISTENER is supported
    @SuppressLint("RequiresFeature")
    private fun installMessageListener(view: WebView, dispatcher: BridgeDispatcher): Boolean {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return false
        WebViewCompat.addWebMessageListener(view, MESSAGE_OBJECT, rules) { _, message, sourceOrigin, isMainFrame, replyProxy ->
            // an ArrayBuffer message has no string data: ignore it instead of crashing the activity
            if (message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
            dispatcher.onMessage(message.data, isMainFrame, OriginRule.matches(rules, sourceOrigin.toString())) { reply ->
                view.post { replyProxy.postMessage(reply) }
            }
        }
        return true
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) enterImmersive()
    }

    @Deprecated("Activity back handling; the POS must not close on Back")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        val view = webView
        if (view != null && view.canGoBack()) view.goBack()
        // otherwise stay: Back must never close the cashier screen
    }

    override fun onResume() {
        super.onResume()
        displayHost?.start()
    }

    override fun onStop() {
        displayHost?.stop() // dismisses the presentation, which destroys the customer WebView
        super.onStop()
    }

    override fun onPause() {
        settingsHandler.removeCallbacks(openSettings) // a pending 3 s press must not fire into another screen
        super.onPause()
    }

    override fun onDestroy() {
        settingsHandler.removeCallbacks(openSettings)
        if (isFinishing) PrinterProvider.get(this).release()
        displayHost?.stop()
        displayHost = null
        mediaExecutor?.shutdown()
        mediaExecutor = null
        updater?.shutdown()
        updater = null
        printService?.shutdown()
        printService = null
        webView?.apply {
            removeJavascriptInterface("PurimNative")
            destroy()
        }
        webView = null
        super.onDestroy()
    }

    private fun enterImmersive() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    /** Full panel size in physical pixels (immersive: the WebView covers the whole display). */
    private fun screenMetrics(): DisplayMetrics {
        val metrics = DisplayMetrics().apply { setTo(resources.displayMetrics) }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            metrics.widthPixels = windowManager.maximumWindowMetrics.bounds.width()
        } else {
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay.getRealMetrics(metrics)
        }
        return metrics
    }

    private fun openSetup(message: String?) {
        if (isFinishing) return // several failed requests of one page load must open one setup screen
        startActivity(SetupActivity.intent(this, message))
        finish()
    }

    /** @param fallbackShim the bridge script to inject from onPageStarted when document-start scripts are unsupported. */
    private inner class PosWebViewClient(private val fallbackShim: String?) : WebViewClient() {
        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            currentUrl = url
            if (fallbackShim != null && OriginRule.matches(rules, url)) view.evaluateJavascript(fallbackShim, null)
        }

        override fun onPageFinished(view: WebView, url: String?) {
            if (OriginRule.matches(rules, url)) updater?.onPageFinished()
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            currentUrl = url
        }

        /**
         * The cashier screen stays on the server origin: main-frame navigations elsewhere are dropped, and so are
         * http(s) sub-frame navigations to another origin (server pages embed none; about:/blob:/data: frames used
         * for printing stay allowed). Best effort for sub-frames: WebView does not report every iframe load here.
         */
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            val blocked = if (request.isForMainFrame) {
                !OriginRule.matches(rules, url)
            } else {
                OriginRule.originOf(url) != null && !OriginRule.matches(rules, url)
            }
            if (blocked) Log.w(TAG, "navigation off the server origin blocked (main frame: ${request.isForMainFrame})")
            return blocked
        }

        /** Cleartext only to the shop LAN (network_security_config.xml cannot express IP ranges). */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (ServerConfig.isCleartextAllowed(request.url.toString())) return null
            Log.w(TAG, "cleartext request outside the LAN blocked: ${request.url.host}")
            return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame && OriginRule.matches(rules, request.url.toString())) {
                Log.w(TAG, "server page failed to load: ${error.errorCode}")
                openSetup(getString(R.string.setup_load_failed) + " (${error.description})")
            }
        }

        /** A crashed or killed page renderer: start the screen again instead of letting the app die. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Log.w(TAG, "page renderer gone (crash=${detail.didCrash()}), recreating")
            (view.parent as? android.view.ViewGroup)?.removeView(view)
            view.destroy()
            webView = null
            recreate()
            return true
        }
    }

    companion object {
        private const val TAG = "PurimPOS"
        private const val MAX_CACHE_BYTES = 2L * 1024 * 1024 * 1024
        private const val CORNER_DP = 72f
        private const val SETTINGS_HOLD_MS = 3000L

        /** JS object name of the web message listener (bridge-shim.js `window.PurimNativeMsg`). */
        private const val MESSAGE_OBJECT = "PurimNativeMsg"
    }
}
