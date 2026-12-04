package com.purim.pos.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VersionCompareTest {
    @Test
    fun newerPatch() = assertTrue(VersionCompare.isNewer("1.5.20", "1.5.19"))

    @Test
    fun sameVersionIsNotNewer() = assertFalse(VersionCompare.isNewer("1.5.19", "1.5.19"))

    @Test
    fun olderIsNotNewer() = assertFalse(VersionCompare.isNewer("1.5.18", "1.5.19"))

    @Test
    fun numericNotLexicographic() {
        assertTrue(VersionCompare.isNewer("1.10.0", "1.9.9"))
        assertFalse(VersionCompare.isNewer("1.9.9", "1.10.0"))
    }

    @Test
    fun leadingVAndMissingPartsAreTolerated() {
        assertTrue(VersionCompare.isNewer("v1.6.0", "1.5.99"))
        assertFalse(VersionCompare.isNewer("1.5", "1.5.0"))
        assertTrue(VersionCompare.isNewer("1.5.1", "1.5"))
    }

    @Test
    fun suffixOnTheInstalledVersionIsIgnored() {
        assertFalse(VersionCompare.isNewer("1.5.20", "1.5.20-debug"))
        assertTrue(VersionCompare.isNewer("1.5.21", "1.5.20-debug"))
    }

    @Test
    fun garbageRemoteIsNeverNewer() {
        assertFalse(VersionCompare.isNewer("", "1.5.19"))
        assertFalse(VersionCompare.isNewer("latest", "1.5.19"))
    }

    @Test
    fun versionCodeFollowsTheReleaseRule() {
        assertEquals(10520L, VersionCompare.versionCode("1.5.20"))
        assertEquals(20000L, VersionCompare.versionCode("2.0.0"))
        assertEquals(11099L, VersionCompare.versionCode("1.10.99"))
        assertEquals(null, VersionCompare.versionCode("1.5"))
    }
}
