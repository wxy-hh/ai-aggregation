package chunfen.mingli.result

import chunfen.mingli.design.plateStyle
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import chunfen.mingli.design.DetailSheet
import chunfen.mingli.design.Fold
import chunfen.mingli.design.GoldFrame
import chunfen.mingli.design.Group
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.Paragraph
import chunfen.mingli.design.ResultSection
import chunfen.mingli.design.bodyStyle
import chunfen.mingli.design.serif

/** 打开着的详情 */
private sealed interface Detail {
    data class Pillar(val index: Int) : Detail
    data class Element(val index: Int) : Detail
    data class Decade(val index: Int) : Detail
}

private val LEVELS = mapOf("strong" to "强", "good" to "良", "steady" to "平", "caution" to "需留意", "weak" to "弱")

private val STEM_ELEMENT = mapOf(
    "甲" to "wood", "乙" to "wood", "丙" to "fire", "丁" to "fire", "戊" to "earth",
    "己" to "earth", "庚" to "metal", "辛" to "metal", "壬" to "water", "癸" to "water",
)

private val BRANCH_ELEMENT = mapOf(
    "子" to "water", "丑" to "earth", "寅" to "wood", "卯" to "wood", "辰" to "earth", "巳" to "fire",
    "午" to "fire", "未" to "earth", "申" to "metal", "酉" to "metal", "戌" to "earth", "亥" to "water",
)

private fun elementColor(key: String?): Color = when (key) {
    "metal" -> MingliTokens.elMetal
    "wood" -> MingliTokens.elWood
    "water" -> MingliTokens.elWater
    "fire" -> MingliTokens.elFire
    "earth" -> MingliTokens.elEarth
    else -> MingliTokens.t2
}

private fun godColor(label: String): Color = when (label) {
    "食神", "伤官" -> MingliTokens.godExpr
    "正财", "偏财" -> MingliTokens.godWealth
    "正官", "七杀" -> MingliTokens.godOrder
    "正印", "偏印" -> MingliTokens.godRes
    else -> MingliTokens.godSelf
}

private fun levelColor(level: String): Color = when (level) {
    "strong" -> MingliTokens.lu
    "good" -> MingliTokens.lvGood
    "steady" -> MingliTokens.ke
    "caution" -> MingliTokens.quan
    "weak" -> MingliTokens.ji
    else -> MingliTokens.t2
}

/** 八字结果：按定稿的阅读顺序自上而下 */
@Composable
fun BaziBody(result: BaziResult) {
    var detail by remember { mutableStateOf<Detail?>(null) }

    Pillars(result) { detail = Detail.Pillar(it) }
    Elements(result) { detail = Detail.Element(it) }
    TenGods(result)
    Decades(result) { detail = Detail.Decade(it) }
    Tone(result)
    Dimensions(result)
    Readings(result)

    when (val open = detail) {
        null -> Unit
        is Detail.Pillar -> PillarDetail(result, open.index) { detail = null }
        is Detail.Element -> ElementDetail(result.elements[open.index]) { detail = null }
        is Detail.Decade -> DecadeDetail(result.decades[open.index]) { detail = null }
    }
}

/* ───────────── 四柱 ───────────── */

private val HEAD_WIDTH = 30.dp

@Composable
private fun Pillars(result: BaziResult, onOpen: (Int) -> Unit) {
    GoldFrame(Modifier.padding(horizontal = 8.dp).testTag("bazi-pillars")) {
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max).padding(start = 4.dp, end = 4.dp, top = 6.dp, bottom = 8.dp)) {
            // 行头与各柱用同样的行高，保证对齐
            Column(Modifier.width(HEAD_WIDTH), horizontalAlignment = Alignment.CenterHorizontally) {
                Cell(LABEL_ROW) {}
                Cell(GOD_ROW) { RowHead("十神") }
                Cell(GANZHI_ROW) { RowHead("天干") }
                Cell(GANZHI_ROW) { RowHead("地支") }
                Box(Modifier.padding(top = 14.dp)) { RowHead("藏干") }
                Spacer(Modifier.weight(1f))
                Cell(SOUND_ROW) { RowHead("纳音") }
            }
            result.pillars.forEachIndexed { index, pillar -> PillarColumn(pillar, isDay = index == 2) { onOpen(index) } }
        }
    }
}

private val LABEL_ROW = 24.dp
private val GOD_ROW = 22.dp
private val GANZHI_ROW = 46.dp
private val SOUND_ROW = 24.dp

@Composable
private fun Cell(height: androidx.compose.ui.unit.Dp, content: @Composable () -> Unit) {
    Box(Modifier.height(height), contentAlignment = Alignment.Center) { content() }
}

@Composable
private fun RowHead(text: String) {
    Text(text, style = plateStyle(10f, MingliTokens.t3, serifFont = false))
}

@Composable
private fun RowScope.PillarColumn(pillar: BasisPillar, isDay: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(6.dp)
    Column(
        Modifier
            .weight(1f)
            .fillMaxHeight()
            .padding(horizontal = 2.dp)
            .clip(shape)
            .then(
                if (isDay) {
                    Modifier
                        .background(
                            Brush.verticalGradient(
                                listOf(MingliTokens.gold.copy(alpha = 0.15f), MingliTokens.gold.copy(alpha = 0.04f)),
                            ),
                        )
                        .border(1.dp, MingliTokens.gold.copy(alpha = 0.4f), shape)
                } else {
                    Modifier
                },
            )
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = "${pillar.label} ${pillar.name}，查看详情" }
            .testTag("pillar-${pillar.label}"),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Cell(LABEL_ROW) { Text(pillar.label, style = plateStyle(11f, MingliTokens.t3, serifFont = false)) }
        Cell(GOD_ROW) { Text(if (isDay) "日主" else pillar.stemTenGod, style = plateStyle(12f, MingliTokens.t1)) }
        Cell(GANZHI_ROW) { Glyph(pillar.stem, elementColor(pillar.stemElement)) }
        Cell(GANZHI_ROW) { Glyph(pillar.branch, elementColor(pillar.branchElement)) }
        Box(Modifier.padding(top = 6.dp).fillMaxWidth(0.8f).height(1.dp).background(MingliTokens.line))
        Column(Modifier.padding(top = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            pillar.hiddenStems.forEach { hidden ->
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 2.dp)) {
                    Text(hidden.stem, style = plateStyle(13f, elementColor(hidden.element)))
                    Spacer(Modifier.width(3.dp))
                    Text(
                        hidden.tenGod,
                        style = plateStyle(10f, if (hidden.type == "main") MingliTokens.t2 else MingliTokens.t3, serifFont = false),
                    )
                }
            }
        }
        Spacer(Modifier.weight(1f))
        Cell(SOUND_ROW) { Text(pillar.sound, style = plateStyle(10f, MingliTokens.t3, serifFont = false)) }
    }
}

@Composable
private fun Glyph(text: String, color: Color) {
    Text(
        text,
        style = plateStyle(36f, color).copy(shadow = Shadow(color.copy(alpha = 0.34f), Offset.Zero, blurRadius = 28f)),
    )
}

/* ───────────── 五行 ───────────── */

/** 前两名只差 1 个百分点时并列说明，不说某一行“最显眼” */
fun balanceText(text: String, elements: List<ElementShare>): String {
    val leaders = elements.sortedByDescending { it.value }.take(2)
    if (leaders.size < 2 || leaders[0].value - leaders[1].value > 1) return text
    return text.replace(
        Regex("全局以.气最显眼"),
        "本盘以" + leaders.joinToString("、") { "${it.label} ${it.value}%" } + "居前",
    )
}

private val TUBE_HEIGHT = 84.dp

@Composable
private fun Elements(result: BaziResult, onOpen: (Int) -> Unit) {
    ResultSection("五行分布", note = "虚线 = 均分 20%") {
        val top = maxOf(30, result.elements.maxOf { it.value })
        Row(Modifier.fillMaxWidth().padding(top = 14.dp)) {
            result.elements.forEachIndexed { index, element ->
                val color = elementColor(element.key)
                Column(
                    Modifier
                        .weight(1f)
                        .clickable(role = Role.Button) { onOpen(index) }
                        .semantics { contentDescription = "${element.label} ${element.value}%，查看来源" }
                        .testTag("element-${element.label}"),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text("${element.value}%", style = TextStyle(fontSize = 11.sp, color = MingliTokens.t2))
                    Box(
                        Modifier
                            .width(10.dp)
                            .height(TUBE_HEIGHT)
                            .drawBehind {
                                val radius = androidx.compose.ui.geometry.CornerRadius(size.width / 2)
                                drawRoundRect(MingliTokens.surface1, cornerRadius = radius)
                                val filled = size.height * element.value / top
                                drawRoundRect(
                                    Brush.verticalGradient(
                                        listOf(color, color.copy(alpha = 0.35f).compositeOver(MingliTokens.center)),
                                        startY = size.height - filled,
                                        endY = size.height,
                                    ),
                                    topLeft = Offset(0f, size.height - filled),
                                    size = androidx.compose.ui.geometry.Size(size.width, filled),
                                    cornerRadius = radius,
                                )
                                val mean = size.height - size.height * 20 / top
                                drawLine(
                                    MingliTokens.gold.copy(alpha = 0.55f),
                                    Offset(-size.width * 3, mean),
                                    Offset(size.width * 4, mean),
                                    strokeWidth = 1.dp.toPx(),
                                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 8f)),
                                )
                            },
                    )
                    Text(element.label, style = serif(15, color))
                }
            }
        }
        result.balance?.let { Paragraph(balanceText(it, result.elements)) }
        Paragraph("各项独立取整，合计 ${result.elements.sumOf { it.value }}%。", color = MingliTokens.t3)
    }
}

/* ───────────── 十神 ───────────── */

@Composable
private fun TenGods(result: BaziResult) {
    val shown = result.tenGods.filter { it.value > 0 }
    if (shown.isEmpty()) return
    ResultSection("十神分布", note = "占全盘比重") {
        val top = maxOf(25, shown.maxOf { it.value })
        val labelScale = LocalDensity.current.fontScale.coerceAtLeast(1f)
        Column(Modifier.padding(top = 14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            shown.forEach { god ->
                val color = godColor(god.label)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    // 标签列随字号放宽，避免两字被挤成竖排
                    Text(god.label, style = serif(12, color), maxLines = 1, modifier = Modifier.width(34.dp * labelScale))
                    Spacer(Modifier.width(8.dp))
                    Box(Modifier.weight(1f).height(4.dp).clip(RoundedCornerShape(2.dp)).background(MingliTokens.surface2)) {
                        Box(Modifier.fillMaxWidth(god.value.toFloat() / top).height(4.dp).background(color))
                    }
                    Text(
                        "${god.value}%",
                        style = TextStyle(fontSize = 11.sp, color = MingliTokens.t2),
                        textAlign = TextAlign.End,
                        modifier = Modifier.width(40.dp),
                    )
                }
            }
        }
        Row(
            Modifier.padding(top = 16.dp).horizontalScroll(rememberScrollState()),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            result.highlights.forEachIndexed { index, highlight ->
                if (index > 0) Box(Modifier.padding(horizontal = 12.dp).size(4.dp).rotate(45f).background(MingliTokens.gold.copy(alpha = 0.6f)))
                Text(highlight.label, style = serif(13, MingliTokens.goldText, spacing = 1f))
            }
        }
    }
}

/* ───────────── 大运 ───────────── */

@Composable
private fun Decades(result: BaziResult, onOpen: (Int) -> Unit) {
    if (result.decades.isEmpty()) return
    val forward = result.childLimit?.forward != false
    ResultSection("大运", note = "虚岁 · ${if (forward) "顺行" else "逆行"} · 左右滑动") {
        Row(Modifier.padding(top = 14.dp).horizontalScroll(rememberScrollState())) {
            result.decades.forEachIndexed { index, (fortune, _) ->
                val shape = RoundedCornerShape(6.dp)
                val on = fortune.active
                Column(
                    Modifier
                        .width(58.dp)
                        .heightIn(min = 44.dp)
                        .clip(shape)
                        .then(
                            if (on) {
                                Modifier.background(MingliTokens.gold.copy(alpha = 0.12f))
                                    .border(1.dp, MingliTokens.gold.copy(alpha = 0.55f), shape)
                            } else {
                                Modifier
                            },
                        )
                        .clickable(role = Role.Button) { onOpen(index) }
                        .semantics { contentDescription = "${fortune.name}大运${if (on) "，当前" else ""}" }
                        .testTag("decade-$index")
                        .padding(vertical = 6.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    val minor = TextStyle(fontSize = 10.sp, color = if (on) MingliTokens.t1 else MingliTokens.t3)
                    Text("${fortune.startAge}–${fortune.endAge}", style = minor)
                    Box(Modifier.fillMaxWidth().height(9.dp), contentAlignment = Alignment.Center) {
                        Box(Modifier.fillMaxWidth().height(1.dp).background(MingliTokens.gold.copy(alpha = 0.34f)))
                        Box(
                            Modifier.size(6.dp).rotate(45f)
                                .background(if (on) MingliTokens.gold else MingliTokens.bg)
                                .border(1.dp, MingliTokens.gold.copy(alpha = 0.7f)),
                        )
                    }
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        fortune.name.map { it.toString() }.forEach { char ->
                            Text(char, style = serif(19, elementColor(STEM_ELEMENT[char] ?: BRANCH_ELEMENT[char])))
                        }
                    }
                    Text(fortune.startYear.toString(), style = minor)
                }
            }
        }
        result.childLimit?.endTime?.let { Paragraph("实际交运于 ${it.text}。", color = MingliTokens.t3) }
    }
}

/* ───────────── 定调与五维 ───────────── */

@Composable
private fun Tone(result: BaziResult) {
    val tone = result.coreTone ?: return
    Column(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 30.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(tone.tag, style = serif(11, MingliTokens.t3, spacing = 3f))
        Text(
            tone.headline.replaceFirst("，", "，\n"),
            style = serif(20, MingliTokens.goldText, spacing = 0.8f).copy(lineHeight = 32.sp),
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 10.dp),
        )
        Text(tone.description, style = bodyStyle(), modifier = Modifier.fillMaxWidth().padding(top = 12.dp))
    }
}

@Composable
private fun Dimensions(result: BaziResult) {
    if (result.lifeDimensions.isEmpty()) return
    ResultSection("五维档位") {
        result.lifeDimensions.forEach { dimension ->
            Column(Modifier.padding(vertical = 10.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(dimension.label, style = serif(13), modifier = Modifier.weight(1f))
                    val color = levelColor(dimension.level)
                    Text(
                        LEVELS[dimension.level] ?: dimension.level,
                        style = serif(11, color, spacing = 0.8f),
                        textAlign = TextAlign.Center,
                        modifier = Modifier.border(1.dp, color.copy(alpha = 0.55f), RoundedCornerShape(3.dp))
                            .padding(horizontal = 9.dp, vertical = 2.dp),
                    )
                }
                Text(dimension.summary, style = bodyStyle(size = 12f), modifier = Modifier.padding(top = 4.dp))
            }
            Box(Modifier.fillMaxWidth().height(1.dp).background(MingliTokens.line))
        }
    }
}

/* ───────────── 延伸阅读 ───────────── */

@Composable
private fun Readings(result: BaziResult) {
    val analysis = result.analysis
    ResultSection("命局解读") {
        if (analysis != null) {
            Fold("旺衰与格局", "bazi-structure") {
                analysis.strength?.let { s ->
                    Group(
                        "日主得令、得地、得势",
                        listOf(listOf(s.deLing, s.deDi, s.deShi).joinToString(" · ") { if (it) "是" else "否" }),
                    )
                }
                Paragraph(analysis.structure?.formation.orEmpty())
                Paragraph(analysis.useful?.method.orEmpty())
                result.highlights.forEach { Group(it.label, listOf(it.tooltip)) }
            }
            Fold("干支关系与神煞", "bazi-relations") {
                // 同一关系可能落在多组柱位（且干支顺序相反），按字集合并避免重复行
                analysis.relations.distinctBy { it.text.toList().sorted() }.forEach { Paragraph(it.text) }
                Group("空亡", listOf(analysis.voidBranches.joinToString("、")))
                result.shenShaNotes.forEach { Group("${it.name} · ${it.title}", listOf(it.body, it.action)) }
            }
        }
        Fold("排盘依据", "bazi-basis") {
            Group("节气", result.solarTerms.map { "${it.name} · ${it.solarTime?.text.orEmpty()}" })
            analysis?.let { Group("十二长生", listOf(it.dayMasterStages.joinToString("　"))) }
            result.childLimit?.let { limit ->
                limit.duration?.let { d ->
                    Group(
                        "起运",
                        listOf(
                            "出生后 ${d.years} 年 ${d.months} 个月 ${d.days} 天交运 · " +
                                "${if (limit.forward) "顺排" else "逆排"}，${limit.endTime?.text.orEmpty()} 起。",
                        ),
                    )
                }
            }
        }
    }
    ResultSection("十神与生活") {
        result.tenGods.forEach { god ->
            Fold("${god.label} · ${god.value}%", "bazi-god-${god.label}") { Paragraph(god.tooltip) }
        }
        result.tenGodDomains.forEach { domain ->
            Fold(domain.label, "bazi-domain-${domain.label}") {
                Paragraph(domain.description)
                Paragraph(domain.positive)
                Paragraph(domain.negative)
            }
        }
    }
    ResultSection("五项解读") {
        if (result.modules.isEmpty()) Paragraph("暂无解读。", color = MingliTokens.t3)
        result.modules.forEach { module -> Fold(module.title, "bazi-module-${module.title}") { WordsBlock(module.words) } }
    }
    Years(result.timeline, "bazi")
}

/* ───────────── 详情 ───────────── */

@Composable
private fun PillarDetail(result: BaziResult, index: Int, onDismiss: () -> Unit) {
    val pillar = result.pillars[index]
    DetailSheet("${pillar.label} · ${pillar.name}", onDismiss) {
        Paragraph(result.pillarTooltips[index])
        Group("藏干", pillar.hiddenStems.map { "${it.stem} · ${it.tenGod}" })
        val stage = result.analysis?.dayMasterStages?.getOrNull(index)
        Group("纳音与长生", listOf(listOfNotNull(pillar.sound, stage).joinToString(" · ")))
        Group(
            "神煞",
            result.analysis?.shenSha.orEmpty().filter { pillar.label.take(1) in it.positions }.map { it.name },
        )
    }
}

@Composable
private fun ElementDetail(element: ElementShare, onDismiss: () -> Unit) {
    DetailSheet("${element.label} · ${element.value}%", onDismiss) {
        element.sources?.let {
            Paragraph("权重 ${element.weight}，其中天干 ${it.stems}、地支 ${it.branches}、藏干 ${it.hiddenStems}、月令加权 ${it.seasonalBonus}。")
        }
        Paragraph("五行按权重归一后独立取整。", color = MingliTokens.t3)
    }
}

@Composable
private fun DecadeDetail(decade: BaziResult.Decade, onDismiss: () -> Unit) {
    val (fortune, insight) = decade
    DetailSheet("${fortune.name}大运", onDismiss) {
        Paragraph("${fortune.startYear}–${fortune.endYear} · 虚岁 ${fortune.startAge}–${fortune.endAge}", color = MingliTokens.t3)
        if (insight == null) {
            Paragraph("暂无分段解读", color = MingliTokens.t3)
        } else {
            Paragraph(insight.summary)
            Paragraph(insight.stemPhase)
            Paragraph(insight.branchPhase)
            Group("与命局的关系", insight.natalNotes)
        }
    }
}
