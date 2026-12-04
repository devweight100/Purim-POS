package com.purim.pos.update

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.KeyEvent
import android.widget.Toast
import androidx.core.net.toUri
import android.widget.Button
import androidx.core.content.FileProvider
import com.purim.pos.BuildConfig
import com.purim.pos.R
import com.purim.pos.bridge.BridgeHandler
import com.purim.pos.bridge.BridgeResult
import com.purim.pos.display.HttpDownloader
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import org.json.JSONObject

/**
 * In-app update from the shop server (spec: updates). Android glue around [UpdateChecker]:
 * - the web app's `checkAppUpdate` / `installAppUpdate` bridge calls, with the same reply shapes as desktop/main.js
 *   (`{current, latest, available, error?}` and `{started, error?}`);
 * - one start-up prompt "มีแอปเวอร์ชันใหม่ … ติดตั้งเลย / ภายหลัง".
 *
 * The prompt is shown once per app start, right after the first page load and only if the check finished within
 * [PROMPT_WINDOW_MS] of the start: it never appears in the middle of a sale. Its default button is "ภายหลัง", so a
 * barcode scanner's Enter can never start an install. "ภายหลัง" asks again only at the next app start.
 *
 * The APK is stored in `<cache dir>/updates/` and handed to the system installer through FileProvider; no external
 * storage. Without the "install unknown apps" permission the settings page for this package opens with a Thai
 * explanation.
 */
class AppUpdater(
    private val activity: Activity,
    serverBase: String,
    private val log: (String) -> Unit,
) {
    private val dir = File(activity.cacheDir, "updates")
    private val checker = UpdateChecker(serverBase, BuildConfig.VERSION_NAME, dir, HttpDownloader())
    // own thread: a 30+ MB download must not queue behind (or block) the ad media cache
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { r -> Thread(r, "purim-update").apply { isDaemon = true } }
    private val ui = Handler(Looper.getMainLooper())
    private val busy = AtomicBoolean(false)
    private val startedAt = System.currentTimeMillis()

    @Volatile private var pending: UpdateInfo? = null
    private var prompted = false

    fun handlers(): Map<String, BridgeHandler> = mapOf(
        "checkAppUpdate" to BridgeHandler { _, reply -> executor.execute { reply(BridgeResult.ok(checkReply())) } },
        "installAppUpdate" to BridgeHandler { _, reply -> executor.execute { install(reply) } },
    )

    fun shutdown() {
        executor.shutdownNow()
    }

    /** Once per app start (not on recreate): look for an update and remember it for [onPageFinished]. */
    fun checkAtStart() {
        if (!startChecked.compareAndSet(false, true)) return
        executor.execute {
            runCatching { dir.mkdirs(); checker.cleanOld() } // APKs of an earlier update are no longer needed
            try {
                pending = checker.check()
                log("update: ${pending?.let { "version ${it.version} available" } ?: "up to date"}")
            } catch (e: UpdateException) {
                log("update: check failed (${e.message})")
            }
        }
    }

    /** Main thread, after the main page finished loading. */
    fun onPageFinished() {
        val info = pending ?: return
        if (prompted || activity.isFinishing || activity.isDestroyed) return
        prompted = true
        pending = null
        if (System.currentTimeMillis() - startedAt > PROMPT_WINDOW_MS) return // the cashier may be selling by now
        val dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.update_title)
            .setMessage(activity.getString(R.string.update_message, info.version, BuildConfig.VERSION_NAME))
            .setPositiveButton(R.string.update_install) { _, _ -> executor.execute { install { r -> log("update: install started=${r.ok}") } } }
            .setNegativeButton(R.string.update_later, null)
            .create()
        dialog.setOnShowListener { dialog.getButton(AlertDialog.BUTTON_NEGATIVE)?.requestFocus() }
        // a barcode scanner types digits + Enter: only a touch may choose "ติดตั้งเลย"
        dialog.setOnKeyListener { _, keyCode, _ -> keyCode in CONFIRM_KEYS }
        dialog.show()
    }

    private fun checkReply(): JSONObject {
        val reply = JSONObject().put("current", BuildConfig.VERSION_NAME)
        return try {
            val latest = checker.latest()
            reply.put("latest", JSONObject().put("version", latest.version).put("sha256", latest.sha256).put("size", latest.size))
                .put("available", VersionCompare.isNewer(latest.version, BuildConfig.VERSION_NAME))
        } catch (e: UpdateException) {
            reply.put("available", false).put("error", e.message)
        }
    }

    /** Download, verify, launch the system installer. Any thread; replies once with `{started, error?}`. */
    private fun install(reply: (BridgeResult) -> Unit) {
        fun fail(message: String) = reply(BridgeResult.ok(JSONObject().put("started", false).put("error", message)))
        if (!activity.packageManager.canRequestPackageInstalls()) {
            ui.post { askInstallPermission() }
            return fail(activity.getString(R.string.update_permission_title))
        }
        if (!busy.compareAndSet(false, true)) return fail(activity.getString(R.string.update_busy))
        ui.post { Toast.makeText(activity, R.string.update_downloading, Toast.LENGTH_LONG).show() }
        try {
            val info = checker.check() ?: return fail(activity.getString(R.string.update_current))
            val file = checker.download(info)
            val launched = AtomicBoolean(false)
            val done = java.util.concurrent.CountDownLatch(1)
            ui.post {
                launched.set(launchInstaller(file))
                done.countDown()
            }
            try {
                done.await()
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return fail(activity.getString(R.string.update_open_failed))
            }
            if (launched.get()) reply(BridgeResult.ok(JSONObject().put("started", true))) else fail(activity.getString(R.string.update_open_failed))
        } catch (e: UpdateException) {
            log("update: install failed (${e.message})")
            fail(e.message ?: activity.getString(R.string.update_open_failed))
        } finally {
            busy.set(false)
        }
    }

    private fun launchInstaller(file: File): Boolean = try {
        val uri = FileProvider.getUriForFile(activity, activity.packageName + ".updates", file)
        activity.startActivity(
            Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, APK_MIME)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
        )
        true
    } catch (e: ActivityNotFoundException) {
        log("update: no installer activity")
        false
    } catch (e: IllegalArgumentException) {
        log("update: file not shareable")
        false
    }

    /** Explains in Thai, then opens "install unknown apps" for this package only. */
    private fun askInstallPermission() {
        if (activity.isFinishing || activity.isDestroyed) return
        val dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.update_permission_title)
            .setMessage(R.string.update_permission_message)
            .setPositiveButton(R.string.update_permission_open) { _, _ ->
                activity.startActivity(
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:${activity.packageName}".toUri()),
                )
            }
            .setNegativeButton(R.string.update_permission_cancel, null)
            .create()
        dialog.setOnShowListener { dialog.getButton(AlertDialog.BUTTON_NEGATIVE)?.let(Button::requestFocus) }
        dialog.show()
    }

    companion object {
        private const val APK_MIME = "application/vnd.android.package-archive"
        private const val PROMPT_WINDOW_MS = 20_000L
        private val CONFIRM_KEYS = setOf(KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_DPAD_CENTER)
        private val startChecked = AtomicBoolean(false)
    }
}
