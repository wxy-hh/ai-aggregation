// 安卓工程根构建脚本。版本集中在这里，模块只声明插件不带版本。
//
// AGP 8.13.2 是首个能解析本机 `platforms/android-37.0` 目录命名的版本：
// AGP 8.9.x 找 `platforms;android-37`，而 SDK 里装的是带 minor 版本的新式命名。
// 相应地 Gradle 要 8.13+（AGP 8.13 的最低要求）。
plugins {
    id("com.android.application") version "8.13.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}
