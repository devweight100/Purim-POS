package com.purim.pos.print

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.print.PrintAttributes
import android.print.PrintManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient

/** A rendered slip: non-premultiplied ARGB pixels, row-major. */
class RenderedSlip(val argb: IntArray, val width: Int, val height: Int)

/** Turns slip HTML into pixels. May be called from any thread; [callback] runs on an arbitrary thread, once. */
interface SlipSource {
    fun render(html: String, callback: (slip: RenderedSlip?, error: String?) -> Unit)
}

/** A4 jobs go through the Android print dialog; [callback] gets null once the dialog was started, else an error text. */
interface A4Printer {
    fun print(html: String, callback: (error: String?) -> Unit)
}

/**
 * Renders the slip HTML in an off-screen WebView exactly like desktop `renderHtmlToBitmap`: layout width
 * [dots] / 2 CSS px (288 for 80 mm) at device scale 2, so the bitmap is [dots] px wide and looks like on Windows.
 * Everything touching the WebView runs on the UI thread; one render at a time (PrintService serialises jobs).
 *
 * Needs a real device to verify (no emulator here): the view is laid out at its full content height and drawn into
 * a software canvas.
 */
class SlipRenderer(context: Context, private val dots: Int = 576, private val baseUrl: () -> String?) : SlipSource {
    private val appContext = context.applicationContext
    private val ui = Handler(Looper.getMainLooper())

    override fun render(html: String, callback: (RenderedSlip?, String?) -> Unit) {
        ui.post { RenderJob(cleanHtml(html), callback).start() }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private inner class RenderJob(private val html: String, private val callback: (RenderedSlip?, String?) -> Unit) {
        private var view: WebView? = null
        private var finished = false
        private val deadline = System.currentTimeMillis() + TIMEOUT_MS

        fun start() {
            val v = WebView(appContext)
            view = v
            v.settings.apply {
                javaScriptEnabled = true // only to measure the page; the slip's own <script> tags are stripped
                allowFileAccess = false
                allowContentAccess = false
                useWideViewPort = false
                loadWithOverviewMode = false
            }
            v.setLayerType(android.view.View.LAYER_TYPE_SOFTWARE, null)
            v.setInitialScale(SCALE_PERCENT)
            v.setBackgroundColor(Color.WHITE)
            v.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, url: String?) = measureWhenReady()
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            }
            layout(v, dots, MIN_HEIGHT)
            v.loadDataWithBaseURL(baseUrl() ?: "about:blank", html, "text/html", "utf-8", null)
            ui.postDelayed({ fail("render timeout") }, TIMEOUT_MS)
        }

        private fun layout(v: WebView, w: Int, h: Int) {
            v.measure(
                android.view.View.MeasureSpec.makeMeasureSpec(w, android.view.View.MeasureSpec.EXACTLY),
                android.view.View.MeasureSpec.makeMeasureSpec(h, android.view.View.MeasureSpec.EXACTLY),
            )
            v.layout(0, 0, w, h)
        }

        /** Waits for images / fonts, then reads the document height (CSS px). */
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
            layout(v, dots, h)
            // let WebView re-layout at the new size before drawing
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
        private const val SETTLE_MS = 150L

        /** Returns the document height in CSS px once every image has loaded and fonts are ready, else -1. */
        private const val READY_SCRIPT =
            "(function(){var i=document.images;for(var k=0;k<i.length;k++){if(!i[k].complete)return -1;}" +
                "if(document.fonts&&document.fonts.status==='loading')return -1;" +
                "return Math.max(document.documentElement.scrollHeight,document.body?document.body.scrollHeight:0);})()"

        /** Same as desktop print-silent: the document must never call window.print() or run its own scripts. */
        fun cleanHtml(html: String): String = html.replace(Regex("<script[\\s\\S]*?</script>", RegexOption.IGNORE_CASE), "")
    }
}

/** A4 documents: Android print dialog (`PrintManager`) over a WebView that holds the page. */
class A4DialogPrinter(private val context: Context, private val baseUrl: () -> String?) : A4Printer {
    private val ui = Handler(Looper.getMainLooper())

    @SuppressLint("SetJavaScriptEnabled")
    override fun print(html: String, callback: (String?) -> Unit) {
        ui.post {
            try {
                val manager = context.getSystemService(Context.PRINT_SERVICE) as PrintManager
                val v = WebView(context.applicationContext)
                v.settings.javaScriptEnabled = false
                v.webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String?) {
                        try {
                            val job = "Purim POS"
                            manager.print(job, view.createPrintDocumentAdapter(job), PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build())
                            callback(null)
                        } catch (e: Exception) {
                            callback(e.message ?: e.javaClass.simpleName)
                        }
                    }

                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                }
                v.loadDataWithBaseURL(baseUrl() ?: "about:blank", SlipRenderer.cleanHtml(html), "text/html", "utf-8", null)
            } catch (e: Exception) {
                callback(e.message ?: e.javaClass.simpleName)
            }
        }
    }
}
