package chunfen.mingli.result

import kotlin.math.floor
import kotlin.math.roundToInt
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * 星座结果：payload 里界面要用的字段。
 *
 * 星体落点与解读主体是核心数据；时刻不够精确时没有宫位，也不画虚构的盘。
 */
data class AstrologyResult(
    val profile: AstroProfile,
    val dataCompleteness: String,
    val houseSystem: String?,
    val planets: List<Placement>,
    val ascendant: Angle?,
    val midheaven: Angle?,
    val houses: List<House>,
    val aspects: List<Aspect>,
    val extraPoints: List<ExtraPoint>,
    val headline: String,
    val bigThreeText: Map<String, PlainAction>,
    val modules: List<LifeModule>,
    val week: Week?,
    val analysis: ChartAnalysis?,
    val copy: Map<String, PlanetCopy>,
    val notes: List<List<String>>,
    val patterns: List<String>,
) {
    val hasHouses: Boolean get() = dataCompleteness == "with-houses"

    /** 星座可确定的星体 */
    val stablePlanets: List<Placement> get() = planets.filter { isShown(it.sign, it.stability) }

    /** 两端都可确定的稳定相位 */
    val stableAspects: List<Aspect>
        get() {
            val shown = stablePlanets.map { it.body }.toSet() + listOfNotNull(
                "ascendant".takeIf { isShown(ascendant?.sign, ascendant?.stability) },
                "midheaven".takeIf { isShown(midheaven?.sign, midheaven?.stability) },
            )
            return aspects.filter { it.stability == "stable" && it.source in shown && it.target in shown }
        }

    /** 太阳、月亮、上升；不能确定的 `placement` 为 null */
    fun bigThree(): List<BigThree> = listOf("sun", "moon", "ascendant").map { key ->
        val placement = if (key == "ascendant") {
            ascendant?.takeIf { isShown(it.sign, it.stability) }
                ?.let { Placement("ascendant", it.sign, it.degree, null, false, it.stability) }
        } else {
            stablePlanets.firstOrNull { it.body == key }
        }
        BigThree(key, placement, bigThreeText[key])
    }

    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        fun isShown(sign: String?, stability: String?): Boolean = sign != null && (stability == "stable" || stability == "signOnly")

        fun parse(payload: String): AstrologyResult? {
            val raw = runCatching { json.decodeFromString(Payload.serializer(), payload) }.getOrNull() ?: return null
            val facts = raw.facts ?: return null
            val report = raw.report ?: return null
            val headline = report.headline?.text ?: return null
            if (facts.planets.isEmpty()) return null
            return AstrologyResult(
                profile = raw.profile ?: return null,
                dataCompleteness = facts.dataCompleteness,
                houseSystem = facts.houseSystem,
                planets = facts.planets,
                ascendant = facts.angles?.ascendant,
                midheaven = facts.angles?.midheaven,
                houses = facts.houses.orEmpty(),
                aspects = facts.aspects,
                extraPoints = facts.extraPoints?.values?.toList().orEmpty(),
                headline = headline,
                bigThreeText = report.bigThree.mapNotNull { (key, value) -> value?.let { key to it } }.toMap(),
                modules = report.modules,
                week = report.transits,
                analysis = raw.analysis,
                copy = raw.copy,
                notes = raw.notes.filter { it.size == 2 },
                patterns = raw.patterns,
            )
        }

        @Serializable
        private data class Payload(
            val profile: AstroProfile? = null,
            val facts: Facts? = null,
            val report: Report? = null,
            val analysis: ChartAnalysis? = null,
            val copy: Map<String, PlanetCopy> = emptyMap(),
            val notes: List<List<String>> = emptyList(),
            val patterns: List<String> = emptyList(),
        )

        @Serializable
        private data class Facts(
            val dataCompleteness: String = "",
            val houseSystem: String? = null,
            val planets: List<Placement> = emptyList(),
            val angles: Angles? = null,
            val houses: List<House>? = null,
            val aspects: List<Aspect> = emptyList(),
            val extraPoints: Map<String, ExtraPoint>? = null,
        )

        @Serializable
        private data class Angles(val ascendant: Angle? = null, val midheaven: Angle? = null)

        @Serializable
        private data class Report(
            val headline: Headline? = null,
            val bigThree: Map<String, PlainAction?> = emptyMap(),
            val modules: List<LifeModule> = emptyList(),
            val transits: Week? = null,
        )

        @Serializable
        private data class Headline(val text: String = "")
    }
}

data class BigThree(val key: String, val placement: Placement?, val text: PlainAction?)

@Serializable
data class AstroProfile(
    val name: String? = null,
    val birthDate: AstroDate,
    val birthTime: AstroTime? = null,
    val timeRange: AstroRange? = null,
    val timePrecision: String = "accurate",
    val city: String = "",
    val localTimeDisambiguation: String? = null,
)

@Serializable
data class AstroDate(val year: Int, val month: Int, val day: Int)

@Serializable
data class AstroTime(val hour: Int, val minute: Int)

@Serializable
data class AstroRange(val localStart: String, val localEnd: String)

@Serializable
data class Placement(
    val body: String,
    val sign: String? = null,
    val degree: Double? = null,
    val house: Int? = null,
    val retrograde: Boolean? = null,
    val stability: String = "",
)

@Serializable
data class Angle(val sign: String? = null, val degree: Double? = null, val longitude: Double? = null, val stability: String = "")

@Serializable
data class House(val number: Int, val sign: String, val cuspDegree: Double)

@Serializable
data class Aspect(val source: String, val target: String, val type: String, val orb: Double? = null, val stability: String = "")

@Serializable
data class ExtraPoint(
    val label: String = "",
    val sign: String? = null,
    val degreeInSign: Double? = null,
    val house: Int? = null,
    val stability: String = "",
)

@Serializable
data class PlainAction(val plain: String = "", val action: String = "")

@Serializable
data class Weekly(val opportunity: String = "", val caution: String = "")

@Serializable
data class LifeModule(
    val id: String = "",
    val title: String = "",
    val summary: String = "",
    val tags: List<String> = emptyList(),
    val scenario: String? = null,
    val weekly: Weekly? = null,
    val action: String = "",
)

@Serializable
data class KeyAspect(val refKey: String = "", val energy: String = "", val life: String = "", val practice: String = "")

@Serializable
data class Week(
    val weekRange: String = "",
    val transitNote: String = "",
    val opportunity: String = "",
    val caution: String = "",
    val action: String = "",
    val keyAspects: List<KeyAspect> = emptyList(),
)

@Serializable
data class ChartAnalysis(
    val elementPercents: Map<String, Double> = emptyMap(),
    val modePercents: Map<String, Double> = emptyMap(),
    val dominantElement: String = "",
    val dominantMode: String = "",
)

@Serializable
data class PlanetCopy(val plain: String = "", val house: String? = null)

val ZODIAC_KEYS = listOf(
    "aries", "taurus", "gemini", "cancer", "leo", "virgo",
    "libra", "scorpio", "sagittarius", "capricorn", "aquarius", "pisces",
)

private val ZODIAC_NAMES = "白羊 金牛 双子 巨蟹 狮子 处女 天秤 天蝎 射手 摩羯 水瓶 双鱼".split(' ')

fun signName(key: String?): String = ZODIAC_NAMES.getOrNull(ZODIAC_KEYS.indexOf(key)) ?: "未确定"

private val BODY_NAMES = mapOf(
    "sun" to "太阳", "moon" to "月亮", "mercury" to "水星", "venus" to "金星", "mars" to "火星",
    "jupiter" to "木星", "saturn" to "土星", "uranus" to "天王星", "neptune" to "海王星", "pluto" to "冥王星",
    "ascendant" to "上升", "midheaven" to "天顶",
)

fun bodyName(key: String): String = BODY_NAMES[key] ?: key

private val ASPECT_NAMES = mapOf(
    "conjunction" to "合相", "sextile" to "六合", "square" to "刑相", "trine" to "拱相", "opposition" to "对冲",
)

fun aspectName(type: String): String = ASPECT_NAMES[type] ?: type

/** 星座内度分，如 `14°31′`；进位满 30° 归零 */
fun degreeLabel(value: Double?): String {
    if (value == null) return ""
    val minutes = ((value % 30 + 30) % 30 * 60).roundToInt() % (30 * 60)
    return "%d°%02d′".format(minutes / 60, minutes % 60)
}

/** 黄道绝对经度 */
fun longitudeOf(sign: String, degree: Double): Double = ZODIAC_KEYS.indexOf(sign) * 30 + degree

/** 屏幕角：上升点在左（180°），黄经逆时针增长 */
fun screenAngle(longitude: Double, ascendant: Double): Double = ((180 - (longitude - ascendant)) % 360 + 360) % 360

/** 所有星体共用一条轨道：按角度两两推开，直到相邻间隔不小于 [minGap]，保持环上次序 */
fun spreadAngles(items: List<Pair<String, Double>>, minGap: Double): Map<String, Double> {
    if (items.size < 2) return items.toMap()
    val sorted = items.sortedBy { it.second }
    val keys = sorted.map { it.first }
    val angles = sorted.map { it.second }.toDoubleArray()
    repeat(2000) {
        var moved = false
        for (i in angles.indices) {
            val next = (i + 1) % angles.size
            val distance = if (i == angles.lastIndex) angles[next] + 360 - angles[i] else angles[next] - angles[i]
            val lack = minGap - distance
            if (lack > 0.001) {
                angles[i] -= lack / 2
                angles[next] += lack / 2
                moved = true
            }
        }
        if (!moved) return keys.zip(angles.toList()).toMap()
    }
    return keys.zip(angles.toList()).toMap()
}

/** 百分比显示 */
fun percent(value: Double?): Int = floor((value ?: 0.0) * 100 + 0.5).toInt()
