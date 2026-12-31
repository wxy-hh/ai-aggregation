@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package chunfen.mingli.result

import chunfen.mingli.design.isLandscapeBoard
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import chunfen.mingli.design.DetailSheet
import chunfen.mingli.design.Fold
import chunfen.mingli.design.GoldFrame
import chunfen.mingli.design.Group
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.Paragraph
import chunfen.mingli.design.ResultSection
import chunfen.mingli.design.SerifFamily
import chunfen.mingli.design.bodyStyle
import chunfen.mingli.design.serif
import chunfen.mingli.engine.BirthProfileForm

/** 宫位在 4×4 格里的位置（列、行），按地支固定 */
private val BRANCH_CELL = mapOf(
    "巳" to (0 to 0), "午" to (1 to 0), "未" to (2 to 0), "申" to (3 to 0),
    "辰" to (0 to 1), "酉" to (3 to 1),
    "卯" to (0 to 2), "戌" to (3 to 2),
    "寅" to (0 to 3), "丑" to (1 to 3), "子" to (2 to 3), "亥" to (3 to 3),
)

private val ROW_HEIGHT = 96.dp
private val GAP = 1.dp
private val CELL_BG = Color(0xFF0E1330)
private val CENTER_BG = Color(0xFF0B0F27)

private val MUTAGEN = listOf("禄", "权", "科", "忌")

private fun stemColor(stem: String): Color = when (stem) {
    "甲", "乙" -> MingliTokens.elWood
    "丙", "丁" -> MingliTokens.elFire
    "戊", "己" -> MingliTokens.elEarth
    "庚", "辛" -> MingliTokens.elMetal
    else -> MingliTokens.elWater
}

private fun groupColor(name: String): Color = when (name.removeSuffix("宫")) {
    "命" -> MingliTokens.dotSelf
    "财帛", "官禄", "田宅" -> MingliTokens.dotCareer
    "疾厄", "迁移", "福德" -> MingliTokens.dotSpirit
    else -> MingliTokens.dotFamily
}

private fun starColor(name: String): Color = MingliTokens.starColors[name] ?: MingliTokens.t3

/** 盘面内的字按 dp 固定，不随系统字号放大（点宫可看可放大的全文） */
@Composable
private fun cellStyle(size: Float, color: Color, bold: Boolean = false, serifFont: Boolean = true): TextStyle {
    val fixed = with(LocalDensity.current) { size.dp.toSp() }
    return TextStyle(
        fontSize = fixed,
        lineHeight = fixed * 1.25f,
        lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
        color = color,
        fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
        fontFamily = if (serifFont) SerifFamily else FontFamily.Default,
    )
}

/** 紫微结果：按定稿的阅读顺序自上而下 */
@Composable
fun ZiweiBody(result: ZiweiResult, form: BirthProfileForm?) {
    var selected by rememberSaveable { mutableStateOf(-1) }
    var open by remember { mutableStateOf<Int?>(null) }
    var core by remember { mutableStateOf(false) }
    val openPalace = { index: Int ->
        selected = index
        open = index
    }

    Board(result, form, selected, onPalace = openPalace, onCore = { core = true })
    val focus = result.palaces.getOrNull(selected)?.title ?: "命宫"
    Text(
        "点任一宫看全部星曜 · 中宫连线 = ${focus}的三方",
        style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3),
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().padding(top = 6.dp, start = 14.dp, end = 14.dp),
    )

    Personality(result)
    Patterns(result, openPalace)
    ResultSection("五项概览") {
        result.overview.forEach { module -> Fold(module.title, "ziwei-overview-${module.title}") { WordsBlock(module.words) } }
    }
    ResultSection("十二宫详解") {
        result.palaces.forEachIndexed { index, palace ->
            Row(
                Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(role = Role.Button) { openPalace(index) },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(palace.title, style = serif(14), modifier = Modifier.width(76.dp))
                Text(
                    palace.majorStars.joinToString("、") { it.name }.ifEmpty { "空宫" },
                    style = TextStyle(fontSize = 12.sp, color = MingliTokens.t2),
                    textAlign = TextAlign.End,
                    modifier = Modifier.weight(1f),
                )
            }
            Box(Modifier.fillMaxWidth().height(1.dp).background(MingliTokens.line))
        }
    }
    ResultSection("人际关系") {
        result.relations?.let { WordsBlock(it) } ?: Paragraph("暂无解读。", color = MingliTokens.t3)
    }
    Years(result.timeline, "ziwei")

    open?.let { index -> PalaceDetail(result, index) { open = null } }
    if (core) CoreDetail(result) { core = false }
}

/* ───────────── 盘面 ───────────── */

@Composable
private fun Board(
    result: ZiweiResult,
    form: BirthProfileForm?,
    selected: Int,
    onPalace: (Int) -> Unit,
    onCore: () -> Unit,
) {
    val taken = remember(result) {
        result.palaces.flatMap { p -> (p.majorStars + p.minorStars).map { it.name } + p.name }.joinToString("").toSet()
    }
    // 手机横屏：行高按剩余高度平分，格内只留宫名与主星
    val compact = isLandscapeBoard()
    val rowHeight = if (compact) {
        ((LocalConfiguration.current.screenHeightDp - 190) / 4).coerceIn(48, 90).dp
    } else {
        ROW_HEIGHT
    }
    // 中宫默认画命宫的三方；只有选中某宫时才给关联宫描边
    val focus = if (selected >= 0) selected else result.indexOfTitle("命宫").coerceAtLeast(0)
    val related = if (selected >= 0) result.relatives(selected).toList() else emptyList()

    GoldFrame(Modifier.padding(horizontal = 6.dp).testTag("ziwei-board")) {
        BoxWithConstraints(
            Modifier
                .fillMaxWidth()
                .height(rowHeight * 4 + GAP * 3)
                .background(MingliTokens.gold.copy(alpha = 0.2f).compositeOver(MingliTokens.bg)),
        ) {
            val cellWidth = (maxWidth - GAP * 3) / 4
            result.palaces.forEachIndexed { index, palace ->
                val (col, row) = BRANCH_CELL[palace.earthlyBranch] ?: return@forEachIndexed
                PalaceCell(
                    palace,
                    taken,
                    active = index == selected,
                    related = index in related,
                    compact = compact,
                    modifier = Modifier
                        .offset((cellWidth + GAP) * col, (rowHeight + GAP) * row)
                        .size(cellWidth, rowHeight),
                ) { onPalace(index) }
            }
            val corners = listOf(focus) + result.relatives(focus).let { listOf(it.first, it.second) }
            Center(
                result,
                form,
                anchors = corners.mapNotNull { BRANCH_CELL[result.palaces[it].earthlyBranch] },
                cellWidth = cellWidth,
                rowHeight = rowHeight,
                compact = compact,
                modifier = Modifier
                    .offset(cellWidth + GAP, rowHeight + GAP)
                    .size(cellWidth * 2 + GAP, rowHeight * 2 + GAP),
                onClick = onCore,
            )
        }
    }
}

@Composable
private fun PalaceCell(
    palace: ZiweiPalace,
    taken: Set<Char>,
    active: Boolean,
    related: Boolean,
    compact: Boolean,
    modifier: Modifier,
    onClick: () -> Unit,
) {
    val ming = palace.title == "命宫"
    val dense = palace.isBodyPalace && palace.isOriginalPalace
    val (minorCap, adjectiveCap) = cellLimits(dense, palace.minorStars.size)
    val muted = if (ming) MingliTokens.t2 else MingliTokens.t3
    val spoken = buildString {
        append("${palace.title}，${palace.heavenlyStem}${palace.earthlyBranch}，")
        append(palace.majorStars.joinToString("、") { it.name + it.brightness.orEmpty() }.ifEmpty { "空宫" })
        if (palace.isBodyPalace) append("，身宫")
        if (palace.isOriginalPalace) append("，来因宫")
        append("，大限 ${palace.stageRange.joinToString("至")} 岁")
    }
    Column(
        modifier
            .background(
                if (ming) {
                    Brush.verticalGradient(listOf(Color(0xFF2E2930), Color(0xFF1B1D30)))
                } else {
                    Brush.verticalGradient(listOf(CELL_BG, CELL_BG))
                },
            )
            .then(
                when {
                    active -> Modifier.border(1.5.dp, MingliTokens.violet)
                    related -> Modifier.border(1.dp, MingliTokens.gold.copy(alpha = 0.5f))
                    ming -> Modifier.border(1.dp, MingliTokens.gold.copy(alpha = 0.7f))
                    else -> Modifier
                },
            )
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) {
                contentDescription = spoken
                if (active) stateDescription = "已选中"
            }
            .testTag("palace-${palace.title}")
            .clipToBounds()
            .padding(horizontal = 3.dp, vertical = 2.dp),
    ) {
        val badges = @Composable {
            if (palace.isBodyPalace) Badge("身", MingliTokens.goldText)
            if (palace.isOriginalPalace) Badge("因", MingliTokens.violet)
        }
        val marked = palace.isBodyPalace || palace.isOriginalPalace
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(palace.heavenlyStem, style = cellStyle(10f, stemColor(palace.heavenlyStem), bold = true))
            // 带身因标记的格子省掉宫组圆点，给宫名让位
            if (!marked) Box(Modifier.padding(start = 1.dp).size(4.dp).clip(CircleShape).background(groupColor(palace.name)))
            Text(
                palace.name,
                style = cellStyle(11.5f, if (ming) MingliTokens.goldText else MingliTokens.t1, bold = true),
                maxLines = 1,
                softWrap = false,
            )
            if (!dense) {
                badges()
                Spacer(Modifier.weight(1f))
                Text(palace.stageRange.firstOrNull()?.toString().orEmpty(), style = cellStyle(10f, muted, serifFont = false), maxLines = 1)
            }
        }
        if (dense) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(1.dp)) {
                badges()
                Spacer(Modifier.weight(1f))
                Text(palace.stageRange.joinToString("–"), style = cellStyle(10f, muted, serifFont = false), maxLines = 1)
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(3.dp), modifier = Modifier.padding(top = if (dense) 0.dp else 2.dp)) {
            if (palace.majorStars.isEmpty()) Text("空宫", style = cellStyle(10f, MingliTokens.t3))
            palace.majorStars.forEach { star ->
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(star.name, style = cellStyle(12f, starColor(star.name), bold = true))
                    star.brightness?.takeIf { it.isNotEmpty() && !compact }?.let {
                        Text(it, style = cellStyle(10f, MingliTokens.briColors[it] ?: muted))
                    }
                }
            }
        }
        if (palace.minorStars.isNotEmpty() && !compact) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                palace.minorStars.take(minorCap).forEach { Text(it.name, style = cellStyle(10f, muted)) }
                val rest = palace.minorStars.size - minorCap
                if (rest > 0) Text("+$rest", style = cellStyle(10f, muted, serifFont = false))
            }
        }
        if (palace.adjectiveStars.isNotEmpty() && !compact) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                palace.adjectiveStars.take(adjectiveCap).forEach {
                    Text(abbreviate(it.name, taken), style = cellStyle(10f, muted, serifFont = false))
                }
                val rest = palace.adjectiveStars.size - adjectiveCap
                if (rest > 0) Text("+$rest", style = cellStyle(10f, muted, serifFont = false))
            }
        }
    }
}

@Composable
private fun Badge(text: String, color: Color) {
    Text(
        text,
        style = cellStyle(10f, color, serifFont = false),
        modifier = Modifier.border(1.dp, color.copy(alpha = 0.45f), RoundedCornerShape(3.dp)),
    )
}

/** 中宫：三方连线垫在文字下面 */
@Composable
private fun Center(
    result: ZiweiResult,
    form: BirthProfileForm?,
    anchors: List<Pair<Int, Int>>,
    cellWidth: Dp,
    rowHeight: Dp,
    compact: Boolean,
    modifier: Modifier,
    onClick: () -> Unit,
) {
    val chart = result.chart
    Column(
        modifier
            .background(CENTER_BG)
            .drawBehind {
                val cw = cellWidth.toPx()
                val rh = rowHeight.toPx()
                val gap = GAP.toPx()
                // 端点 = 各宫中心投到中宫矩形上
                val points = anchors.map { (col, row) ->
                    Offset(
                        (col * (cw + gap) + cw / 2 - (cw + gap)).coerceIn(0f, size.width),
                        (row * (rh + gap) + rh / 2 - (rh + gap)).coerceIn(0f, size.height),
                    )
                }
                if (points.size == 3) {
                    val path = Path().apply {
                        moveTo(points[0].x, points[0].y)
                        lineTo(points[1].x, points[1].y)
                        lineTo(points[2].x, points[2].y)
                        close()
                    }
                    drawPath(path, MingliTokens.gold.copy(alpha = 0.05f))
                    drawPath(path, MingliTokens.gold.copy(alpha = 0.42f), style = Stroke(1.dp.toPx()))
                    points.forEachIndexed { index, point ->
                        drawCircle(MingliTokens.gold, (if (index == 0) 3.5.dp else 2.5.dp).toPx(), point)
                    }
                }
            }
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = "中宫，查看四化与三方四正" }
            .testTag("ziwei-core"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        val gender = if (form?.gender == BirthProfileForm.GENDER_FEMALE) "坤造" else "乾造"
        Text("${form?.name?.ifBlank { "本人" } ?: "本人"} · $gender", style = cellStyle(13f, MingliTokens.t1, bold = true))
        if (!compact) {
            Text(
                "阳历 ${chart.solarDate} ${ResultHeader.clock(result.correct.hour, result.correct.minute)}",
                style = cellStyle(10f, MingliTokens.t2, serifFont = false),
            )
            Text("农历 ${chart.lunarDate.substringAfter('年')} ${chart.time}", style = cellStyle(10f, MingliTokens.t2, serifFont = false))
        }
        Text(chart.fiveElementsClass, style = cellStyle(20f, MingliTokens.goldText, bold = true), modifier = Modifier.padding(vertical = 2.dp))
        val lord = SpanStyle(color = MingliTokens.t1, fontFamily = SerifFamily, fontWeight = FontWeight.Bold)
        Text(
            buildAnnotatedString {
                append("命主 ")
                withStyle(lord) { append(chart.soul) }
                append("　身主 ")
                withStyle(lord) { append(chart.body) }
            },
            style = cellStyle(11f, MingliTokens.t3, serifFont = false),
        )
        val chips = listOf(chart.sihua.lu, chart.sihua.quan, chart.sihua.ke, chart.sihua.ji)
        if (!compact) chips.chunked(2).forEachIndexed { line, pair ->
            Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                pair.forEachIndexed { column, star -> SihuaChip(line * 2 + column, star) }
            }
        }
    }
}

@Composable
private fun SihuaChip(kind: Int, star: String) {
    val (bg, ink) = listOf(
        MingliTokens.luBg to MingliTokens.luInk,
        MingliTokens.quanBg to MingliTokens.quanInk,
        MingliTokens.keBg to MingliTokens.keInk,
        MingliTokens.jiBg to MingliTokens.jiInk,
    )[kind]
    Row(
        Modifier.background(CELL_BG, RoundedCornerShape(6.dp))
            .border(1.dp, MingliTokens.line, RoundedCornerShape(6.dp))
            .padding(horizontal = 4.dp, vertical = 1.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(MUTAGEN[kind], style = cellStyle(10f, ink), modifier = Modifier.background(bg, RoundedCornerShape(3.dp)).padding(horizontal = 2.dp))
        Spacer(Modifier.width(3.dp))
        Text(star, style = cellStyle(11f, MingliTokens.t2))
    }
}

/* ───────────── 解读 ───────────── */

@Composable
private fun Personality(result: ZiweiResult) {
    val person = result.overview.firstOrNull() ?: return
    ResultSection(person.title) {
        Paragraph(person.summary)
        Box(Modifier.padding(top = 14.dp).fillMaxWidth().height(1.dp).background(MingliTokens.panelLine))
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            ProsColumn("长处", person.advantages, Modifier.weight(1f).padding(top = 10.dp, end = 10.dp))
            Box(Modifier.width(1.dp).fillMaxHeight().background(MingliTokens.panelLine))
            ProsColumn("建议", person.suggestions, Modifier.weight(1f).padding(top = 10.dp, start = 12.dp))
        }
    }
}

@Composable
private fun ProsColumn(title: String, items: List<String>, modifier: Modifier) {
    Column(modifier) {
        Text(title, style = serif(12, MingliTokens.lu))
        items.forEach { Text(it, style = bodyStyle(size = 12f), modifier = Modifier.padding(top = 6.dp)) }
    }
}

@Composable
private fun Patterns(result: ZiweiResult, onPalace: (Int) -> Unit) {
    ResultSection("命中格局") {
        if (result.patterns.isEmpty()) Paragraph("暂无格局", color = MingliTokens.t3)
        result.patterns.forEach { pattern ->
            val bar = MingliTokens.gold.copy(alpha = 0.55f)
            Column(
                Modifier
                    .padding(top = 16.dp)
                    .drawBehind { drawLine(bar, Offset(0f, 0f), Offset(0f, size.height), 2.dp.toPx()) }
                    .padding(start = 12.dp),
            ) {
                Text(pattern.name, style = serif(17, MingliTokens.goldText, spacing = 1.5f))
                Text(pattern.source, style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3))
                Paragraph(pattern.condition)
                pattern.bonus.forEach { Paragraph(it) }
                Paragraph(pattern.breakHint, color = MingliTokens.t3)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    pattern.palaces.forEach { name ->
                        val index = result.indexOfTitle(name)
                        Box(
                            Modifier
                                .heightIn(min = 44.dp)
                                .widthIn(min = 44.dp)
                                .then(if (index >= 0) Modifier.clickable(role = Role.Button) { onPalace(index) } else Modifier)
                                .padding(horizontal = 8.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                name,
                                style = TextStyle(fontSize = 12.sp, color = MingliTokens.goldText, textDecoration = TextDecoration.Underline),
                            )
                        }
                    }
                }
            }
        }
    }
}

/* ───────────── 详情 ───────────── */

@Composable
private fun PalaceDetail(result: ZiweiResult, index: Int, onDismiss: () -> Unit) {
    val palace = result.palaces[index]
    var explained by remember(index) { mutableStateOf<String?>(null) }
    DetailSheet("${palace.title} · ${palace.heavenlyStem}${palace.earthlyBranch}", onDismiss) {
        Paragraph(
            listOfNotNull(
                "身宫".takeIf { palace.isBodyPalace },
                "来因宫".takeIf { palace.isOriginalPalace },
                palace.changsheng12.ifEmpty { null },
                "大限 ${palace.stageRange.joinToString("–")} 虚岁",
            ).joinToString("　"),
            color = MingliTokens.t3,
        )
        if (palace.majorStars.isEmpty()) Text("空宫", style = serif(14, MingliTokens.gold), modifier = Modifier.padding(top = 12.dp))
        palace.majorStars.forEach { star ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp)
                    .clickable(role = Role.Button) { explained = if (explained == star.name) null else star.name }
                    .semantics { stateDescription = if (explained == star.name) "已展开" else "已收起" }
                    .testTag("star-${star.name}"),
                verticalAlignment = Alignment.Bottom,
            ) {
                Text(star.name, style = serif(24, starColor(star.name)).copy(textDecoration = TextDecoration.Underline))
                Spacer(Modifier.width(6.dp))
                Text(
                    star.brightness?.ifEmpty { null } ?: "主星",
                    style = TextStyle(fontSize = 12.sp, color = MingliTokens.briColors[star.brightness] ?: MingliTokens.t2),
                )
            }
            if (explained == star.name) Paragraph(result.glossary[star.name] ?: "暂无术语说明")
        }
        Group("辅星", listOf(palace.minorStars.joinToString("、") { it.name }.ifEmpty { "无" }))
        Group("杂曜", listOf(palace.adjectiveStars.joinToString("、") { it.name }.ifEmpty { "无" }))
        val sihua = result.chart.sihua
        val here = (palace.majorStars + palace.minorStars).map { it.name }
        Group(
            "四化",
            listOf(
                listOf(sihua.lu, sihua.quan, sihua.ke, sihua.ji)
                    .mapIndexedNotNull { i, star -> if (star in here) "${star}化${MUTAGEN[i]}" else null }
                    .joinToString("、"),
            ),
        )
        val (first, second, opposite) = result.relatives(index)
        Group(
            "三方四正",
            listOf("三方 ${result.palaces[first].title}、${result.palaces[second].title} · 对宫 ${result.palaces[opposite].title}"),
        )
        result.readingFor(palace)?.let { WordsBlock(it.words) }
    }
}

@Composable
private fun CoreDetail(result: ZiweiResult, onDismiss: () -> Unit) {
    val chart = result.chart
    DetailSheet("中宫 · ${chart.fiveElementsClass}", onDismiss) {
        Paragraph("${chart.lunarDate} ${chart.time}")
        Paragraph(chart.chineseDate)
        Paragraph("命宫在${chart.soulPalaceBranch} · 身宫在${chart.bodyPalaceBranch}")
        listOf(chart.sihua.lu, chart.sihua.quan, chart.sihua.ke, chart.sihua.ji).forEachIndexed { i, star ->
            Fold("${star}化${MUTAGEN[i]}", "ziwei-sihua-$i") { Paragraph(result.glossary["化${MUTAGEN[i]}"] ?: star) }
        }
        Group("三方四正", listOf(result.glossary["三方四正"].orEmpty()))
    }
}
