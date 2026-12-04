plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

android {
    namespace = "com.purim.pos"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.purim.pos"
        minSdk = 28
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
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
