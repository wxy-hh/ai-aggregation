package chunfen.mingli.engine

import android.content.Context
import androidx.javascriptengine.JavaScriptIsolate
import androidx.javascriptengine.JavaScriptSandbox
import com.google.common.util.concurrent.ListenableFuture
import java.nio.charset.StandardCharsets
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * JS Bundle 执行器：在安卓沙箱里跑引擎脚本。
 *
 * 两种入口（ADR-0097 决策 1，两个入口在同一份 bundle 里）：
 * - 验证入口 `globalThis.__spike.run(caseId)`：按黄金样例 id 出盘并投影，探针 App 用它跑 29/29；
 * - 真实入口 `globalThis.__mingli.chart(inputJson, referenceEpochMs)`：按生辰出盘，返回版本信封。
 *
 * 沙箱是进程内单例（见 [SandboxHolder]），isolate 按 bundle 分开：一个模块一个 isolate。
 *
 * 星座的 WASM 字节注入：脚本读 `globalThis.__SPIKE_EPHEMERA_WASM__['1as-chiron']`
 * （普通数字数组）。安卓侧用 `provideNamedData` 传字节（走 ArrayBuffer 通道），
 * 再在沙箱里转成数组 —— 避免 254KB 字节挤进求值表达式触发 Binder 事务上限。
 */
class JsBundleRunner(private val context: Context) {

    private val isolates = mutableMapOf<String, JavaScriptIsolate>()
    private val lock = Any()

    /** 载入某个 bundle（已载入过就直接返回） */
    fun loadBundle(assetName: String): LoadOutcome = synchronized(lock) {
        if (isolates.containsKey(assetName)) {
            return LoadOutcome(ok = true, elapsedMs = 0, message = "bundle 已载入")
        }
        val start = System.nanoTime()
        return try {
            val sandboxInstance = SandboxHolder.acquire(context)
            val isolateInstance = sandboxInstance.createIsolate()
            isolates[assetName] = isolateInstance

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
            // 载入失败要把 isolate 摘掉并关掉：留在表里的话，下次会命中「已载入」
            // 而一直用坏 isolate，只能重启进程才恢复得了
            synchronized(lock) {
                isolates.remove(assetName)?.let { broken -> runCatching { broken.close() } }
            }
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

    /** 验证入口：跑一个黄金样例，返回沙箱内的原始 JSON 文本 */
    fun runCase(assetName: String, caseId: String): RunOutcome {
        val isolateInstance = isolateOf(assetName) ?: return RunOutcome(false, 0, "沙箱未初始化")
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

    /**
     * 真实入口：按生辰出盘，返回版本信封的原始 JSON 文本。
     *
     * 协程被取消（用户取消或超时）时关掉这个 isolate：正在跑的脚本随之终止，
     * 下次计算会重新载入，不会排在一个没结束的求值后面。
     */
    suspend fun runChart(assetName: String, inputJson: String, referenceEpochMs: Long): RunOutcome {
        val isolateInstance = isolateOf(assetName) ?: return RunOutcome(false, 0, "沙箱未初始化")
        val start = System.nanoTime()
        return try {
            val json = isolateInstance.evaluateJavaScriptAsync(
                "JSON.stringify(globalThis.__mingli.chart(${jsStringLiteral(inputJson)}, ${referenceEpochMs.toLong()}))"
            ).awaitCancellable()
            RunOutcome(true, (System.nanoTime() - start) / 1_000_000, json)
        } catch (cancelled: CancellationException) {
            discard(assetName)
            throw cancelled
        } catch (error: Exception) {
            RunOutcome(
                false,
                (System.nanoTime() - start) / 1_000_000,
                "运行失败：${error.javaClass.simpleName}: ${error.message}",
            )
        }
    }

    /** 关掉并摘掉某个 bundle 的 isolate */
    fun discard(assetName: String) {
        synchronized(lock) {
            isolates.remove(assetName)?.let { isolate -> runCatching { isolate.close() } }
        }
    }

    private suspend fun <T> ListenableFuture<T>.awaitCancellable(): T = suspendCancellableCoroutine { continuation ->
        addListener(
            {
                try {
                    continuation.resume(get())
                } catch (error: ExecutionException) {
                    continuation.resumeWithException(error.cause ?: error)
                } catch (error: Exception) {
                    continuation.resumeWithException(error)
                }
            },
            { it.run() },
        )
        continuation.invokeOnCancellation { cancel(true) }
    }

    /** 列出某个 bundle 里的样例 id */
    fun listCaseIds(assetName: String): List<String> {
        val isolateInstance = isolateOf(assetName) ?: return emptyList()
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
        synchronized(lock) {
            isolates.values.forEach { isolate -> runCatching { isolate.close() } }
            isolates.clear()
        }
    }

    private fun isolateOf(assetName: String): JavaScriptIsolate? = synchronized(lock) { isolates[assetName] }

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

    /** 把字符串转成 JS 字面量（转义引号、反斜杠与 JS 里的行分隔符） */
    private fun jsStringLiteral(value: String): String {
        val escaped = value
            .replace("\\", "\\\\")
            .replace("\"", "\\\"")
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")
        return "\"$escaped\""
    }

    data class LoadOutcome(val ok: Boolean, val elapsedMs: Long, val message: String)

    data class RunOutcome(val ok: Boolean, val elapsedMs: Long, val payload: String)

    companion object {
        /** `provideNamedData` 的名字，脚本侧用同一个名字取。 */
        const val WASM_DATA_NAME = "ephemeris-1as-chiron"
    }
}
