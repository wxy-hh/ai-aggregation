package chunfen.mingli.result

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * 八字结果：payload 里界面要用的字段。
 *
 * 四柱、五行与校正时间是核心数据，缺了就判为不可解析；其余说明缺哪段就不显示哪段。
 */
data class BaziResult(
    val correct: CorrectedTime,
    val basisPillars: List<BasisPillar>,
    val pillarTooltips: List<String>,
    val elements: List<ElementShare>,
    val tenGods: List<TenGod>,
    val balance: String?,
    val highlights: List<Highlight>,
    val coreTone: CoreTone?,
    val lifeDimensions: List<LifeDimension>,
    val tenGodDomains: List<TenGodDomain>,
    val modules: List<Module>,
    val timeline: List<YearReading>,
    val shenShaNotes: List<ShenShaNote>,
    val decades: List<Decade>,
    val childLimit: ChildLimit?,
    val analysis: Analysis?,
    val solarTerms: List<SolarTerm>,
) {
    val pillars: List<BasisPillar> get() = basisPillars

    data class Decade(val fortune: DecadeFortune, val insight: DecadeInsight?)

    companion object {
        private val json = Json { ignoreUnknownKeys = true }

        /** 不是合法 JSON 或缺核心数据时返回 null，不拿别的数据补 */
        fun parse(payload: String): BaziResult? {
            val raw = runCatching { json.decodeFromString(Payload.serializer(), payload) }.getOrNull() ?: return null
            val basis = raw.baziBasis ?: return null
            val correct = raw.correct ?: return null
            val pillars = basis.pillars.takeIf { it.size == 4 } ?: return null
            val tooltips = raw.pillars.takeIf { it.size == 4 } ?: return null
            if (basis.elementStats.size != 5 || raw.elements.size != 5) return null
            val insights = basis.decadeFortuneInsights.associateBy { it.index }
            return BaziResult(
                correct = correct,
                basisPillars = pillars,
                pillarTooltips = tooltips.map { it.tooltip },
                elements = basis.elementStats,
                tenGods = raw.tenGods,
                balance = raw.balanceInsight?.tooltip,
                highlights = raw.patternHighlights,
                coreTone = raw.coreTone,
                lifeDimensions = raw.lifeDimensions,
                tenGodDomains = raw.tenGodDomains,
                modules = listOfNotNull(
                    raw.modules?.career,
                    raw.modules?.love,
                    raw.modules?.wealth,
                    raw.modules?.health,
                    raw.modules?.personality,
                ),
                timeline = raw.timeline,
                shenShaNotes = basis.shenShaNotes,
                decades = basis.decadeFortunes.map { Decade(it, insights[it.index]) },
                childLimit = basis.childLimit,
                analysis = basis.analysis,
                solarTerms = listOfNotNull(basis.solarTerms?.previous, basis.solarTerms?.active, basis.solarTerms?.next),
            )
        }

        @Serializable
        private data class Payload(
            val correct: CorrectedTime? = null,
            val baziBasis: Basis? = null,
            val pillars: List<PillarText> = emptyList(),
            val elements: List<PillarElement> = emptyList(),
            val tenGods: List<TenGod> = emptyList(),
            val balanceInsight: Insight? = null,
            val patternHighlights: List<Highlight> = emptyList(),
            val coreTone: CoreTone? = null,
            val lifeDimensions: List<LifeDimension> = emptyList(),
            val tenGodDomains: List<TenGodDomain> = emptyList(),
            val modules: Modules? = null,
            val timeline: List<YearReading> = emptyList(),
        )

        @Serializable
        private data class Basis(
            val pillars: List<BasisPillar> = emptyList(),
            val elementStats: List<ElementShare> = emptyList(),
            val decadeFortunes: List<DecadeFortune> = emptyList(),
            val decadeFortuneInsights: List<DecadeInsight> = emptyList(),
            val childLimit: ChildLimit? = null,
            val analysis: Analysis? = null,
            val shenShaNotes: List<ShenShaNote> = emptyList(),
            val solarTerms: SolarTerms? = null,
        )

        @Serializable
        private data class PillarText(val tooltip: String = "")

        @Serializable
        private data class PillarElement(val key: String = "")

        @Serializable
        private data class Insight(val tooltip: String? = null)

        @Serializable
        private data class Modules(
            val career: Module? = null,
            val love: Module? = null,
            val wealth: Module? = null,
            val health: Module? = null,
            val personality: Module? = null,
        )

        @Serializable
        private data class SolarTerms(
            val previous: SolarTerm? = null,
            val active: SolarTerm? = null,
            val next: SolarTerm? = null,
        )
    }
}

@Serializable
data class CorrectedTime(val year: Int, val month: Int, val day: Int, val hour: Int, val minute: Int, val summary: String = "")

@Serializable
data class BasisPillar(
    val label: String,
    val name: String,
    val stem: String,
    val branch: String,
    val stemElement: String,
    val branchElement: String,
    val stemTenGod: String = "",
    val sound: String = "",
    val hiddenStems: List<HiddenStem> = emptyList(),
)

@Serializable
data class HiddenStem(val stem: String, val type: String = "", val element: String = "", val tenGod: String = "")

@Serializable
data class ElementShare(
    val key: String,
    val label: String,
    val value: Int,
    val weight: Int = 0,
    val sources: ElementSources? = null,
)

@Serializable
data class ElementSources(val stems: Int = 0, val branches: Int = 0, val hiddenStems: Int = 0, val seasonalBonus: Int = 0)

@Serializable
data class TenGod(val label: String, val value: Int = 0, val tooltip: String = "")

@Serializable
data class Highlight(val label: String, val tooltip: String = "")

@Serializable
data class CoreTone(val tag: String = "", val headline: String = "", val description: String = "")

@Serializable
data class LifeDimension(val label: String, val level: String = "", val summary: String = "")

@Serializable
data class TenGodDomain(val label: String, val description: String = "", val positive: String = "", val negative: String = "")

/** 一段长文：正文加若干带小标题的要点 */
@Serializable
data class Words(
    val summary: String = "",
    val advantages: List<String> = emptyList(),
    val opportunities: List<String> = emptyList(),
    val risks: List<String> = emptyList(),
    val cautions: List<String> = emptyList(),
    val suggestions: List<String> = emptyList(),
    val actions: List<String> = emptyList(),
)

@Serializable
data class Module(
    val title: String = "",
    val summary: String = "",
    val advantages: List<String> = emptyList(),
    val opportunities: List<String> = emptyList(),
    val risks: List<String> = emptyList(),
    val cautions: List<String> = emptyList(),
    val suggestions: List<String> = emptyList(),
    val actions: List<String> = emptyList(),
) {
    val words get() = Words(summary, advantages, opportunities, risks, cautions, suggestions, actions)
}

@Serializable
data class YearReading(val year: Int, val title: String = "", val summary: String = "", val detail: Words? = null)

@Serializable
data class ShenShaNote(val name: String, val title: String = "", val body: String = "", val action: String = "")

@Serializable
data class DecadeFortune(
    val index: Int,
    val name: String,
    val startAge: Int,
    val endAge: Int,
    val startYear: Int,
    val endYear: Int,
    val active: Boolean = false,
)

@Serializable
data class DecadeInsight(
    val index: Int,
    val summary: String = "",
    val stemPhase: String = "",
    val branchPhase: String = "",
    val natalNotes: List<String> = emptyList(),
)

@Serializable
data class TimeText(val text: String = "")

@Serializable
data class Duration(val years: Int = 0, val months: Int = 0, val days: Int = 0)

@Serializable
data class ChildLimit(val forward: Boolean = true, val endTime: TimeText? = null, val duration: Duration? = null)

@Serializable
data class SolarTerm(val name: String, val solarTime: TimeText? = null)

@Serializable
data class Analysis(
    val strength: Strength? = null,
    val structure: Structure? = null,
    val useful: Useful? = null,
    val relations: List<Relation> = emptyList(),
    val shenSha: List<ShenSha> = emptyList(),
    val voidBranches: List<String> = emptyList(),
    val dayMasterStages: List<String> = emptyList(),
)

@Serializable
data class Strength(val deLing: Boolean = false, val deDi: Boolean = false, val deShi: Boolean = false)

@Serializable
data class Structure(val name: String = "", val formation: String = "")

@Serializable
data class Useful(val method: String = "")

@Serializable
data class Relation(val text: String = "")

@Serializable
data class ShenSha(val name: String, val positions: List<String> = emptyList())
