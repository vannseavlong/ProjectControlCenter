plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

// The application id is the single place the Android identifier lives (mirrors apps/ios/Config.xcconfig).
// Change it BEFORE the first install — changing it later means a different app.
val appId = "app.vercel.pcclongcelot"
val defaultAppUrl = "https://pcclongcelot.vercel.app"

android {
    namespace = "app.vercel.pcclongcelot.pcc"
    compileSdk = 35

    defaultConfig {
        applicationId = appId
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        buildConfigField("String", "DEFAULT_APP_URL", "\"$defaultAppUrl\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Signing config intentionally absent — add your own keystore locally (never commit it).
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.compose.ui)
    implementation(libs.activity.compose)
    implementation(libs.glance.appwidget)
    implementation(libs.work.runtime)
    implementation(libs.security.crypto)
    implementation(libs.coroutines.android)
}
