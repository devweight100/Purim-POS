package com.purim.pos.update

/** Release version rules shared with the release workflow (`versionCode = X*10000 + Y*100 + Z`). */
object VersionCompare {
    private fun parts(version: String): List<Int>? {
        val core = version.trim().removePrefix("v").substringBefore('-').substringBefore('+')
        if (core.isEmpty()) return null
        val nums = core.split('.').map { it.toIntOrNull() ?: return null }
        return if (nums.any { it < 0 }) null else nums
    }

    /** True when [remote] is a higher x.y.z than [local]. A [remote] that is not a version is never newer. */
    fun isNewer(remote: String, local: String): Boolean {
        val r = parts(remote) ?: return false
        val l = parts(local) ?: emptyList()
        for (i in 0 until maxOf(r.size, l.size)) {
            val d = r.getOrElse(i) { 0 } - l.getOrElse(i) { 0 }
            if (d != 0) return d > 0
        }
        return false
    }

    /** `X*10000 + Y*100 + Z` for an exact `X.Y.Z` (Y and Z below 100), else null. */
    fun versionCode(version: String): Long? {
        val p = parts(version.trim().removePrefix("v")) ?: return null
        if (p.size != 3 || p[1] > 99 || p[2] > 99) return null
        return p[0] * 10000L + p[1] * 100L + p[2]
    }
}
