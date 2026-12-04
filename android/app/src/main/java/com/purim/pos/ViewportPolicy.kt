package com.purim.pos

/**
 * Cashier-screen zoom (spec §6.7). The POS layout is tested at 1366 and 1920 CSS px wide, so the WebView is zoomed
 * to give exactly one of those: panels narrower than 1920 physical px get a 1366-wide CSS viewport, wider ones 1920.
 */
object ViewportPolicy {
    const val NARROW_CSS_WIDTH = 1366
    const val WIDE_CSS_WIDTH = 1920

    /**
     * Percent for `WebView.setInitialScale`. Chromium's WebView treats that percent as physical pixels per CSS pixel
     * (it divides it by the display density internally), so [density] does not change the result; it is part of the
     * signature so callers pass the real metrics and the rule stays in one place if that ever changes.
     * The percent is an integer, so the CSS width is only close to the target: it is rounded down (floor), which
     * makes the viewport never narrower than the tested width and at most ~1% wider. Accepted results:
     * 1920 px panel -> 100% -> 1920 CSS px; 1366 px -> 100% -> 1366; 1280 px -> 93% -> 1376 CSS px.
     * 0 (system default) when the width is unknown.
     */
    @Suppress("UNUSED_PARAMETER")
    fun initialScale(widthPx: Int, density: Float): Int {
        if (widthPx <= 0) return 0
        val target = if (widthPx < WIDE_CSS_WIDTH) NARROW_CSS_WIDTH else WIDE_CSS_WIDTH
        return (widthPx * 100) / target
    }
}
