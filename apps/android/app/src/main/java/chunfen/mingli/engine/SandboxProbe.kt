package chunfen.mingli.engine

import android.content.Context
import android.os.Build
import androidx.javascriptengine.JavaScriptSandbox
import java.util.concurrent.TimeUnit

/**
 * 沙箱能力探测（方案 §7.2 第 2、3 项）。
 *
 * 记录：
 * - `JavaScriptSandbox.isSupported()` 结果
 * - 逐项 `JS_FEATURE_*` 支持情况
 * - 系统版本、ROM 标识、WebView 版本
 * - 失败原因
 */
object SandboxProbe {

    /** 方案 §7.2 要求逐项检查的沙箱特性。 */
    val FEATURES = listOf(
        JavaScriptSandbox.JS_FEATURE_WASM_COMPILATION,
        JavaScriptSandbox.JS_FEATURE_PROVIDE_CONSUME_ARRAY_BUFFER,
        JavaScriptSandbox.JS_FEATURE_PROMISE_RETURN,
        JavaScriptSandbox.JS_FEATURE_EVALUATE_FROM_FD,
        JavaScriptSandbox.JS_FEATURE_EVALUATE_WITHOUT_TRANSACTION_LIMIT,
        JavaScriptSandbox.JS_FEATURE_CONSOLE_MESSAGING,
        JavaScriptSandbox.JS_FEATURE_ISOLATE_MAX_HEAP_SIZE,
        JavaScriptSandbox.JS_FEATURE_ISOLATE_TERMINATION,
    )

    /**
     * 创建沙箱。
     *
     * 稳定版 javascriptengine（1.0.0–1.1.1）只提供 `createConnectedInstanceAsync`；
     * `createSharedSandboxAsync` / `createDedicatedSandboxAsync` 是 1.2.0-alpha01 新增的。
     * 首期用稳定版，因此**没有 API 29+ 与 API 28 的通道差异** ——
     * `createConnectedInstanceAsync` 在 API 26+ 都可用（`isSupported()` 为真时）。
     *
     * 代价：文档说同一应用只能有一个 legacy 沙箱实例，第二个会抛 IllegalStateException。
     * 探针因此全程复用一个沙箱，只在换模块时关掉 isolate。
     */
    fun createSandbox(context: Context): JavaScriptSandbox {
        val appContext = context.applicationContext
        return JavaScriptSandbox.createConnectedInstanceAsync(appContext).get(30, TimeUnit.SECONDS)
    }

    /** 采集设备与沙箱能力，写成可读文本。 */
    fun probe(context: Context): SandboxCapabilities {
        val system = linkedMapOf(
            "androidVersion" to Build.VERSION.RELEASE,
            "sdkInt" to Build.VERSION.SDK_INT.toString(),
            "device" to "${Build.MANUFACTURER} ${Build.MODEL}",
            "buildId" to Build.ID,
            "webViewVersion" to readWebViewVersion(context),
        )

        if (!JavaScriptSandbox.isSupported()) {
            return SandboxCapabilities(
                supported = false,
                features = FEATURES.associateWith { false },
                system = system,
                error = "JavaScriptSandbox.isSupported() 返回 false：当前设备的 WebView 不支持沙箱",
            )
        }

        // isFeatureSupported 是实例方法，不是静态方法 —— 必须先有沙箱实例
        val sandbox = createSandbox(context)
        val features = try {
            FEATURES.associateWith { sandbox.isFeatureSupported(it) }
        } finally {
            sandbox.close()
        }

        return SandboxCapabilities(
            supported = true,
            features = features,
            system = system,
            error = null,
        )
    }

    /** 读系统 WebView 版本 —— 沙箱能力由它提供。 */
    private fun readWebViewVersion(context: Context): String {
        return try {
            val pm = context.packageManager
            val pkg = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                "com.google.android.webview"
            } else {
                "com.android.webview"
            }
            val info = pm.getPackageInfo(pkg, 0)
            info.versionName ?: "未知"
        } catch (error: Exception) {
            "读取失败：${error.message}"
        }
    }

    /** 把能力结果渲染成人能看的报告文本。 */
    fun render(capabilities: SandboxCapabilities): String = buildString {
        appendLine("沙箱支持：${if (capabilities.supported) "是" else "否"}")
        capabilities.error?.let { appendLine("失败原因：$it") }
        appendLine("--- 沙箱特性 ---")
        capabilities.features.forEach { (name, ok) ->
            appendLine("  ${if (ok) "✔" else "✘"} $name")
        }
        appendLine("--- 设备信息 ---")
        capabilities.system.forEach { (key, value) -> appendLine("  $key = $value") }
    }
}
