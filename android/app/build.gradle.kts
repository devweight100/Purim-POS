plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

// Release version: -PpurimVersion=1.5.20 (or env PURIM_VERSION, set by .github/workflows/release.yml from the tag),
// else the desktop app's version, which is what the Windows build uses when no tag is given.
// versionCode = X*10000 + Y*100 + Z (same rule as android-version.json).
val purimVersion: String = (
    providers.gradleProperty("purimVersion").orNull
        ?: providers.environmentVariable("PURIM_VERSION").orNull
        ?: Regex("\"version\"\\s*:\\s*\"(\\d+\\.\\d+\\.\\d+)\"").find(rootProject.file("../desktop/package.json").takeIf { it.exists() }?.readText() ?: "")?.groupValues?.get(1)
        ?: "0.1.0"
    ).trim().removePrefix("v")
val purimVersionCode: Int = purimVersion.split('.').let { p ->
    require(p.size == 3 && p.all { it.toIntOrNull() != null } && p[1].toInt() < 100 && p[2].toInt() < 100) { "Version must look like 1.5.20 (got '$purimVersion')" }
    p[0].toInt() * 10000 + p[1].toInt() * 100 + p[2].toInt()
}

// Release signing comes from the environment only (release.yml decodes the keystore from a GitHub secret into
// RUNNER_TEMP); without all four values the release build stays unsigned and debug builds are unaffected.
val signingEnv = listOf("ANDROID_KEYSTORE_FILE", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD")
    .associateWith { providers.environmentVariable(it).orNull }
val hasReleaseSigning = signingEnv.values.all { !it.isNullOrBlank() }

android {
    namespace = "com.purim.pos"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.purim.pos"
        minSdk = 28
        targetSdk = 35
        versionCode = purimVersionCode
        versionName = purimVersion
    }

    if (hasReleaseSigning) {
        signingConfigs {
            create("release") {
                storeFile = file(signingEnv.getValue("ANDROID_KEYSTORE_FILE")!!)
                storePassword = signingEnv.getValue("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = signingEnv.getValue("ANDROID_KEY_ALIAS")
                keyPassword = signingEnv.getValue("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (hasReleaseSigning) signingConfig = signingConfigs.getByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.webkit)
    // Sunmi built-in printer AIDL wrapper (Apache-2.0, Maven Central); see android/README.md "Printers"
    implementation(libs.sunmi.printerlibrary)
    testImplementation(libs.junit)
    // android.jar only has stubs of org.json; the JVM tests need the real implementation
    testImplementation(libs.org.json)
}
