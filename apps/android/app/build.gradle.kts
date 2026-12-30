import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 签名配置：正式签名密钥绝不进仓库。缺 keystore.properties 时走调试签名，
// 保证 `./gradlew build` 在任何机器上都能通过（工单 10 负责正式密钥）。
val keystorePropertiesFile = rootProject.file("keystore.properties")
val keystoreProperties = Properties().apply {
    if (keystorePropertiesFile.exists()) {
        keystorePropertiesFile.inputStream().use { load(it) }
    }
}
val hasReleaseKeystore = keystoreProperties.getProperty("storeFile") != null

android {
    namespace = "chunfen.mingli"
    compileSdk = 37

    defaultConfig {
        applicationId = "chunfen.mingli"
        // 方案 §11.1：与 minSdk 28 一致
        minSdk = 28
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0"
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                storeFile = rootProject.file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (hasReleaseKeystore) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    // JS Bundle 属于不需要压缩的资源，但先排除在 shrinkResources 之外，
    // 避免后续开启 minify 时误删引擎脚本
    androidResources {
        noCompress += listOf("js")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")

    // 安卓沙箱：跑 JS Bundle 的首选执行环境。
    // 1.1.1 是当前稳定版；createSharedSandboxAsync 等共享沙箱 API 要 1.2.0-alpha01，
    // 首期用稳定版的 createConnectedInstanceAsync（见 SandboxProbe）。
    implementation("androidx.javascriptengine:javascriptengine:1.1.1")

    // JavaScriptSandbox 的异步 API 返回 Guava 的 ListenableFuture
    implementation("com.google.guava:guava:33.4.0-android")
}
