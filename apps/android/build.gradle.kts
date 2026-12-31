// 安卓工程根构建脚本。版本集中在这里，模块只声明插件不带版本。
//
// AGP 8.13.2 是首个能解析本机 `platforms/android-37.0` 目录命名的版本：
// AGP 8.9.x 找 `platforms;android-37`，而 SDK 里装的是带 minor 版本的新式命名。
// 相应地 Gradle 要 8.13+（AGP 8.13 的最低要求）。
//
// 工单 08 起补上 Compose 编译器插件（与 Kotlin 同版本锁死）、kotlinx-serialization
// 与 SQLDelight。工具链版本基线见方案 §3.1：保持 Kotlin 2.0.21，用 Kotlin 2.0 时代的
// Compose / Navigation / SQLDelight —— 依赖试探已在 `.scratch/android-08-spike/` 实跑通过。
plugins {
    id("com.android.application") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.serialization") version "2.0.21" apply false
    id("app.cash.sqldelight") version "2.0.2" apply false
}
