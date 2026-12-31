import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
    id("app.cash.sqldelight")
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
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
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

    // 工单 08：界面用 Compose 写
    buildFeatures {
        compose = true
    }

    // JS Bundle 属于不需要压缩的资源，但先排除在 shrinkResources 之外，
    // 避免后续开启 minify 时误删引擎脚本
    androidResources {
        noCompress += listOf("js")
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

sqldelight {
    databases {
        create("Database") {
            packageName.set("chunfen.mingli.db")
            // 开了这个目录才会生成迁移校验任务；
            // 这个目录里的 .db 是入库的库结构文件 —— 迁移校验拿它当基线，不能被 .gitignore 挡掉
            schemaOutputDirectory.set(file("src/main/sqldelight/databases"))
        }
    }
}

// 生成入库的库结构文件（迁移校验的基线）：改了 .sq 就跑一次，结果要提交进版本库
val syncDatabaseSchema = tasks.register("syncDatabaseSchema") {
    group = "sqlDelight"
    description = "生成入库的库结构文件（src/main/sqldelight/databases/*.db）"
    dependsOn("generateDebugDatabaseSchema")
    // 路径在配置期求值，执行期只留纯值（配置缓存不接受脚本对象引用）
    val schemaDir = file("src/main/sqldelight/databases")
    doLast {
        val schemas = (schemaDir.listFiles() ?: emptyArray()).filter { it.name.endsWith(".db") }
        check(schemas.isNotEmpty()) {
            "库结构文件没生成：$schemaDir（生成命令：./gradlew generateDebugDatabaseSchema）"
        }
        println("库结构文件已生成，提交前确认它们在版本库里：${schemas.joinToString { it.name }}")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")

    // 工单 08：Compose 界面与导航
    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    debugImplementation("androidx.compose.ui:ui-tooling")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("androidx.navigation:navigation-compose:2.8.4")

    // JSON 编解码（信封解析、输入拼装、城市库解析）—— JVM 单测也能跑
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")

    // 安卓沙箱：跑 JS Bundle 的首选执行环境。
    // 1.1.1 是当前稳定版；createSharedSandboxAsync 等共享沙箱 API 要 1.2.0-alpha01，
    // 首期用稳定版的 createConnectedInstanceAsync（见 SandboxProbe）。
    implementation("androidx.javascriptengine:javascriptengine:1.1.1")

    // JavaScriptSandbox 的异步 API 返回 Guava 的 ListenableFuture
    implementation("com.google.guava:guava:33.4.0-android")

    // 本地库：安卓驱动 + JVM 单测用的内存驱动
    implementation("app.cash.sqldelight:android-driver:2.0.2")
    testImplementation("app.cash.sqldelight:sqlite-driver:2.0.2")
    testImplementation("junit:junit:4.13.2")

    // 仪器化测试：Compose UI 测试
    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    // Compose 测试的空闲等待走 Espresso；3.5.0 在 API 37 上会找不到
    // InputManager.getInstance（老反射路径），必须显式升到 3.7.0
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
}
