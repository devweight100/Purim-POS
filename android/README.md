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
`ServerConfig`, `ViewportPolicy`, `bridge/OriginRule`, `bridge/PosBridge` (with an in-memory store).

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
is physical px per CSS px, so display density does not change it. Verify `window.innerWidth` on the real device.

## Bridge

```
page JS ──window.electronAPI──▶ bridge-shim.js ──PurimNative (@JavascriptInterface)──▶ PosBridge.kt
        ◀── Promise resolved ── window.__purimNativeResolve(callbackId, json) ◀── evaluateJavascript
```

- `assets/bridge-shim.js` builds `window.electronAPI` with the `desktop/preload.js` shape: `isDesktop: true`,
  `platform: 'android'`, `printCapabilities: { labelPages: 0 }`, sync `getTerminalId` / `setTerminalId`, and
  Promise-returning `getAppVersion`, `getPrinters`, `printSilent`, `kickDrawer`, `getConfig`, `saveConfig`,
  `reloadApp`, `checkAppUpdate`, `installAppUpdate`, plus `customerDisplay: { available, publish, send, onEvent }`.
  The object is frozen and the script is idempotent.
- Every async method goes through one dispatcher, `PurimNative.call(method, argsJson, callbackId)`, which looks the
  method up in a `Map<String, BridgeHandler>` (`PosBridge.coreHandlers`). Adding a native feature = adding or
  replacing one map entry. A handler replies `BridgeResult.ok(value)` (Promise resolves) or `BridgeResult.error`
  (Promise rejects).
- Terminal id: same validation as `desktop/main.js` (`^[A-Za-z0-9_-]{8,100}$`), stored in SharedPreferences.
- Not implemented yet (resolve `{ success: false, failureReason: 'ยังไม่รองรับ' }`, `getPrinters` → `[]`):
  printing, cash drawer, app update. Customer display: `available()` is `false`, `publish` / `send` are logged
  no-ops; events for `onEvent` arrive through `window.__purimDisplayEvent(json)`.

### Origin lock

- `OriginRule.forServer(base)` = exactly `scheme://host:port` of the configured server (default port written out).
- The shim is injected with `WebViewCompat.addDocumentStartJavaScript(webView, shim, rules)` (AndroidX WebKit), so it
  runs before page scripts and only on that origin. If the device's WebView lacks
  `WebViewFeature.DOCUMENT_START_SCRIPT`, the fallback evaluates the shim from `onPageStarted`, only when the URL's
  origin matches; it may then run after the page's first scripts (the web app reads `electronAPI` lazily).
- `addJavascriptInterface` exposes `PurimNative` to every page the WebView shows, so every `PosBridge` method also
  refuses (null / false / no reply) unless the current main-frame URL is on the server origin, and replies are only
  evaluated while the page is still on that origin.
- Main-frame navigations off the server origin are blocked. Limitation: a cross-origin `<iframe>` inside a server page
  would also see `PurimNative` (Android cannot tell frames apart there); the server's pages embed none.
- Cleartext: `network_security_config.xml` cannot express IP ranges, so the base config permits cleartext and the
  rule is enforced in code: `ServerConfig.isCleartextAllowed` (http only to 10/8, 172.16/12, 192.168/16, 127/8,
  `localhost`, single-label PC names, `*.local`). The setup screen refuses an `http://` address outside the LAN and
  the WebView blocks any cleartext request to a non-LAN host.
