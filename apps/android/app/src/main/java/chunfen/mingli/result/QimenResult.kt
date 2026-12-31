package chunfen.mingli.result

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * 奇门结果：payload 里界面要用的字段。
 *
 * 九宫、局首信息与定调是核心数据，缺了判为不可解析。
 */
data class QimenResult(
    /** 按洛书 4、9、2 / 3、5、7 / 8、1、6 排好 */
    val board: List<QimenCell>,
    val meta: QimenMeta,
    val chartTitle: String,
    val juMethod: String,
    val timeVoid: String,
    val dayVoid: String,
    val disclaimer: String,
    val stance: QimenStance,
    val overall: String,
    val risks: List<String>,
    val actions: List<String>,
    val timing: List<TimingWindow>,
    val summary: String,
) {
    /** 如「阴遁六局」 */
    val juText: String
        get() {
            val number = meta.ju.filter { it.isDigit() }.toIntOrNull()
            val name = number?.let { "一二三四五六七八九".getOrNull(it - 1)?.toString() } ?: meta.ju.removeSuffix("局")
            return "${meta.dun}${name}局"
        }

    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        private val LUOSHU_ORDER = listOf(4, 9, 2, 3, 5, 7, 8, 1, 6)

        fun parse(payload: String): QimenResult? {
            val raw = runCatching { json.decodeFromString(Payload.serializer(), payload) }.getOrNull() ?: return null
            val base = raw.baseResult ?: return null
            val meta = base.chartMeta ?: return null
            val stance = raw.stance ?: return null
            val byNumber = base.board.associateBy { it.luoshu }
            val board = LUOSHU_ORDER.mapNotNull { byNumber[it] }
            if (board.size != 9) return null
            return QimenResult(
                board = board,
                meta = meta,
                chartTitle = base.chartTitle,
                juMethod = base.juMethod,
                timeVoid = base.timeKongWang,
                dayVoid = base.dayKongWang,
                disclaimer = base.disclaimer,
                stance = stance,
                overall = raw.strategyOverview?.overallAssessment.orEmpty(),
                risks = raw.strategyOverview?.riskAlerts.orEmpty(),
                actions = raw.strategyOverview?.actionSuggestions.orEmpty(),
                timing = raw.timingWindows,
                summary = raw.chartSummary,
            )
        }

        @Serializable
        private data class Payload(
            val baseResult: Base? = null,
            val stance: QimenStance? = null,
            val strategyOverview: Strategy? = null,
            val timingWindows: List<TimingWindow> = emptyList(),
            val chartSummary: String = "",
        )

        @Serializable
        private data class Base(
            val chartTitle: String = "",
            val juMethod: String = "",
            val chartMeta: QimenMeta? = null,
            val board: List<QimenCell> = emptyList(),
            val timeKongWang: String = "",
            val dayKongWang: String = "",
            val disclaimer: String = "",
        )

        @Serializable
        private data class Strategy(
            val overallAssessment: String = "",
            val riskAlerts: List<String> = emptyList(),
            val actionSuggestions: List<String> = emptyList(),
        )
    }
}

@Serializable
data class QimenMeta(
    val dun: String,
    val ju: String,
    val horsePosition: String = "",
    val valueSymbol: String = "",
    val valueDoor: String = "",
    val xunshou: String = "",
    val riGan: String = "",
    val shiGan: String = "",
    val trueSolarTime: String = "",
    val timeCorrectionSummary: String = "",
)

@Serializable
data class QimenStance(val level: String, val label: String, val reasons: List<String> = emptyList())

@Serializable
data class StemPattern(val name: String, val text: String = "", val description: String = "")

@Serializable
data class TimingWindow(val period: String = "", val guidance: String = "")

@Serializable
data class QimenCell(
    val palace: String,
    val luoshu: Int,
    val direction: String = "",
    val god: String = "",
    val star: String = "",
    val door: String = "",
    val heavenStem: String = "",
    val earthStem: String = "",
    val hiddenStem: String? = null,
    val earthGod: String? = null,
    val wuxing: String = "",
    val isValueSymbol: Boolean = false,
    val isValueDoor: Boolean = false,
    val isVoid: Boolean = false,
    val isDayVoid: Boolean = false,
    val isHorse: Boolean = false,
    val isGrave: Boolean = false,
    val isPunishment: Boolean = false,
    val isDoorPressure: Boolean = false,
    val jiGanStem: String? = null,
    val tenStemPattern: StemPattern? = null,
    val jiTenStemPattern: StemPattern? = null,
    val patterns: List<String> = emptyList(),
)

/** 格内标记与它的色调 */
fun allMarks(cell: QimenCell): List<Pair<String, String>> = listOfNotNull(
    ("值符" to "gold").takeIf { cell.isValueSymbol },
    ("值使" to "gold").takeIf { cell.isValueDoor },
    ("○空" to "rose").takeIf { cell.isVoid },
    ("马" to "violet").takeIf { cell.isHorse },
    ("刑" to "dim").takeIf { cell.isPunishment },
    ("墓" to "dim").takeIf { cell.isGrave },
    ("迫" to "dim").takeIf { cell.isDoorPressure },
    cell.jiGanStem?.takeIf { it.isNotEmpty() }?.let { "寄$it" to "dim" },
)

/** 超过三项时列前两项及余数 */
fun cellMarks(cell: QimenCell): List<Pair<String, String>> {
    val all = allMarks(cell)
    return if (all.size > 3) all.take(2) + ("+${all.size - 2}" to "dim") else all
}

/** 开休生吉、惊死伤凶、杜景中 */
fun doorTone(door: String): String = when {
    door.any { it in "开休生" } -> "good"
    door.any { it in "惊死伤" } -> "bad"
    else -> "mid"
}

/** `说明：时间` 拆开；没有冒号时整段当时间 */
fun splitPeriod(period: String): Pair<String, String> {
    val at = period.indexOf('：')
    return if (at < 0) "" to period else period.take(at) to period.drop(at + 1)
}

private val PALACE_MENTION = Regex("[乾兑离震巽坎艮坤][一二三四六七八九]宫")

/** 文字里提到的宫名：起始位置、名称、洛书数 */
fun palaceMentions(text: String, board: List<QimenCell>): List<Triple<Int, String, Int>> =
    PALACE_MENTION.findAll(text).mapNotNull { match ->
        board.firstOrNull { it.palace == match.value }?.let { Triple(match.range.first, match.value, it.luoshu) }
    }.toList()
