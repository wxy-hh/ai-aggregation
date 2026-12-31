package chunfen.mingli.engine

import android.content.Context
import android.util.Log
import androidx.javascriptengine.JavaScriptSandbox
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * 沙箱版的排盘引擎：把请求交给 JS bundle，拿回版本信封（ADR-0097）。
 *
 * bundle 懒加载（每个学科一个 isolate），失败时给可序列化的中文错误；
 * 沙箱不可用时不做 WebView 回退（工单 06b 的结论）。
 */
class SandboxDestinyEngine(context: Context) : DestinyEngine {

    private val appContext = context.applicationContext
    private val runner = JsBundleRunner(appContext)
    private val mutex = Mutex()

    override suspend fun chart(
        discipline: Discipline,
        inputJson: String,
        referenceEpochMs: Long,
    ): ChartOutcome = withContext(Dispatchers.IO) {
        mutex.withLock {
            try {
                if (!JavaScriptSandbox.isSupported()) {
                    return@withLock ChartOutcome.Failed(
                        EngineError(
                            "SANDBOX_UNSUPPORTED",
                            "当前设备的系统组件不支持离线排盘，请更新 Android System WebView 后再试",
                        ),
                    )
                }

                val load = runner.loadBundle(discipline.bundleAsset)
                if (!load.ok) {
                    return@withLock ChartOutcome.Failed(
                        EngineError("BUNDLE_LOAD_FAILED", "引擎脚本载入失败：${load.message}"),
                    )
                }

                val outcome = runner.runChart(discipline.bundleAsset, inputJson, referenceEpochMs)
                if (!outcome.ok) {
                    return@withLock ChartOutcome.Failed(
                        EngineError("EVALUATION_FAILED", "排盘失败：${outcome.payload}"),
                    )
                }
                ChartEnvelopeParser.parse(discipline, outcome.payload)
            } catch (error: Exception) {
                // 沙箱与引擎的异常都要变成可序列化的错误，界面上给中文说明而不是卡住
                Log.i(TAG, "排盘异常：${error.javaClass.simpleName}: ${error.message}")
                ChartOutcome.Failed(
                    EngineError("ENGINE_EXCEPTION", "排盘失败：${error.message ?: error.javaClass.simpleName}"),
                )
            }
        }
    }

    /** 关掉 isolate（进程收尾或测试用） */
    fun close() = runner.close()

    companion object {
        const val TAG = "MingliEngine"
    }
}
