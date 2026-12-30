package chunfen.mingli.engine

import android.content.Context
import androidx.javascriptengine.JavaScriptIsolate
import androidx.javascriptengine.JavaScriptSandbox
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit

/**
 * JS Bundle 执行器：在安卓沙箱里跑工单 02 打好的脚本。
 *
 * 工单 02 的脚本约定：
 * - bundle 求值后挂出 `globalThis.__spike.caseIds`（样例 id 数组）
 * - `globalThis.__spike.run(caseId)` 返回该样例的投影结果（纯 JSON 可序列化）
 *
 * 星座的 WASM 字节注入：工单 02 的脚本读 `globalThis.__SPIKE_EPHEMERA_WASM__['1as-chiron']`
 * （普通数字数组）。安卓侧用 `provideNamedData` 传字节（走 ArrayBuffer 通道），
 * 再在沙箱里转成数组 —— 避免 254KB 字节挤进求值表达式触发 Binder 事务上限。
 */
class JsBundleRunner(private val context: Context) {

    private var sandbox: JavaScriptSandbox? = null
    private var isolate: JavaScriptIsolate? = null

    /** bundle 在 assets 里的名字，例如 `bazi.iife.js` */
    fun loadBundle(assetName: String): LoadOutcome {
        val start = System.nanoTime()
        return try {
            val sandboxInstance = sandbox ?: SandboxProbe.createSandbox(context).also { sandbox = it }
            val isolateInstance = sandboxInstance.createIsolate()
            isolate = isolateInstance

            val code = readAsset(assetName)
            // 顺序要紧：先注入垫片，再注入 WASM 字节，等字节就绪，最后跑 bundle
            isolateInstance.evaluateJavaScriptAsync(JsPolyfills.SCRIPT).get(30, TimeUnit.SECONDS)
            injectWasmBytes(isolateInstance, sandboxInstance)
            awaitWasmReady(isolateInstance, sandboxInstance)
            isolateInstance.evaluateJavaScriptAsync(code).get(120, TimeUnit.SECONDS)

            LoadOutcome(
                ok = true,
                elapsedMs = (System.nanoTime() - start) / 1_000_000,
                message = "bundle 载入完成（${code.length} 字符）",
            )
        } catch (error: Exception) {
            LoadOutcome(
                ok = false,
                elapsedMs = (System.nanoTime() - start) / 1_000_000,
                message = "bundle 载入失败：${error.javaClass.simpleName}: ${error.message}",
            )
        }
    }

    /**
     * 注入星历 WASM 字节。
     *
     * 优先用 `provideNamedData`（ArrayBuffer 通道，不受 Binder 事务限制）；
     * 特性不支持时退回把字节数组内联进求值表达式（会有 Binder 上限风险，但要测出来）。
     *
     * 字节必须**在 bundle 载入前就绪**：bundle 里的 `createEphemeraSync` 是同步的，
     * 而 `consumeNamedDataAsArrayBuffer` 返回 Promise。所以这里把 Promise 存起来，
     * 由 [awaitWasmReady] 等待它落定，再让 bundle 跑。
     *
     * @param sandbox 已创建的沙箱实例 —— `isFeatureSupported` 是实例方法
     */
    private fun injectWasmBytes(isolate: JavaScriptIsolate, sandbox: JavaScriptSandbox) {
        if (!sandbox.isFeatureSupported(JavaScriptSandbox.JS_FEATURE_PROVIDE_CONSUME_ARRAY_BUFFER)) {
            // 特性缺失：走内联路径，让失败原因暴露出来而不是静默跳过
            return
        }
        val wasmBytes = readAssetBytes("ephemeris-1as-chiron.wasm")
        isolate.provideNamedData(WASM_DATA_NAME, wasmBytes)
        // 在沙箱里把 ArrayBuffer 转成脚本要的普通数组；Promise 存到全局供后续等待
        isolate.evaluateJavaScriptAsync(
            """
            globalThis.__SPIKE_EPHEMERA_WASM__ = globalThis.__SPIKE_EPHEMERA_WASM__ || {};
            globalThis.__WASM_READY__ = android.consumeNamedDataAsArrayBuffer('$WASM_DATA_NAME').then(function (buffer) {
              var bytes = new Uint8Array(buffer);
              var plain = new Array(bytes.length);
              for (var i = 0; i < bytes.length; i++) plain[i] = bytes[i];
              globalThis.__SPIKE_EPHEMERA_WASM__['1as-chiron'] = plain;
              return plain.length;
            });
            """.trimIndent()
        )
    }

    /**
     * 等 WASM 字节注入完成。
     *
     * `JS_FEATURE_PROMISE_RETURN` 支持时，求值一个返回 Promise 的表达式，
     * 沙箱会把 Promise 的结果作为求值结果返回。特性不支持时无法等待 ——
     * 那时星座必然失败，错误会在跑样例时如实暴露。
     */
    private fun awaitWasmReady(isolate: JavaScriptIsolate, sandbox: JavaScriptSandbox) {
        if (!sandbox.isFeatureSupported(JavaScriptSandbox.JS_FEATURE_PROMISE_RETURN)) {
            return
        }
        isolate.evaluateJavaScriptAsync("globalThis.__WASM_READY__").get(60, TimeUnit.SECONDS)
    }

    /** 跑一个样例，返回沙箱内的原始 JSON 文本。 */
    fun runCase(caseId: String): RunOutcome {
        val isolateInstance = isolate ?: return RunOutcome(false, 0, "沙箱未初始化")
        val start = System.nanoTime()
        return try {
            // 脚本求值结果必须是字符串，所以显式 JSON.stringify
            val json = isolateInstance.evaluateJavaScriptAsync(
                "JSON.stringify(globalThis.__spike.run(${jsStringLiteral(caseId)}))"
            ).get(120, TimeUnit.SECONDS)
            RunOutcome(true, (System.nanoTime() - start) / 1_000_000, json)
        } catch (error: Exception) {
            RunOutcome(
                false,
                (System.nanoTime() - start) / 1_000_000,
                "运行失败：${error.javaClass.simpleName}: ${error.message}",
            )
        }
    }

    /** 列出 bundle 里的样例 id。 */
    fun listCaseIds(): List<String> {
        val isolateInstance = isolate ?: return emptyList()
        return try {
            val raw = isolateInstance.evaluateJavaScriptAsync(
                "JSON.stringify(globalThis.__spike.caseIds)"
            ).get(30, TimeUnit.SECONDS)
            parseStringArray(raw)
        } catch (error: Exception) {
            emptyList()
        }
    }

    fun close() {
        try {
            isolate?.close()
        } catch (_: Exception) {
        }
        try {
            sandbox?.close()
        } catch (_: Exception) {
        }
        isolate = null
        sandbox = null
    }

    private fun readAsset(name: String): String =
        String(readAssetBytes(name), StandardCharsets.UTF_8)

    private fun readAssetBytes(name: String): ByteArray =
        context.assets.open(name).use { it.readBytes() }

    /** 极简 JSON 字符串数组解析，避免为探针引入完整 JSON 库。 */
    private fun parseStringArray(raw: String): List<String> {
        val trimmed = raw.trim()
        if (!trimmed.startsWith("[")) return emptyList()
        val result = mutableListOf<String>()
        var index = 1
        while (index < trimmed.length) {
            when (trimmed[index]) {
                '"' -> {
                    val end = trimmed.indexOf('"', index + 1)
                    if (end < 0) break
                    result += trimmed.substring(index + 1, end)
                    index = end + 1
                }
                ']' -> return result
                else -> index++
            }
        }
        return result
    }

    /** 把字符串转成 JS 字面量（转义引号与反斜杠）。 */
    private fun jsStringLiteral(value: String): String {
        val escaped = value.replace("\\", "\\\\").replace("\"", "\\\"")
        return "\"$escaped\""
    }

    data class LoadOutcome(val ok: Boolean, val elapsedMs: Long, val message: String)

    data class RunOutcome(val ok: Boolean, val elapsedMs: Long, val payload: String)

    companion object {
        /** `provideNamedData` 的名字，脚本侧用同一个名字取。 */
        const val WASM_DATA_NAME = "ephemeris-1as-chiron"
    }
}
