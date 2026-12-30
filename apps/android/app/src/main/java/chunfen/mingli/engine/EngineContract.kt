package chunfen.mingli.engine

/**
 * 排盘引擎的输入输出契约（方案 §11.1 的「版本化输入输出协议」雏形）。
 *
 * 工单 06a 只做沙箱验证，07 搬迁后这里的实现会换成正式引擎入口。
 */

/** 一个排盘请求。字段与工单 01 黄金样例的输入侧保持一致。 */
data class ChartRequest(
    /** 模块 id：bazi / ziwei / qimen / astrology / compatibility */
    val module: String,
    /** 样例 id（工单 01 黄金样例的 case id） */
    val caseId: String,
)

/** 一个排盘结果。 */
data class ChartResult(
    val module: String,
    val caseId: String,
    /** 是否成功出盘 */
    val ok: Boolean,
    /** 与黄金样例比对是否一致（null 表示没有可比对的样例） */
    val matchesGolden: Boolean? = null,
    /** 出盘耗时（毫秒） */
    val elapsedMs: Long = 0,
    /** 失败原因或差异说明 */
    val message: String? = null,
    /** 投影结果的 JSON 文本（用于与黄金快照比对） */
    val payload: String? = null,
)

/** 沙箱执行环境的能力探测结果。 */
data class SandboxCapabilities(
    /** JavaScriptSandbox.isSupported() */
    val supported: Boolean,
    /** 逐项 JS_FEATURE_* 支持情况 */
    val features: Map<String, Boolean>,
    /** 系统信息 */
    val system: Map<String, String>,
    /** 探测过程中的失败原因 */
    val error: String? = null,
)
