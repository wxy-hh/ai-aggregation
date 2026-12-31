package chunfen.mingli.engine

/**
 * 排盘学科（对应五个模块入口）。
 *
 * `bundleAsset` 是安卓 assets 里的引擎脚本名 —— 真实入口与验证入口在同一份文件里
 * （ADR-0097 决策 1）。`shortLabel` 是底部导航上的两字标签。
 */
enum class Discipline(val id: String, val label: String, val shortLabel: String, val bundleAsset: String) {
    BAZI("bazi", "八字", "八字", "bazi.iife.js"),
    ZIWEI("ziwei", "紫微斗数", "紫微", "ziwei.iife.js"),
    QIMEN("qimen", "奇门遁甲", "奇门", "qimen.iife.js"),
    ASTROLOGY("astrology", "星座寰宇", "星座", "astrology.iife.js"),
    COMPATIBILITY("compatibility", "八字合盘", "合盘", "compatibility.iife.js");

    companion object {
        fun byId(id: String): Discipline? = entries.firstOrNull { it.id == id }
    }
}

/**
 * 版本信封（ADR-0097 决策 3）：引擎返回的结果外壳。
 *
 * `payload` 是结果 JSON 文本 —— 首期不解析，09–14 各自按盘面需要取用。
 */
data class ChartEnvelope(
    val discipline: String,
    val engineVersion: String,
    val schemaVersion: Int,
    val elapsedMs: Long,
    val payload: String,
)

/** 可序列化的错误（页面直接显示 message） */
data class EngineError(val code: String, val message: String)

/** 排盘结果：成功拿信封，失败拿可序列化的错误 */
sealed interface ChartOutcome {
    data class Ok(val envelope: ChartEnvelope) : ChartOutcome
    data class Failed(val error: EngineError) : ChartOutcome
}

/**
 * 排盘引擎：页面只依赖它，不直接知道结果来自 JS 沙箱。
 *
 * 实现见 [SandboxDestinyEngine]；测试可以换成一个恒失败的实现。
 */
interface DestinyEngine {
    suspend fun chart(discipline: Discipline, inputJson: String, referenceEpochMs: Long): ChartOutcome
}
