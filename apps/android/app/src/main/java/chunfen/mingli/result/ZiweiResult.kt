package chunfen.mingli.result

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

/**
 * 紫微结果：payload 里界面要用的字段。
 *
 * 十二宫与校正时间是核心数据，缺了判为不可解析；解读缺哪段就不显示哪段。
 */
data class ZiweiResult(
    val chart: ZiweiChart,
    val correct: CorrectedTime,
    val glossary: Map<String, String>,
    val patterns: List<ZiweiPattern>,
    val overview: List<Module>,
    val palaceReadings: List<PalaceReading>,
    val relations: Words?,
    val timeline: List<YearReading>,
) {
    val palaces: List<ZiweiPalace> get() = chart.palaces

    /** 三方两宫与对宫：按宫位数组环序取偏移 4、8、6 */
    fun relatives(index: Int): Triple<Int, Int, Int> = Triple((index + 4) % 12, (index + 8) % 12, (index + 6) % 12)

    fun readingFor(palace: ZiweiPalace): PalaceReading? = palaceReadings.firstOrNull { withPalaceSuffix(it.label) == palace.title }

    fun indexOfTitle(name: String): Int = palaces.indexOfFirst { it.title == withPalaceSuffix(name) }

    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /** 五项概览的固定顺序 */
        private val OVERVIEW_KEYS = listOf("personality", "career", "wealth", "love", "health")

        fun parse(payload: String): ZiweiResult? {
            val raw = runCatching { json.decodeFromString(Payload.serializer(), payload) }.getOrNull() ?: return null
            val chart = raw.chart ?: return null
            val correct = raw.correct ?: return null
            if (chart.palaces.size != 12 || chart.palaces.map { it.earthlyBranch }.toSet().size != 12) return null
            val report = raw.report
            val overview = report?.overviewModules?.let { modules ->
                OVERVIEW_KEYS.mapNotNull { key -> modules[key]?.let { decode<Module>(it) } }
            }.orEmpty()
            return ZiweiResult(
                chart = chart,
                correct = correct,
                glossary = raw.glossary,
                patterns = report?.patterns.orEmpty(),
                overview = overview,
                palaceReadings = report?.palaceAnalysis.orEmpty(),
                relations = report?.relations,
                timeline = report?.timeline.orEmpty(),
            )
        }

        private inline fun <reified T> decode(element: JsonElement): T? =
            runCatching { json.decodeFromJsonElement<T>(element) }.getOrNull()

        @Serializable
        private data class Payload(
            val chart: ZiweiChart? = null,
            val report: Report? = null,
            val correct: CorrectedTime? = null,
            val glossary: Map<String, String> = emptyMap(),
        )

        @Serializable
        private data class Report(
            val patterns: List<ZiweiPattern> = emptyList(),
            val overviewModules: JsonObject? = null,
            val palaceAnalysis: List<PalaceReading> = emptyList(),
            val relations: Words? = null,
            val timeline: List<YearReading> = emptyList(),
        )
    }
}

fun withPalaceSuffix(name: String): String = if (name.endsWith("宫")) name else "${name}宫"

@Serializable
data class ZiweiChart(
    val solarDate: String = "",
    val lunarDate: String = "",
    val chineseDate: String = "",
    val time: String = "",
    val fiveElementsClass: String = "",
    val soul: String = "",
    val body: String = "",
    val soulPalaceBranch: String = "",
    val bodyPalaceBranch: String = "",
    val sihua: Sihua = Sihua(),
    val palaces: List<ZiweiPalace> = emptyList(),
)

@Serializable
data class Sihua(val lu: String = "", val quan: String = "", val ke: String = "", val ji: String = "")

@Serializable
data class ZiweiStar(val name: String, val brightness: String? = null)

@Serializable
data class ZiweiPalace(
    val name: String,
    val heavenlyStem: String,
    val earthlyBranch: String,
    val isBodyPalace: Boolean = false,
    val isOriginalPalace: Boolean = false,
    val majorStars: List<ZiweiStar> = emptyList(),
    val minorStars: List<ZiweiStar> = emptyList(),
    val adjectiveStars: List<ZiweiStar> = emptyList(),
    val changsheng12: String = "",
    val stageRange: List<Int> = emptyList(),
) {
    val title: String get() = withPalaceSuffix(name)
}

@Serializable
data class ZiweiPattern(
    val name: String,
    val condition: String = "",
    val bonus: List<String> = emptyList(),
    val breakHint: String = "",
    val source: String = "",
    val palaces: List<String> = emptyList(),
)

@Serializable
data class PalaceReading(
    val label: String,
    val summary: String = "",
    val advantages: List<String> = emptyList(),
    val suggestions: List<String> = emptyList(),
    val cautions: List<String> = emptyList(),
) {
    val words get() = Words(summary = summary, advantages = advantages, cautions = cautions, suggestions = suggestions)
}

/** 这几个星名缩掉首字会认不出 */
private val KEEP_FULL = setOf("天德", "咸池", "天空", "旬空", "空亡")

/**
 * 格内杂曜缩成后一截；缩后的字若与主辅星或宫名重合就保留全名
 * （[taken] 是盘上主辅星名与宫名用到的字）。
 */
fun abbreviate(name: String, taken: Set<Char>): String {
    if (name.length <= 1 || name in KEEP_FULL) return name
    val short = name.drop(1)
    return if (short.length == 1 && short[0] in taken) name else short
}

/** 一格里显示几颗辅星与杂曜：身因同宫要为标记留一行 */
fun cellLimits(dense: Boolean, minorCount: Int): Pair<Int, Int> =
    (if (dense || minorCount > 3) 2 else 3) to (if (dense) 2 else 6)
