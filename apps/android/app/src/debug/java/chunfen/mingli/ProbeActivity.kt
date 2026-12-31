package chunfen.mingli

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import chunfen.mingli.engine.GoldenComparator
import chunfen.mingli.engine.JsBundleRunner
import chunfen.mingli.engine.SandboxProbe
import java.nio.charset.StandardCharsets

/**
 * 工单 06a 的探针界面。
 *
 * 只做两件事：把沙箱能力探测结果与五个模块的排盘比对结果显示出来。
 * 真实应用界面在工单 08（应用骨架与 Design System）。
 */
class ProbeActivity : Activity() {

    private lateinit var output: TextView
    private lateinit var runButton: Button
    private val mainHandler = Handler(Looper.getMainLooper())
    private val log = StringBuilder()

    /** 模块 id → bundle 资源名 */
    private val modules = listOf(
        "bazi" to "bazi.iife.js",
        "ziwei" to "ziwei.iife.js",
        "qimen" to "qimen.iife.js",
        "astrology" to "astrology.iife.js",
        "compatibility" to "compatibility.iife.js",
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24, 24, 24, 24)
        }

        val title = TextView(this).apply {
            text = "工单 06a · 安卓沙箱引擎探针"
            textSize = 18f
        }
        root.addView(title)

        runButton = Button(this).apply {
            text = "开始探测"
            setOnClickListener { startProbe() }
        }
        root.addView(runButton)

        output = TextView(this).apply {
            textSize = 11f
            setTextIsSelectable(true)
        }
        root.addView(
            ScrollView(this).apply {
                addView(output)
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    0,
                ).apply { weight = 1f }
            }
        )

        setContentView(root)
        appendLine("点「开始探测」运行。\n")
    }

    companion object {
        private const val TAG = "MingliProbe"
    }

    private fun startProbe() {
        runButton.isEnabled = false
        output.text = ""
        log.setLength(0)
        Thread {
            try {
                runProbe()
            } catch (error: Throwable) {
                appendLine("探测异常：${error.javaClass.simpleName}: ${error.message}")
            } finally {
                mainHandler.post { runButton.isEnabled = true }
            }
        }.start()
    }

    private fun runProbe() {
        appendLine("=== 沙箱能力 ===")
        val capabilities = SandboxProbe.probe(this)
        appendLine(SandboxProbe.render(capabilities))
        if (!capabilities.supported) {
            appendLine("\n沙箱不可用，后续模块验证跳过。")
            flush()
            return
        }

        // 记录与 wasm 相关的能力提示
        appendLine()
        appendLine("=== 关键能力判读 ===")
        appendLine(
            "WASM 编译：${if (capabilities.features["JS_FEATURE_WASM_COMPILATION"] == true) "支持（注意可能是异步 compile）" else "不支持 → 星座走不了 WASM"}"
        )
        appendLine(
            "ArrayBuffer 通道：${if (capabilities.features["JS_FEATURE_PROVIDE_CONSUME_ARRAY_BUFFER"] == true) "支持（254K WASM 可走此路）" else "不支持（只能内联，有 Binder 上限风险）"}"
        )
        appendLine(
            "Promise 返回：${if (capabilities.features["JS_FEATURE_PROMISE_RETURN"] == true) "支持" else "不支持（异步 WASM 编译取不到结果）"}"
        )
        appendLine(
            "无事务上限：${if (capabilities.features["JS_FEATURE_EVALUATE_WITHOUT_TRANSACTION_LIMIT"] == true) "支持（大 bundle 可直接求值）" else "不支持（>1MB 的 bundle 会 TransactionTooLargeException）"}"
        )
        appendLine(
            "从 FD 求值：${if (capabilities.features["JS_FEATURE_EVALUATE_FROM_FD"] == true) "支持（大 bundle 的替代通道）" else "不支持"}"
        )
        flush()

        // 星座先跑：它同时压 WASM 编译、254K 字节传入、Binder 事务三条风险
        val ordered = modules.sortedBy { if (it.first == "astrology") 0 else 1 }

        for ((moduleId, assetName) in ordered) {
            appendLine()
            appendLine("=== 模块 $moduleId ===")
            flush()

            val runner = JsBundleRunner(this)
            try {
                val load = runner.loadBundle(assetName)
                appendLine("载入：${if (load.ok) "成功" else "失败"}（${load.elapsedMs}ms） ${load.message}")
                if (!load.ok) {
                    flush()
                    continue
                }

                val caseIds = runner.listCaseIds(assetName)
                appendLine("样例：${caseIds.size} 个")
                var matched = 0
                for (caseId in caseIds) {
                    val outcome = runner.runCase(assetName, caseId)
                    if (!outcome.ok) {
                        appendLine("  ✘ $caseId → ${outcome.payload}")
                        continue
                    }
                    val expected = readAssetOrNull("golden/$moduleId-$caseId.json")
                    if (expected == null) {
                        appendLine("  ? $caseId → 无对应快照（${outcome.elapsedMs}ms）")
                        continue
                    }
                    val comparison = GoldenComparator.compare(outcome.payload, expected)
                    if (comparison.matches) {
                        matched++
                        appendLine("  ✔ $caseId 一致（${outcome.elapsedMs}ms）")
                    } else {
                        appendLine("  ✘ $caseId ${comparison.describe()}（${outcome.elapsedMs}ms）")
                    }
                }
                appendLine("小结：$matched/${caseIds.size} 与黄金快照一致")
            } finally {
                runner.close()
            }
            flush()
        }
        flush()
    }

    private fun readAssetOrNull(name: String): String? = try {
        assets.open(name).use { String(it.readBytes(), StandardCharsets.UTF_8) }
    } catch (_: Exception) {
        null
    }

    private fun appendLine(text: String = "") {
        Log.i(TAG, text)
        log.append(text).append('\n')
        flush()
    }

    private fun flush() {
        val snapshot = log.toString()
        mainHandler.post { output.text = snapshot }
    }
}
