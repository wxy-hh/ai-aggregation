@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package chunfen.mingli.result

import chunfen.mingli.design.plateStyle
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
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

private val CELL_BG = Color(0xFF0E1330)

private fun toneColor(tone: String): Color = when (tone) {
    "good" -> MingliTokens.elWood
    "bad" -> MingliTokens.elFire
    else -> MingliTokens.elEarth
}

private fun markColor(kind: String): Color = when (kind) {
    "gold" -> MingliTokens.goldText
    "rose" -> MingliTokens.ji
    "violet" -> MingliTokens.violet
    else -> MingliTokens.t3
}

private fun stanceColor(level: String): Color = when (level) {
    "favorable" -> MingliTokens.lu
    "unfavorable", "cautious" -> MingliTokens.quan
    else -> MingliTokens.ke
}

/** 盘内的字按 dp 固定，不随系统字号放大（点宫可看可放大的全文） */
@Composable
private fun cell(size: Float, color: Color, serifFont: Boolean = true, bold: Boolean = false): TextStyle {
    val fixed = with(LocalDensity.current) { size.dp.toSp() }
    return TextStyle(
        fontSize = fixed,
        lineHeight = fixed * 1.25f,
        color = color,
        fontFamily = if (serifFont) SerifFamily else FontFamily.Default,
        fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
    )
}

/** 奇门结果：定调、九宫盘、盘局信息、评估与建议、应期、归纳与图例 */
@Composable
fun QimenBody(result: QimenResult) {
    var selected by remember { mutableStateOf<Int?>(null) }
    var open by remember { mutableStateOf<Int?>(null) }
    val openPalace = { luoshu: Int ->
        selected = luoshu
        open = luoshu
    }

    Stance(result, openPalace)
    Board(result, selected, openPalace)
    Text(
        "右上天盘干 · 右下地盘干 · 点任一宫看详情",
        style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3),
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, top = 6.dp),
    )

    ResultSection("盘局基本信息") {
        Column(Modifier.padding(top = 8.dp)) {
            InfoRow("真太阳时", result.meta.trueSolarTime)
            InfoRow("局", result.chartTitle)
            InfoRow("日干 / 时干", "日干 ${result.meta.riGan}（自身）· 时干 ${result.meta.shiGan}（所问之事）")
            InfoRow("值符 / 值使", "${result.meta.valueSymbol} · ${result.meta.valueDoor}")
            InfoRow("时空 / 日空", "${result.timeVoid} · ${result.dayVoid}")
            InfoRow("马星", result.meta.horsePosition)
        }
        Paragraph(result.meta.timeCorrectionSummary, color = MingliTokens.t3)
    }

    ResultSection("本局态势：${result.stance.label}") {
        result.stance.reasons.forEach { Linked("· $it", result, openPalace) }
        if (result.overall.isNotBlank()) {
            Fold("完整评估", "qimen-overall") {
                result.overall.split(Regex("(?<=。)(?=整体|日干|「)")).forEach { Linked(it, result, openPalace) }
            }
        }
    }
    ResultSection("风险提醒") {
        if (result.risks.isEmpty()) Paragraph("暂无", color = MingliTokens.t3)
        result.risks.forEach { Linked("· $it", result, openPalace) }
    }
    ResultSection("行动建议") {
        if (result.actions.isEmpty()) Paragraph("暂无", color = MingliTokens.t3)
        result.actions.forEachIndexed { index, action -> Paragraph("${index + 1}. $action") }
    }
    ResultSection("应期窗口") {
        if (result.timing.isEmpty()) Paragraph("暂无时间窗口", color = MingliTokens.t3)
        result.timing.forEach { window ->
            val (label, time) = splitPeriod(window.period)
            Row(Modifier.padding(top = 14.dp)) {
                Box(
                    Modifier.size(36.dp).border(1.dp, MingliTokens.gold.copy(alpha = 0.45f), CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(time.firstOrNull { it in "子丑寅卯辰巳午未申酉戌亥" }?.toString() ?: "时", style = serif(17, MingliTokens.goldText))
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(time, style = serif(13))
                    if (label.isNotEmpty()) Text(label, style = TextStyle(fontSize = 11.sp, color = MingliTokens.t3))
                    Linked(window.guidance, result, openPalace)
                }
            }
        }
    }
    ResultSection("整局归纳") {
        Fold("查看归纳", "qimen-summary") { Linked(result.summary, result, openPalace) }
    }
    Legend(result.disclaimer)

    open?.let { luoshu -> PalaceDetail(result, result.board.first { it.luoshu == luoshu }) { open = null } }
}

@Composable
private fun InfoRow(label: String, value: String) {
    Row(Modifier.padding(vertical = 3.dp)) {
        Text(label, style = TextStyle(fontSize = 12.sp, color = MingliTokens.t3), modifier = Modifier.width(88.dp))
        Text(value, style = bodyStyle(MingliTokens.t1, 12f), modifier = Modifier.weight(1f))
    }
}

/** 带宫名链接的段落：点宫名开那一宫 */
@Composable
private fun Linked(text: String, result: QimenResult, onPalace: (Int) -> Unit) {
    if (text.isBlank()) return
    val annotated = buildAnnotatedString {
        var from = 0
        palaceMentions(text, result.board).forEach { (start, name, luoshu) ->
            append(text.substring(from, start))
            withLink(
                LinkAnnotation.Clickable(
                    "palace-$luoshu",
                    TextLinkStyles(SpanStyle(color = MingliTokens.goldText, textDecoration = TextDecoration.Underline)),
                ) { onPalace(luoshu) },
            ) { append(name) }
            from = start + name.length
        }
        append(text.substring(from))
    }
    Text(annotated, style = bodyStyle(), modifier = Modifier.padding(top = 8.dp))
}

/* ───────────── 定调与九宫 ───────────── */

@Composable
private fun Stance(result: QimenResult, onPalace: (Int) -> Unit) {
    val reason = result.stance.reasons.firstOrNull().orEmpty()
    val primary = palaceMentions(reason, result.board).firstOrNull()?.third
    Row(
        Modifier
            .fillMaxWidth()
            .then(if (primary != null) Modifier.clickable(role = Role.Button) { onPalace(primary) } else Modifier)
            .padding(start = 14.dp, end = 14.dp, bottom = 8.dp)
            .testTag("qimen-stance"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val color = stanceColor(result.stance.level)
        Box(
            Modifier.size(46.dp).border(2.dp, color, RoundedCornerShape(5.dp)),
            contentAlignment = Alignment.Center,
        ) {
            Text(result.stance.label, style = plateStyle(16f, color), modifier = Modifier.width(36.dp))
        }
        Spacer(Modifier.width(12.dp))
        Text(reason, style = bodyStyle(size = 12f), modifier = Modifier.weight(1f))
    }
}

@Composable
private fun Board(result: QimenResult, selected: Int?, onPalace: (Int) -> Unit) {
    // 矮屏压低行高
    val rowHeight = ((LocalConfiguration.current.screenHeightDp - 270) / 3).coerceIn(111, 126).dp
    GoldFrame(Modifier.padding(horizontal = 8.dp).testTag("qimen-board")) {
        Column(
            Modifier.background(MingliTokens.gold.copy(alpha = 0.2f).compositeOver(MingliTokens.bg)),
            verticalArrangement = Arrangement.spacedBy(1.dp),
        ) {
            result.board.chunked(3).forEach { row ->
                Row(Modifier.fillMaxWidth().height(rowHeight), horizontalArrangement = Arrangement.spacedBy(1.dp)) {
                    row.forEach { palace ->
                        Box(Modifier.weight(1f).height(rowHeight)) {
                            if (palace.luoshu == 5) {
                                CenterCell(result, palace) { onPalace(5) }
                            } else {
                                PalaceCell(palace, palace.luoshu == selected) { onPalace(palace.luoshu) }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PalaceCell(palace: QimenCell, selected: Boolean, onClick: () -> Unit) {
    val value = palace.isValueSymbol || palace.isValueDoor
    val spoken = "${palace.palace}，${palace.god}，${palace.star}，${palace.door}，天盘${palace.heavenStem}，地盘${palace.earthStem}" +
        allMarks(palace).joinToString("") { "，${it.first}" }
    val background = when {
        value -> Brush.verticalGradient(listOf(Color(0xFF2E2930), Color(0xFF1B1D30)))
        palace.isVoid -> Brush.verticalGradient(0.38f to CELL_BG, 1f to Color(0xFF2F1938))
        else -> Brush.verticalGradient(listOf(CELL_BG, CELL_BG))
    }
    Column(
        Modifier
            .fillMaxSize()
            .background(background)
            .then(
                when {
                    selected -> Modifier.border(1.5.dp, MingliTokens.violet)
                    value -> Modifier.border(1.dp, MingliTokens.gold.copy(alpha = 0.7f))
                    else -> Modifier
                },
            )
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = spoken }
            .testTag("cell-${palace.luoshu}")
            .clipToBounds()
            .padding(horizontal = 6.dp, vertical = 4.dp),
    ) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(palace.god, style = cell(11f, MingliTokens.t2), maxLines = 1)
            Text(
                "${palace.palace.take(1)} · ${palace.direction.replace("正", "")}",
                style = cell(10f, if (value) MingliTokens.t2 else MingliTokens.t3, serifFont = false),
                maxLines = 1,
            )
        }
        Row(Modifier.fillMaxWidth().weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(palace.star, style = cell(13.5f, MingliTokens.t2), maxLines = 1)
                Text(palace.door, style = cell(20f, toneColor(doorTone(palace.door)), bold = true), maxLines = 1)
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(palace.heavenStem, style = cell(25f, MingliTokens.goldText, bold = true))
                Text(palace.earthStem, style = cell(15f, if (value) MingliTokens.t2 else MingliTokens.t3, bold = true))
            }
        }
        Row(Modifier.height(14.dp), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
            cellMarks(palace).forEach { (text, kind) -> Text(text, style = cell(10f, markColor(kind), serifFont = false), maxLines = 1) }
        }
    }
}

/** 中宫：局法、旬首、空亡与天禽寄宫 */
@Composable
private fun CenterCell(result: QimenResult, palace: QimenCell, onClick: () -> Unit) {
    Column(
        Modifier
            .fillMaxSize()
            .background(Brush.radialGradient(listOf(Color(0xFF1F2A52), Color(0xFF0B0F26))))
            .drawBehind {
                val ring = MingliTokens.gold.copy(alpha = 0.3f)
                val radius = minOf(size.width, size.height) / 2 - 8.dp.toPx()
                drawCircle(ring, radius, style = Stroke(1.dp.toPx()))
                drawCircle(
                    ring,
                    radius - 6.dp.toPx(),
                    style = Stroke(1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(3f, 14f))),
                )
            }
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = "中五宫，${result.juText}" }
            .testTag("cell-5"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(result.juText, style = cell(17f, MingliTokens.goldText, bold = true), maxLines = 1)
        listOf("旬首" to result.meta.xunshou, "时空" to result.timeVoid, "日空" to result.dayVoid).forEach { (label, value) ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("$label ", style = cell(10f, MingliTokens.t2, serifFont = false))
                Text(value, style = cell(12f, MingliTokens.t1))
            }
        }
        Text("${palace.star} ${palace.heavenStem}/${palace.earthStem}", style = cell(10f, MingliTokens.t2, serifFont = false))
    }
}

/* ───────────── 图例与详情 ───────────── */

@Composable
private fun Legend(disclaimer: String) {
    ResultSection("图例") {
        InfoRow("八门", "开 休 生 吉　惊 死 伤 凶　杜 景 中")
        InfoRow("天干", "右上是天盘干，右下是地盘干。")
        InfoRow("宫格", "金边金底 = 值符 / 值使落宫　红底 = 旬空　紫边 = 当前选中")
        InfoRow("标记", "值符　值使　○空　马　刑　墓　迫　寄")
        Paragraph(disclaimer, color = MingliTokens.t3)
    }
}

@Composable
private fun PalaceDetail(result: QimenResult, palace: QimenCell, onDismiss: () -> Unit) {
    DetailSheet("${palace.palace} · ${palace.direction}", onDismiss) {
        Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(palace.heavenStem, style = serif(30, MingliTokens.goldText))
                Text("天盘", style = TextStyle(fontSize = 11.sp, color = MingliTokens.t3))
            }
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(palace.earthStem, style = serif(30, MingliTokens.t2))
                Text("地盘", style = TextStyle(fontSize = 11.sp, color = MingliTokens.t3))
            }
            Text(
                listOf(palace.star, palace.door, palace.god).filter { it.isNotEmpty() && it != "-" }.joinToString("　"),
                style = serif(15),
                modifier = Modifier.weight(1f).padding(bottom = 16.dp),
            )
        }
        val ground = palace.earthGod?.takeIf { it.isNotEmpty() && it != "-" }?.let { "　地盘$it" }.orEmpty()
        Group("宫位信息", listOf("暗干 ${palace.hiddenStem ?: "—"}　五行 ${palace.wuxing}$ground"))
        val flags = allMarks(palace).map { if (it.first == "○空") "时空" else it.first } +
            listOfNotNull("日空".takeIf { palace.isDayVoid })
        Group("标记", listOf(flags.joinToString("、").ifEmpty { "无特殊标记" }))
        listOfNotNull(palace.tenStemPattern, palace.jiTenStemPattern).forEach {
            Group(it.name, listOf(it.text.ifEmpty { it.description }))
        }
        Group("格局", palace.patterns)
        Group("本局", listOf(result.chartTitle))
    }
}
