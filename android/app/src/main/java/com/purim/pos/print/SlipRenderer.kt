package com.purim.pos.print

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintJob
import android.print.PrintJobInfo
import android.print.PrintManager
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout

/** A rendered slip: non-premultiplied ARGB pixels, row-major. */
class RenderedSlip(val argb: IntArray, val width: Int, val height: Int)

/** Turns slip HTML into pixels [dots] wide (layout width dots / 2 CSS px). May be called from any thread; [callback] runs on an arbitrary thread, once. */
interface SlipSource {
    fun render(html: String, dots: Int, callback: (slip: RenderedSlip?, error: String?) -> Unit)
}

/** A4 jobs go through the Android print dialog; [callback] gets null once the dialog was started, else an error text. */
interface A4Printer {
    fun print(html: String, callback: (error: String?) -> Unit)
}

/**
 * Renders the slip HTML in an off-screen WebView like desktop `renderHtmlToBitmap`: layout width [dots] / 2 CSS px
 * (288 for 80 mm) at device scale 2, so the bitmap is [dots] px wide. The height is measured like desktop
 * (`escpos-raster.js` renderOnce: bottom of the lowest element + 8 CSS px, then trimmed by [Raster.contentHeight]).
 *
 * The WebView is attached to the activity's decor view inside a near-transparent, touch-transparent container
 * (a detached or GONE WebView does not lay out / paint reliably), drawn into a software canvas, then detached and
 * destroyed. Everything touching views runs on the UI thread; one render at a time (PrintService serialises jobs).
 *
 * Known fidelity gap: desktop emulates CSS `@media print`; Android WebView cannot, so `@media print` rules of the
 * slip do not apply (see android/README.md). Needs a real device to verify (no emulator in CI).
 */
class SlipRenderer(private val activity: Activity, private val baseUrl: () -> String?) : SlipSource {
    private val ui = Handler(Looper.getMainLooper())

    override fun render(html: String, dots: Int, callback: (RenderedSlip?, String?) -> Unit) {
        ui.post { RenderJob(SlipHtml.clean(html), dots, callback).start() }
    }

    /** Container that never takes touches, so the POS underneath keeps working while a slip renders. */
    private class TouchTransparentFrame(context: Context) : FrameLayout(context) {
        override fun dispatchTouchEvent(ev: MotionEvent?) = false
    }

    @SuppressLint("SetJavaScriptEnabled")
    private inner class RenderJob(private val html: String, private val dots: Int, private val callback: (RenderedSlip?, String?) -> Unit) {
        private var view: WebView? = null
        private var container: FrameLayout? = null
        private var finished = false
        private val deadline = System.currentTimeMillis() + TIMEOUT_MS

        fun start() {
            if (activity.isFinishing || activity.isDestroyed) return done(null, "activity gone")
            val v = WebView(activity)
            view = v
            v.settings.apply {
                javaScriptEnabled = true // only to measure the page; scripts and on* handlers of the slip are stripped
                allowFileAccess = false
                allowContentAccess = false
                useWideViewPort = false
                loadWithOverviewMode = false
            }
            v.setLayerType(View.LAYER_TYPE_SOFTWARE, null)
            v.setInitialScale(SCALE_PERCENT)
            v.setBackgroundColor(Color.WHITE)
            v.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
            // the render view must never take keyboard focus from the scan box of the POS page
            v.isFocusable = false
            v.isFocusableInTouchMode = false
            v.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String?) = measureWhenReady()
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            }
            val frame = TouchTransparentFrame(activity).apply {
                alpha = 0.01f
                isClickable = false
                isFocusable = false
                descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                addView(v, FrameLayout.LayoutParams(dots, MIN_HEIGHT))
            }
            container = frame
            (activity.window.decorView as ViewGroup).addView(frame, FrameLayout.LayoutParams(dots, MIN_HEIGHT))
            v.loadDataWithBaseURL(baseUrl() ?: "about:blank", html, "text/html", "utf-8", null)
            ui.postDelayed({ fail("render timeout") }, TIMEOUT_MS)
        }

        private fun resize(h: Int) {
            container?.layoutParams = container!!.layoutParams.apply { height = h }
            view?.layoutParams = view!!.layoutParams.apply { height = h }
        }

        /** Waits for images / fonts, then reads the content height (CSS px). */
        private fun measureWhenReady() {
            val v = view ?: return
            if (finished) return
            v.evaluateJavascript(READY_SCRIPT) { raw ->
                val cssHeight = raw?.trim('"')?.toDoubleOrNull() ?: -1.0
                when {
                    finished -> Unit
                    cssHeight >= 0 -> capture(Math.ceil(cssHeight * SCALE_PERCENT / 100.0).toInt())
                    System.currentTimeMillis() < deadline -> ui.postDelayed({ measureWhenReady() }, POLL_MS)
                    else -> fail("slip images did not load")
                }
            }
        }

        private fun capture(heightPx: Int) {
            val v = view ?: return
            val h = heightPx.coerceIn(1, MAX_HEIGHT)
            resize(h)
            // let WebView lay out and paint at the new size before drawing
            ui.postDelayed({
                if (finished) return@postDelayed
                try {
                    val bmp = Bitmap.createBitmap(dots, h, Bitmap.Config.ARGB_8888)
                    bmp.eraseColor(Color.WHITE)
                    v.draw(Canvas(bmp))
                    val px = IntArray(dots * h)
                    bmp.getPixels(px, 0, dots, 0, 0, dots, h)
                    bmp.recycle()
                    done(RenderedSlip(px, dots, h), null)
                } catch (e: Exception) {
                    fail(e.message ?: e.javaClass.simpleName)
                } catch (e: OutOfMemoryError) {
                    fail("out of memory")
                }
            }, SETTLE_MS)
        }

        private fun fail(msg: String) = done(null, msg)

        private fun done(slip: RenderedSlip?, error: String?) {
            if (finished) return
            finished = true
            container?.let { (it.parent as? ViewGroup)?.removeView(it) }
            container = null
            view?.apply {
                stopLoading()
                destroy()
            }
            view = null
            callback(slip, error)
        }
    }

    companion object {
        private const val SCALE_PERCENT = 200
        private const val MIN_HEIGHT = 100
        private const val MAX_HEIGHT = 20000
        private const val TIMEOUT_MS = 15000L
        private const val POLL_MS = 100L
        private const val SETTLE_MS = 250L

        /**
         * Content height in CSS px once every image has loaded and fonts are ready, else -1. Same measure as
         * desktop/escpos-raster.js (bottom of the lowest element + 8).
         */
        private const val READY_SCRIPT =
            "(function(){var i=document.images;for(var k=0;k<i.length;k++){if(!i[k].complete)return -1;}" +
                "if(document.fonts&&document.fonts.status==='loading')return -1;" +
                "var m=0,e=document.body?document.body.querySelectorAll('*'):[];" +
                "for(var j=0;j<e.length;j++){var r=e[j].getBoundingClientRect();if(r.height>0)m=Math.max(m,r.bottom+window.scrollY);}" +
                "return Math.ceil(m+8);})()"
    }
}

/**
 * A4 documents: Android print dialog (`PrintManager`) over a WebView that holds the page. The WebView stays referenced
 * until the print job ends (the adapter needs it alive); one dialog and one callback per job.
 */
class A4DialogPrinter(private val context: Context, private val baseUrl: () -> String?) : A4Printer {
    private val ui = Handler(Looper.getMainLooper())
    private val live = mutableSetOf<WebView>() // UI thread only

    @SuppressLint("SetJavaScriptEnabled")
    override fun print(html: String, callback: (String?) -> Unit) {
        ui.post {
            var started = false
            var webView: WebView? = null
            fun release() {
                webView?.let { live.remove(it); it.destroy() }
                webView = null
            }
            try {
                val manager = context.getSystemService(Context.PRINT_SERVICE) as PrintManager
                val v = WebView(context.applicationContext)
                webView = v
                live += v
                v.settings.javaScriptEnabled = false
                v.webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String?) {
                        if (started) return
                        started = true
                        try {
                            val name = "Purim POS"
                            val job = manager.print(name, view.createPrintDocumentAdapter(name), PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build())
                            callback(null)
                            watch(job, ::release)
                        } catch (e: Exception) {
                            release()
                            callback(e.message ?: e.javaClass.simpleName)
                        }
                    }

                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                }
                v.loadDataWithBaseURL(baseUrl() ?: "about:blank", SlipHtml.clean(html), "text/html", "utf-8", null)
            } catch (e: Exception) {
                release()
                callback(e.message ?: e.javaClass.simpleName)
            }
        }
    }

    /** Destroys the WebView once the print job is finished, cancelled or failed (polled; gives up after 15 minutes). */
    private fun watch(job: PrintJob, release: () -> Unit, polls: Int = 0) {
        ui.postDelayed({
            val info = job.info
            if (info != null && info.state in FINAL_STATES || polls > MAX_POLLS) release() else watch(job, release, polls + 1)
        }, POLL_MS)
    }

    private companion object {
        const val POLL_MS = 2000L
        const val MAX_POLLS = 450
        val FINAL_STATES = setOf(PrintJobInfo.STATE_COMPLETED, PrintJobInfo.STATE_CANCELED, PrintJobInfo.STATE_FAILED)
    }
}
