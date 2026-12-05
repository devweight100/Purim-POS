# Purim POS — Android app

Android counterpart of the Windows Electron client (`desktop/`): a single full-screen WebView that opens the shop
server's web app on the cashier screen of an Android all-in-one POS and exposes `window.electronAPI`, so the existing
frontend code (`frontend/src/lib/electron-api.ts`, `terminal-id.ts`, …) works unchanged.
Design: `docs/superpowers/specs/2026-12-04-android-dual-screen-pos-design.md` (§6.1, §6.7).

Package `com.purim.pos` · Kotlin · minSdk 28 · compileSdk / targetSdk 35 · AGP 8.13.2 · Kotlin 2.2.21 ·
Gradle 8.14.3 (wrapper committed) · JDK 21.

## Build

### 1. Android SDK (command-line tools only, no Android Studio needed)

```bash
# command-line tools from https://developer.android.com/studio#command-line-tools-only
# (commandlinetools-linux-<build>_latest.zip), unpacked so that this path exists:
#   $HOME/android-sdk/cmdline-tools/latest/bin/sdkmanager
export ANDROID_HOME=$HOME/android-sdk
yes | $ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager --sdk_root=$ANDROID_HOME --licenses
$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager --sdk_root=$ANDROID_HOME \
  "platforms;android-35" "build-tools;35.0.0" "platform-tools"
$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager --sdk_root=$ANDROID_HOME --list_installed
```

The development container used for the first build had exactly these packages installed (cmdline-tools 19.0,
`build-tools;35.0.0`, `platforms;android-35`, `platform-tools`) under `/root/android-sdk`.
Gradle finds the SDK through `ANDROID_HOME` or `android/local.properties` (`sdk.dir=/path/to/android-sdk`;
git-ignored, never committed).

### 2. Test and build

```bash
cd android
./gradlew --version                       # Gradle 8.14.3, JVM 21
./gradlew testDebugUnitTest assembleDebug # JVM unit tests + app/build/outputs/apk/debug/app-debug.apk
./gradlew lintDebug                       # optional
```

CI runs the same `testDebugUnitTest assembleDebug` (`.github/workflows/ci.yml`, job `android`). APKs, `build/`
folders and keystores (`*.jks`) are git-ignored.

Unit tests are plain JVM tests (no emulator): the logic that matters is kept in Android-free classes —
`ServerConfig`, `ViewportPolicy`, `bridge/OriginRule`, `bridge/BridgeDispatcher`, `bridge/PosBridge` (with an
in-memory store).

## Start flow (mirrors `desktop/start-url.js`)

1. Stored server base (`AppStore`, SharedPreferences) → load `<server>/start`; the start screen sends POS users on
   to `/pos`.
2. No stored server, or the main page fails to load → `SetupActivity` (Thai): **ที่อยู่เครื่องแม่**,
   **ทดสอบการเชื่อมต่อ** (`GET <server>/api/version`), **บันทึก** (Enter in the field also saves).
3. `ServerConfig.normalize`: `192.168.1.10` → `http://192.168.1.10:3000` (bare host = LAN server, port 3000);
   an explicit scheme/port is kept; any path is dropped.

Cashier screen: landscape, immersive (system bars hidden, swipe to show), `FLAG_KEEP_SCREEN_ON`,
`SOFT_INPUT_STATE_ALWAYS_HIDDEN` (USB scanner / hardware keyboard must not raise the soft keyboard — verified on the
device checklist), Back never closes the POS.

Viewport (spec §6.7): `ViewportPolicy.initialScale` sets `WebView.setInitialScale` so the CSS viewport is 1366 px
wide on panels narrower than 1920 physical px and 1920 px otherwise (the widths the layout tests cover). The percent
is physical px per CSS px, so display density does not change it; it is an integer, floored (1280 px panel → 93% →
1376 CSS px, never narrower than 1366). Verify `window.innerWidth` on the real device.

## Bridge

```
page JS ──window.electronAPI──▶ bridge-shim.js ──PurimNative (@JavascriptInterface, sync only)──▶ PosBridge.kt
                                               ──PurimNativeMsg (addWebMessageListener, JSON)──▶ BridgeDispatcher.kt
        ◀── Promise resolved / display state / display events ── JavaScriptReplyProxy.postMessage
```

- `assets/bridge-shim.js` builds `window.electronAPI` with the `desktop/preload.js` shape: `isDesktop: true`,
  `platform: 'android'`, `printCapabilities: { labelPages: 0 }`, sync `getTerminalId` / `setTerminalId`, and
  Promise-returning `getAppVersion`, `getPrinters`, `printSilent`, `kickDrawer`, `getConfig`, `saveConfig`,
  `reloadApp`, `checkAppUpdate`, `installAppUpdate`, plus `customerDisplay: { available, publish, send, onEvent }`.
  The object is frozen and the script is idempotent.
- `PurimNative` (`PosBridge`) only carries what must be synchronous: terminal id get/set (same validation as
  `desktop/main.js`, `^[A-Za-z0-9_-]{8,100}$`, SharedPreferences) and the app version.
- Everything async and the customer display are JSON messages over `PurimNativeMsg`
  (`WebViewCompat.addWebMessageListener`), handled by `BridgeDispatcher`:
  `{t:'hello'}` → `{t:'display', available}`; `{t:'call', id, method, args}` → `{t:'reply', id, ok, value|error}`;
  `{t:'publish', data}` / `{t:'send', data}` → `DisplayPort` (no reply); native → page later via `postToPage`
  (e.g. `{t:'displayEvent', event}` for `onEvent`). Call ids are `<per-document random token>-<n>`.
- Methods are a `Map<String, BridgeHandler>` (`PosBridge.coreHandlers`); adding a native feature = adding or
  replacing one entry. The customer display is the `DisplayPort` interface (`display/DisplayRelay`; `NoCustomerDisplay`
  remains only as the inert default used in unit tests). Printing, drawer, app update and the customer display are
  implemented in the sections below; a method with no handler resolves `{ success: false, failureReason: 'ยังไม่รองรับ' }`.

### Receipt printing (`print/`)

- `printSilent` renders the slip HTML in an off-screen WebView (576 px wide, layout 288 CSS px at scale 2), converts it
  with the Kotlin port of `desktop/escpos-raster.js` (threshold 160, trailing blank trim, `GS v 0`, feed 4, cut) and
  sends it over raw TCP 9100 to the LAN printer. `a4` -> Android print dialog; `label` -> not supported.
- The printer is chosen per job by `print/PrinterSelector` from the native settings in `AppStore` (printer kind
  `auto | sunmi | imin | lan`, LAN address `ip:9100`) and `Build.MANUFACTURER`: `auto` = Sunmi / iMin devices use their
  built-in printer, anything else uses the saved LAN address, no address = "ยังไม่ได้ตั้งค่าเครื่องพิมพ์". The web-app
  config key `printerLanAddress` is no longer read. LAN addresses must be private-LAN hosts (`ServerConfig.isPrivateLan`).

### Settings screen (`SettingsActivity`)

Reached by pressing the top-left 72 dp corner of the cashier screen for 3 s (a touch gesture: touchscreen devices
only; there is no keyboard shortcut) or by "ตั้งค่าเครื่องพิมพ์" on the setup screen. Printer kind (the iMin option is
disabled with "(ต้องติดตั้ง SDK)" while the SDK class is absent), LAN address (validated: private LAN or link-local,
never localhost / 127.x), "พิมพ์ทดสอบ" (Thai test slip through `PrintService`), "เปิดลิ้นชัก", and "เปลี่ยนที่อยู่เครื่องแม่"
(opens `SetupActivity`). The long-press is a touch listener on the WebView that returns false (no overlay view), so
taps, scrolling and keyboard focus of the web UI are never affected; a pending press is cancelled in `onPause`.
A LAN address saved earlier in the web config (`printerLanAddress`) is copied once into the native setting.

### Built-in printers: vendor SDK decision

| Vendor | Choice | Why |
|---|---|---|
| Sunmi | `com.sunmi:printerlibrary:1.0.24` from Maven Central (POM licence: Apache-2.0). AAR holds only the AIDL stubs of the `woyou.aidlservice.jiuiv5` system service (`InnerPrinterManager`, `SunmiPrinterService`). | Reachable, licence stated, tiny. The receipt is sent as raw ESC/POS (`sendRAWData`, at most 1000 raster rows per call; init + the same GS v 0 raster as LAN + feed + cut; drawer = ESC p), so output matches the LAN printer. `updatePrinterState()` maps to paper out / cover open / overheated / black mark; `getPrinterPaper()` (1 = 58 mm, 2 = 80 mm) selects the width. Manifest `<queries>` lists the service package (Android 11+ visibility). |
| iMin | No SDK dependency: `IMinPrinter` calls `com.imin.printer.PrinterHelper` (SDK 2.0) by reflection, overloads chosen by exact parameter types. | The iMin SDK is not on Maven Central (only JitPack/GitHub) and no licence was verifiable from here, so it is not bundled. Without the class every call reports "ไม่พบเครื่องพิมพ์ในตัว", and `auto` on an iMin device falls back to the saved LAN printer. Names follow iMin's PrinterDemo: `initPrinterService(Context, InitPrinterCallback)` (waits for `onConnected`), `deInitPrinterService`, `sendRAWData(byte[], callback)` (same raw job as Sunmi), `partialCut()`, `openDrawer()`, `getPrinterStatus()` (0 ok, 3 cover open, 4 low power, 5 overheated, 6 cutter error, 7 paper out), `getPrinterPaperType()` (returns millimetres: 58 → 384 dots, else 576; per iMin PrinterDemo `PRINTER_TYPE_58 = 58`). UNVERIFIED on a device. When the licensed SDK is added: add its aar/jar, and add `<queries><package android:name="com.imin.printerservice"/></queries>` (verify the service package name in the SDK manifest) for Android 11+ package visibility. |

Paper width: 80 mm renders at 576 dots (layout 288 CSS px), 58 mm at 384 dots (layout 192 CSS px, `dots / 2`; desktop has no
58 mm mode and always uses 576). Slips designed for 288 px wrap narrower on 58 mm.

The vendor adapters are process-wide (`PrinterProvider.get`) and unbind when the cashier screen finishes.
A missing vendor service is never a crash: status -> `PrinterStatus.Error("ไม่พบเครื่องพิมพ์ในตัว")`, print / drawer ->
`IOException` -> Thai failure reason. Needs real Sunmi / iMin hardware to verify (no emulator in CI).

- Known fidelity gap: desktop emulates CSS `@media print` before capturing the slip (`print:hidden` etc.); Android
  WebView cannot, so `@media print` rules do not apply to the captured bitmap.
- Device check still to do: print one real slip and compare it with the Windows output (no emulator in CI).

### Origin lock

- `OriginRule.forServer(base)` = exactly `scheme://host:port` of the configured server (default port written out).
- The shim is injected with `WebViewCompat.addDocumentStartJavaScript(webView, shim, rules)` (AndroidX WebKit), so it
  runs before page scripts and only on that origin. Fallback when the WebView lacks `DOCUMENT_START_SCRIPT`: the
  shim is evaluated from `onPageStarted`, only when the URL's origin matches; it may then run after the page's first
  scripts (the web app reads `electronAPI` lazily).
- `PurimNativeMsg` exists only in frames on the server origin, and `BridgeDispatcher` also drops every message that is
  not from the main frame on that origin; replies go to the sending document only.
- `addJavascriptInterface` exposes `PurimNative` to every frame of every page, so each `PosBridge` method refuses
  (null / false / "") unless the current main-frame URL is on the server origin. Residual: a cross-origin iframe in a
  server page could still read/set the terminal id (server pages embed none, and cross-origin iframe navigations are
  blocked where WebView reports them).
- Fallback when the WebView lacks `WEB_MESSAGE_LISTENER`: the same messages go through `PurimNative.postMessage`
  (enabled only in that case, behind the main-frame origin check) and replies are evaluated as
  `window.__purimNativeMessage(json)` while the page is still on the server origin. In that mode a cross-origin
  iframe could reach the dispatcher too.
- Main-frame navigations off the server origin are blocked; so are http(s) sub-frame navigations to other origins.
- Cleartext: `network_security_config.xml` cannot express IP ranges, so the base config permits cleartext and the
  rule is enforced in code: `ServerConfig.isCleartextAllowed` (http only to 10/8, 172.16/12, 192.168/16, 127/8,
  `localhost`, single-label PC names (not numbers), `*.local`, IPv6 ::1 / fc00::/7 / fe80::/10). The setup screen refuses an `http://` address outside the LAN and
  the WebView blocks any cleartext request to a non-LAN host.

### Customer display (`display/`)

- The second screen is a `Presentation` on the first presentation display showing `<server>/customer-display`. Its
  WebView gets only `customerDisplay.send` (`assets/customer-shim.js`; same origin rule, main frame only), no print,
  drawer, config or update methods. The window is not focusable so the cashier keeps keyboard / scanner / IME focus.
- `DisplayRelay` keeps the newest snapshot and replays it on the customer page's `hello` and when its page finishes
  loading. Messages over 512 KB are dropped.
- `MediaCache` stores ad files in `filesDir/ads/<h>` (`h` = first 16 hex of the sha256, verified after download; total
  cap = min(2 GB, 25% of free space)). Cached files are always returned as the whole file
  from offset 0 with no Content-Length (WebView skips to the range start itself and derives the length from
  `available()`); only the status follows the request's Range (`CachedRange`): none / multi-range / `bytes=0-` -> 200,
  one satisfiable range -> 206 + `Content-Range` (Chromium's clamp), unsatisfiable -> 416.
  Pruning happens only after the ad set has been stable for 60 s and never on an empty set (the startup snapshot has
  `ads.items = []`).
- Both WebViews share the app's single WebView renderer process: a renderer crash is reported to both; the customer
  screen is re-created with a 2 s doubling backoff (max 60 s), the cashier screen recreates its activity.
- Device checklist: on a WebView without `DOCUMENT_START_SCRIPT` the bridge shims are injected from `onPageStarted`
  and can run after the page's first scripts (cashier: `electronAPI` read lazily; customer: the page's `hello` may be
  lost, so the snapshot is also pushed at `onPageFinished`). Verify the customer screen fills on such a device, then
  plug / unplug the second display, and seek inside an ad video.

## Updates and release packaging

- The app updates from the shop server only: `update/UpdateChecker.kt` reads `<server>/api/client-app/android`
  (`{version, versionCode, sha256, size}`), downloads `<server>/api/client-app/android/file` into
  `<cache dir>/updates/` (200 MB cap, sha256 + size must match, old APKs deleted) and `update/AppUpdater.kt` hands it
  to the system installer through FileProvider. It answers the web app's `checkAppUpdate` / `installAppUpdate` with the
  desktop reply shapes and shows one "ติดตั้งเลย / ภายหลัง" prompt right after start (never mid-sale; default button
  "ภายหลัง"). Without "install unknown apps" for this package, Android's settings page opens with a Thai explanation.
- Version: `-PpurimVersion=1.5.20` or env `PURIM_VERSION` (the release workflow passes the tag), else the version in
  `desktop/package.json`; `versionCode = X*10000 + Y*100 + Z`.
- Signing: `assembleRelease` signs only when `ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`,
  `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` are all set; otherwise it produces an unsigned APK and debug builds
  are unaffected. `.github/workflows/release.yml` job `android` runs only when the four GitHub secrets
  `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` exist
  (created by `Installer/android/new-signing-key.ps1`; guide `Installer/Server/คู่มือ-แอป-Android.txt`). It adds
  `Purim-POS-Android.apk`, `android-version.json` and their own `SHA256SUMS-android.txt` to the release the Windows
  job published (the Windows assets and `SHA256SUMS.txt` are never touched; `continue-on-error` keeps the run green); `Installer/Server/setup/update-from-github.ps1` copies them to `<install dir>\downloads\` when present.
