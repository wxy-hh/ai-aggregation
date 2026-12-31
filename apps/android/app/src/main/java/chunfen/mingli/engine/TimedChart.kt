package chunfen.mingli.engine

import kotlinx.coroutines.withTimeoutOrNull

/** 一次排盘的上限 */
const val CHART_TIMEOUT_MS = 120_000L

/** 超时错误码 */
const val CODE_TIMEOUT = "TIMEOUT"

/** 带上限地排盘：超时会取消引擎里的计算，迟到的结果不会再回来 */
suspend fun DestinyEngine.chartWithin(
    timeoutMs: Long,
    discipline: Discipline,
    inputJson: String,
    referenceEpochMs: Long,
): ChartOutcome = withTimeoutOrNull(timeoutMs) { chart(discipline, inputJson, referenceEpochMs) }
    ?: ChartOutcome.Failed(EngineError(CODE_TIMEOUT, "已停止本次排盘，不会保存迟到的结果。资料已保留。"))
