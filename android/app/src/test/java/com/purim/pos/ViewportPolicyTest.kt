package com.purim.pos

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ViewportPolicyTest {
    private fun cssWidth(widthPx: Int, scalePercent: Int) = widthPx * 100.0 / scalePercent

    @Test
    fun fullHdPanelGets1920CssPixels() {
        assertEquals(100, ViewportPolicy.initialScale(1920, 1.0f))
        assertEquals(1920.0, cssWidth(1920, ViewportPolicy.initialScale(1920, 1.0f)), 0.0)
    }

    /** Accepted result: integer percent, floored -> a 1280 px panel gets 93% = 1376 CSS px (never below 1366). */
    @Test
    fun panel1280GetsFlooredPercent93Giving1376CssPixels() {
        assertEquals(93, ViewportPolicy.initialScale(1280, 1.0f))
        assertEquals(1376, cssWidth(1280, 93).toInt())
    }

    @Test
    fun panel1366GetsExactly1366CssPixels() {
        assertEquals(100, ViewportPolicy.initialScale(1366, 1.0f))
    }

    @Test
    fun smallerPanelGetsAbout1366CssPixelsNeverNarrower() {
        for (w in listOf(1280, 1366, 1600, 1919)) {
            val css = cssWidth(w, ViewportPolicy.initialScale(w, 1.0f))
            assertTrue("$w -> $css", css >= 1366.0 && css < 1366.0 * 1.02)
        }
    }

    @Test
    fun widerPanelGetsAbout1920CssPixels() {
        val css = cssWidth(2560, ViewportPolicy.initialScale(2560, 1.0f))
        assertTrue("$css", css >= 1920.0 && css < 1920.0 * 1.02)
    }

    @Test
    fun scaleIsInPhysicalPixelsSoDensityDoesNotChangeIt() {
        assertEquals(ViewportPolicy.initialScale(1920, 1.0f), ViewportPolicy.initialScale(1920, 1.5f))
        assertEquals(ViewportPolicy.initialScale(1280, 1.0f), ViewportPolicy.initialScale(1280, 2.0f))
    }

    @Test
    fun unknownWidthFallsBackToSystemDefault() {
        assertEquals(0, ViewportPolicy.initialScale(0, 1.0f))
    }
}
