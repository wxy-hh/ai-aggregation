package chunfen.mingli.result

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlin.math.roundToInt

/**
 * 合盘结果：payload 里界面要用的字段。
 *
 * 双方四柱与各视角的展示分是核心数据，缺了判为不可解析（不拿命盘底分顶替展示分）。
 */
data class CompatResult(
    val self: CompatPerson,
    val partner: CompatPerson,
    val partnerName: String,
    val relation: String,
    val focusTags: List<String>,
    /** 命盘底分与它的提示 */
    val baseScore: Int,
    val scoreHints: List<String>,
    val views: Map<String, CompatView>,
    val scores: Map<String, CompatScore>,
    val correct: CorrectedTime,
    val partnerCorrect: CorrectedTime?,
) {
    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /** 视角的固定顺序 */
        val RELATIONS = listOf("romance", "marriage", "friendship", "partnership")

        fun parse(payload: String): CompatResult? {
            val raw = runCatching { json.decodeFromString(Payload.serializer(), payload) }.getOrNull() ?: return null
            val facts = raw.facts ?: return null
            val report = raw.report ?: return null
            val self = report.chartFacts?.self?.takeIf { it.pillars.size == 4 } ?: return null
            val partner = report.chartFacts.partner?.takeIf { it.pillars.size == 4 } ?: return null
            if (facts.self == null || facts.partner == null) return null
            val correct = raw.correct ?: return null
            val views = RELATIONS.mapNotNull { key -> report.views[key]?.let { key to it } }.toMap()
            if (views.size != RELATIONS.size || views.keys.any { it !in raw.scores }) return null
            return CompatResult(
                self = self,
                partner = partner,
                partnerName = report.partnerDisplayName.ifBlank { "对方" },
                relation = report.relationType.takeIf { it in views } ?: RELATIONS.first(),
                focusTags = report.focusTags,
                baseScore = facts.score,
                scoreHints = facts.scoreHints,
                views = views,
                scores = raw.scores,
                correct = correct,
                partnerCorrect = raw.partnerCorrect,
            )
        }

        @Serializable
        private data class Payload(
            val facts: Facts? = null,
            val report: Report? = null,
            val scores: Map<String, CompatScore> = emptyMap(),
            val correct: CorrectedTime? = null,
            val partnerCorrect: CorrectedTime? = null,
        )

        @Serializable
        private data class Facts(
            val score: Int = 0,
            val scoreHints: List<String> = emptyList(),
            val self: Present? = null,
            val partner: Present? = null,
        )

        @Serializable
        private class Present

        @Serializable
        private data class Report(
            val relationType: String = "",
            val focusTags: List<String> = emptyList(),
            val partnerDisplayName: String = "",
            val chartFacts: ChartFacts? = null,
            val views: Map<String, CompatView> = emptyMap(),
        )

        @Serializable
        private data class ChartFacts(val self: CompatPerson? = null, val partner: CompatPerson? = null)
    }
}

@Serializable
data class CompatPillar(val label: String, val name: String, val stem: String, val branch: String)

@Serializable
data class CompatAnalysis(val strength: String = "", val useful: String = "", val method: String = "", val structure: String = "")

@Serializable
data class CompatPerson(
    val name: String = "",
    val dayMaster: String = "",
    val pillars: List<CompatPillar> = emptyList(),
    val elements: List<ElementShare> = emptyList(),
    val analysis: CompatAnalysis? = null,
)

@Serializable
data class CompatScore(val score: Int, val scoreBand: String, val band: BandCopy, val basisLines: List<String> = emptyList())

@Serializable
data class BandCopy(val title: String, val hint: String = "")

@Serializable
data class Need(val tag: String, val text: String = "", val why: String = "")

@Serializable
data class Needs(val self: List<Need> = emptyList(), val partner: List<Need> = emptyList())

@Serializable
data class Attraction(val title: String = "", val detail: String = "")

@Serializable
data class Friction(val trigger: String = "", val reaction: String = "", val action: String = "")

@Serializable
data class Dimension(val key: String, val label: String, val level: String = "", val note: String = "")

@Serializable
data class Rhythm(val `when`: String = "", val tone: String = "", val advice: String = "")

@Serializable
data class WeeklyAction(val text: String = "")

@Serializable
data class CompatView(
    val oneLiner: String = "",
    val needs: Needs = Needs(),
    val attractions: List<Attraction> = emptyList(),
    val frictions: List<Friction> = emptyList(),
    val dimensions: List<Dimension> = emptyList(),
    val rhythm: List<Rhythm> = emptyList(),
    val weeklyActions: List<WeeklyAction> = emptyList(),
    val disclaimers: List<String> = emptyList(),
)

/** 当前关心的排前面，按选中顺序；其余保持原序 */
fun sortByFocus(needs: List<Need>, focus: List<String>): List<Need> =
    needs.sortedBy { need -> focus.indexOf(need.tag).let { if (it >= 0) it else focus.size } }

/** 分数环 60 格里点亮几格 */
fun ringTicks(score: Int): Int = (score * 0.6).roundToInt().coerceIn(0, 60)
