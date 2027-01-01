import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val localProps = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

@Suppress("UNCHECKED_CAST")
val updateCfg: Map<String, String> = run {
    val file = rootProject.file("../src/shared/update-config.json")
    if (file.exists()) JsonSlurper().parse(file) as Map<String, String> else emptyMap()
}
val defaultUpdateEndpoint = updateCfg["endpoint"].orEmpty().replace("\"", "\\\"")
val defaultUpdatePublicKey = updateCfg["publicKey"].orEmpty().replace("\"", "\\\"")

android {
    namespace = "dev.pidesk.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.pidesk.mobile"
        minSdk = 26
        targetSdk = 35
        versionCode = 12
        versionName = "0.5.10"
        buildConfigField("String", "UPDATE_ENDPOINT", "\"$defaultUpdateEndpoint\"")
        buildConfigField("String", "UPDATE_PUBLIC_KEY", "\"$defaultUpdatePublicKey\"")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        create("release") {
            val storePath = localProps.getProperty("release.storeFile")
                ?: System.getenv("PIDESK_ANDROID_KEYSTORE")
            val storePass = localProps.getProperty("release.storePassword")
                ?: System.getenv("PIDESK_ANDROID_STORE_PASSWORD")
            val alias = localProps.getProperty("release.keyAlias")
                ?: System.getenv("PIDESK_ANDROID_KEY_ALIAS")
                ?: "pidesk"
            val keyPass = localProps.getProperty("release.keyPassword")
                ?: System.getenv("PIDESK_ANDROID_KEY_PASSWORD")
                ?: storePass
            if (!storePath.isNullOrBlank() && !storePass.isNullOrBlank()) {
                storeFile = file(storePath)
                storePassword = storePass
                keyAlias = alias
                keyPassword = keyPass
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            val releaseSign = signingConfigs.getByName("release")
            if (releaseSign.storeFile != null) {
                signingConfig = releaseSign
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.navigation:navigation-compose:2.8.5")
    implementation("androidx.webkit:webkit:1.12.1")

    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")

    // Offline QR scanning without Google Play Services.
    implementation("androidx.camera:camera-core:1.4.1")
    implementation("androidx.camera:camera-camera2:1.4.1")
    implementation("androidx.camera:camera-lifecycle:1.4.1")
    implementation("androidx.camera:camera-view:1.4.1")
    implementation("com.google.zxing:core:3.5.3")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
}
