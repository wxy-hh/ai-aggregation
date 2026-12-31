package chunfen.mingli.result

import chunfen.mingli.design.isLargeFont
import chunfen.mingli.design.plateStyle
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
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
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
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
import chunfen.mingli.design.bodyStyle
import chunfen.mingli.design.serif
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** 一个关系视角的文案与区块顺序 */
private class ViewStyle(
    val label: String,
    val color: Color,
    val eyebrow: String,
    val score: String,
    val heroTitle: String,
    val rhythm: String,
    val dimensions: String,
    val needs: String,
    val attractions: String,
    val frictions: String,
    val action: String,
    val order: List<Block>,
    val board: String = "",
)

private enum class Block { HERO, KPI, RHYTHM, BOARD, DIMENSIONS, NEEDS, ATTRACTIONS, FRICTIONS, ACTION }

private val STYLES: Map<String, ViewStyle> = mapOf(
    "romance" to ViewStyle(
        "恋爱", Color(0xFFFDA4AF), "恋爱靠近方式", "合拍指数", "相合有度，久处更见默契",
        "靠近节奏心跳", "恋爱默契图谱", "你们如何感到被爱", "彼此吸引", "相处提醒", "今天就能靠近一点",
        listOf(Block.HERO, Block.RHYTHM, Block.DIMENSIONS, Block.NEEDS, Block.ATTRACTIONS, Block.FRICTIONS, Block.ACTION),
    ),
    "marriage" to ViewStyle(
        "婚姻", Color(0xFFA5B4FC), "共同生活经营", "经营稳度", "把默契放进日常，关系才会更稳",
        "中长期生活节奏", "婚姻协作图谱", "你们怎样把日子过顺", "互补与托底", "容易卡住的日常", "本周可落地的一件家事",
        listOf(Block.HERO, Block.RHYTHM, Block.BOARD, Block.DIMENSIONS, Block.NEEDS, Block.ATTRACTIONS, Block.FRICTIONS, Block.ACTION),
        board = "生活经营看板",
    ),
    "friendship" to ViewStyle(
        "朋友", Color(0xFF6EE7B7), "轻松相处 · 留有余地", "相处舒适度", "相处舒服，贵在彼此留有余地",
        "联系与充电节奏", "友谊默契图谱", "你们怎样互相充电", "为什么合得来", "别把友谊处成负担", "本周轻松联系一次",
        listOf(Block.HERO, Block.RHYTHM, Block.ATTRACTIONS, Block.DIMENSIONS, Block.NEEDS, Block.FRICTIONS, Block.ACTION),
    ),
    "partnership" to ViewStyle(
        "合作", Color(0xFFA78BFA), "协作决策台", "协作指数", "优势互补，规则先行",
        "协作推进节奏", "协作能力矩阵", "谁更适合负责什么", "互补战力", "协作摩擦点", "本周可推进的协作动作",
        listOf(Block.HERO, Block.KPI, Block.DIMENSIONS, Block.NEEDS, Block.RHYTHM, Block.ATTRACTIONS, Block.FRICTIONS, Block.ACTION),
    ),
)

/** 婚姻视角里单独放进经营看板的三项 */
private val BOARD_KEYS = setOf("chores", "finance", "boundary")

private val LEVEL_NAMES = mapOf("strong" to "较强", "steady" to "平稳", "caution" to "需留意")

private val TONES = mapOf("warm" to ("升温" to "strong"), "advance" to ("推进" to "steady"), "patience" to ("耐心" to "caution"))

private fun levelColor(level: String): Color = when (level) {
    "strong" -> MingliTokens.lu
    "caution" -> MingliTokens.quan
    else -> MingliTokens.ke
}

private fun elementColor(key: String): Color = when (key) {
    "metal" -> MingliTokens.elMetal
    "wood" -> MingliTokens.elWood
    "water" -> MingliTokens.elWater
    "fire" -> MingliTokens.elFire
    else -> MingliTokens.elEarth
}

private fun ganzhiColor(char: String): Color = when (char) {
    "甲", "乙", "寅", "卯" -> MingliTokens.elWood
    "丙", "丁", "巳", "午" -> MingliTokens.elFire
    "庚", "辛", "申", "酉" -> MingliTokens.elMetal
    "壬", "癸", "亥", "子" -> MingliTokens.elWater
    else -> MingliTokens.elEarth
}

/** 对照表里“对方”名字太长时用“对方” */
private fun shortName(name: String): String = if (name.length > 2) "对方" else name

/** 双方的圆形头像：我用青色，对方用绯色 */
@Composable
private fun Avatar(label: String, mine: Boolean, size: Dp = 30.dp) {
    val color = if (mine) MingliTokens.ke else MingliTokens.ji
    Box(Modifier.size(size).border(1.dp, color, CircleShape), contentAlignment = Alignment.Center) {
        Text(label, style = plateStyle(11f, color), maxLines = 1)
    }
}

/** 结果页里和合盘视角有关的状态：当次有效，不写回记录 */
class CompatViewState(initialRelation: String, initialTags: List<String>) {
    var relation by mutableStateOf(initialRelation)

    /** 每个视角各记一份关注顺序；首次进入当时选的视角时用表单所选 */
    private var focus by mutableStateOf(mapOf(initialRelation to initialTags))

    fun focusOf(relation: String): List<String> = focus[relation].orEmpty()

    fun toggle(relation: String, tag: String) {
        val current = focusOf(relation)
        focus = focus + (relation to if (tag in current) current - tag else current + tag)
    }
}

/** 双人对照：看在分数和解读前面 */
@Composable
fun CompatPairTable(result: CompatResult) {
    var pillar by remember { mutableStateOf<Pair<CompatPerson, Int>?>(null) }
    GoldFrame(Modifier.padding(horizontal = 8.dp).testTag("compat-pair")) {
        Column(Modifier.padding(horizontal = 6.dp, vertical = 4.dp)) {
          // 日柱整列金底加框：横跨表头与双方两行
          Column(
            Modifier.drawBehind {
                val head = 34.dp.toPx()
                val column = (size.width - head) / 4
                val left = head + column * 2 + 2.dp.toPx()
                val box = Size(column - 4.dp.toPx(), size.height)
                val corner = CornerRadius(6.dp.toPx())
                drawRoundRect(MingliTokens.gold.copy(alpha = 0.1f), Offset(left, 0f), box, corner)
                drawRoundRect(MingliTokens.gold.copy(alpha = 0.4f), Offset(left, 0f), box, corner, Stroke(1.dp.toPx()))
            },
          ) {
            Row(Modifier.fillMaxWidth()) {
                Spacer(Modifier.width(34.dp))
                result.self.pillars.forEach {
                    Text(
                        it.label,
                        style = plateStyle(11f, MingliTokens.t3, serifFont = false),
                        textAlign = TextAlign.Center,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            listOf("我" to result.self, shortName(result.partnerName) to result.partner).forEach { (who, person) ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.width(34.dp)) { Avatar(who, mine = who == "我") }
                    person.pillars.forEachIndexed { index, item ->
                        Box(
                            Modifier
                                .weight(1f)
                                .padding(horizontal = 2.dp)
                                .clickable(role = Role.Button) { pillar = person to index }
                                .semantics { contentDescription = "$who ${item.label} ${item.name}" }
                                .padding(vertical = 2.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(item.stem, style = plateStyle(22f, ganzhiColor(item.stem)))
                                Text(item.branch, style = plateStyle(22f, ganzhiColor(item.branch)))
                            }
                        }
                    }
                }
            }
          }
            ElementMirror(result)
        }
    }
    pillar?.let { (person, index) ->
        val item = person.pillars[index]
        DetailSheet("${person.name.ifBlank { "未署名" }} · ${item.label} ${item.name}", { pillar = null }) {
            Paragraph("日主 ${person.dayMaster}")
            person.analysis?.let { Group("命局", listOf(listOf(it.strength, it.structure).joinToString(" · "))) }
        }
    }
}

/** 五行左右对照，共用最大值 */
@Composable
private fun ElementMirror(result: CompatResult) {
    val top = (result.self.elements + result.partner.elements).maxOfOrNull { it.value }?.coerceAtLeast(1) ?: 1
    Row(Modifier.fillMaxWidth().padding(top = 4.dp)) {
        Text("我的五行", style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3), modifier = Modifier.weight(1f))
        Text("${result.partnerName}的五行", style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3))
    }
    result.self.elements.zip(result.partner.elements).forEach { (mine, theirs) ->
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            val number = plateStyle(10f, MingliTokens.t2, serifFont = false)
            Text("${mine.value}%", style = number, modifier = Modifier.width(30.dp))
            Bar(mine.value.toFloat() / top, elementColor(mine.key), Alignment.CenterEnd, Modifier.weight(1f))
            Text(mine.label, style = plateStyle(11f, elementColor(mine.key)), textAlign = TextAlign.Center, modifier = Modifier.width(30.dp))
            Bar(theirs.value.toFloat() / top, elementColor(theirs.key), Alignment.CenterStart, Modifier.weight(1f))
            Text("${theirs.value}%", style = number, textAlign = TextAlign.End, modifier = Modifier.width(30.dp))
        }
    }
}

@Composable
private fun Bar(fraction: Float, color: Color, align: Alignment, modifier: Modifier) {
    Box(modifier.height(4.dp).clip(RoundedCornerShape(2.dp)).background(MingliTokens.surface2), contentAlignment = align) {
        Box(Modifier.fillMaxWidth(fraction.coerceIn(0f, 1f)).height(4.dp).background(color))
    }
}

/** 关系条：滚动时吸在顶部 */
@Composable
fun CompatRelationTabs(state: CompatViewState) {
    val shape = RoundedCornerShape(10.dp)
    Box(Modifier.fillMaxWidth().background(MingliTokens.bg).padding(horizontal = 8.dp, vertical = 6.dp)) {
        Row(Modifier.fillMaxWidth().clip(shape).border(1.dp, MingliTokens.panelLine, shape)) {
            CompatResult.RELATIONS.forEach { key ->
                val style = STYLES.getValue(key)
                val selected = state.relation == key
                Box(
                    Modifier
                        .weight(1f)
                        .heightIn(min = 44.dp)
                        .background(if (selected) style.color.copy(alpha = 0.14f) else Color.Transparent)
                        .drawBehind {
                            if (selected) {
                                val y = size.height - 1.dp.toPx()
                                drawLine(style.color, Offset(0f, y), Offset(size.width, y), 2.dp.toPx())
                            }
                        }
                        .selectable(selected = selected, role = Role.Tab) { state.relation = key }
                        .testTag("relation-$key"),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(style.label, style = serif(14, if (selected) style.color else MingliTokens.t2, spacing = 2f))
                }
            }
        }
    }
}

/** 当前视角的全部内容与双方用神 */
@Composable
fun CompatViewBody(result: CompatResult, state: CompatViewState, focusOptions: List<String>) {
    var showScore by remember { mutableStateOf(false) }
    val key = state.relation
    val style = STYLES.getValue(key)
    val view = result.views.getValue(key)
    val score = result.scores.getValue(key)
    val focus = state.focusOf(key)

    Column(Modifier.padding(horizontal = 16.dp)) {
        Text("当前关心（选中的排前面）", style = TextStyle(fontSize = 11.sp, color = MingliTokens.t3))
        focusOptions.chunked(if (isLargeFont()) 2 else 4).forEach { row ->
          Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            row.forEach { tag ->
                val on = tag in focus
                Box(
                    Modifier
                        .weight(1f)
                        .heightIn(min = 44.dp)
                        .toggleable(value = on, role = Role.Checkbox) { state.toggle(key, tag) }
                        .testTag("focus-$tag"),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        tag,
                        style = TextStyle(fontSize = 12.sp, color = if (on) MingliTokens.violet else MingliTokens.t2),
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, if (on) MingliTokens.violet else MingliTokens.line, CircleShape)
                            .padding(horizontal = 2.dp, vertical = 5.dp),
                    )
                }
            }
          }
        }
    }

    style.order.forEach { block ->
        when (block) {
            Block.HERO -> Hero(result, key, style, view, score) { showScore = true }
            Block.KPI -> Kpi(view)
            Block.RHYTHM -> ResultSection(style.rhythm) {
                view.rhythm.forEach { item ->
                    Row(Modifier.padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(item.`when`, style = serif(13), modifier = Modifier.weight(1f))
                        TONES[item.tone]?.let { (name, level) -> LevelTag(name, levelColor(level)) }
                    }
                    Paragraph(item.advice)
                }
            }
            Block.BOARD -> ResultSection(style.board, note = "分工 · 财务 · 边界") {
                view.dimensions.filter { it.key in BOARD_KEYS }.forEach { DimensionRow(it) }
            }
            Block.DIMENSIONS -> ResultSection(style.dimensions, note = "不参与总分") {
                view.dimensions.filter { key != "marriage" || it.key !in BOARD_KEYS }.forEach { DimensionRow(it) }
            }
            Block.NEEDS -> ResultSection(style.needs) {
                sortByFocus(view.needs.self, focus).forEach { need ->
                    Text(need.tag, style = serif(13, style.color), modifier = Modifier.padding(top = 14.dp).testTag("need"))
                    NeedRow("我", need)
                    view.needs.partner.firstOrNull { it.tag == need.tag }?.let { NeedRow(result.partnerName, it) }
                }
            }
            Block.ATTRACTIONS -> ResultSection(style.attractions) {
                view.attractions.forEach { Group(it.title, listOf(it.detail)) }
            }
            Block.FRICTIONS -> ResultSection(style.frictions) {
                view.frictions.forEach { Group(it.trigger, listOf("惯性反应：${it.reaction}", "可做动作：${it.action}")) }
            }
            Block.ACTION -> ResultSection(style.action) {
                view.weeklyActions.forEach { Paragraph(it.text) }
                Paragraph(view.disclaimers.joinToString(" "), color = MingliTokens.t3)
            }
        }
    }

    UsefulCard(result)
    Paragraph("五行各项独立取整，合计可能与 100% 略有出入。", Modifier.padding(start = 16.dp, top = 8.dp), MingliTokens.t3)

    if (showScore) {
        DetailSheet("${style.score} ${score.score}", { showScore = false }) { score.basisLines.forEach { Paragraph(it) } }
    }
}

@Composable
private fun Hero(
    result: CompatResult,
    key: String,
    style: ViewStyle,
    view: CompatView,
    score: CompatScore,
    onScore: () -> Unit,
) {
    GoldFrame(Modifier.padding(horizontal = 8.dp, vertical = 2.dp)) {
      Column(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        Text(style.eyebrow, style = serif(11, MingliTokens.t3, spacing = 3f))
        Text(
            if (score.scoreBand == "high") style.heroTitle else score.band.title,
            style = serif(19, style.color, spacing = 1f),
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 2.dp).testTag("compat-hero-title"),
        )
        Row(Modifier.fillMaxWidth().padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            DayPillar("我", result.self, Modifier.weight(1f))
            ScoreRing(score.score, style, onScore)
            DayPillar(shortName(result.partnerName), result.partner, Modifier.weight(1f))
        }
        Text(view.oneLiner, style = serif(15), textAlign = TextAlign.Center, modifier = Modifier.padding(top = 8.dp))
        Row(Modifier.fillMaxWidth().padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(72.dp)) {
                Text(result.baseScore.toString(), style = serif(24, MingliTokens.goldText))
                Text("命盘底分", style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3))
            }
            Column(Modifier.weight(1f)) {
                result.scoreHints.forEach { Text("· $it", style = bodyStyle(size = 12f)) }
            }
        }
        Text(score.band.hint, style = bodyStyle(MingliTokens.t3, 12f), modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
        Fold("这个分数怎么来的？", "compat-basis-$key") { score.basisLines.forEach { Paragraph(it) } }
      }
    }
}

@Composable
private fun DayPillar(label: String, person: CompatPerson, modifier: Modifier) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Avatar(label, mine = label == "我", size = 34.dp)
        Text(person.pillars[2].name, style = serif(20), modifier = Modifier.padding(top = 4.dp))
        Text("日柱", style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3))
    }
}

/** 分数环：60 格里点亮 score×0.6 格 */
@Composable
private fun ScoreRing(score: Int, style: ViewStyle, onClick: () -> Unit) {
    val lit = ringTicks(score)
    val screenHeight = LocalConfiguration.current.screenHeightDp
    val diameter = when {
        screenHeight <= 746 -> 94.dp
        screenHeight <= 825 -> 110.dp
        else -> 128.dp
    }
    Box(
        Modifier
            .size(diameter)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = "${style.score} $score，查看评分依据" }
            .testTag("score-ring")
            .drawBehind {
                val unit = size.width / 128f
                val center = Offset(size.width / 2, size.height / 2)
                drawCircle(MingliTokens.surface1, 48f * unit, center)
                repeat(60) { index ->
                    val angle = index * 6.0 * PI / 180.0 - PI / 2
                    val outer = 61f * unit
                    val inner = (if (index < lit) 51f else 55f) * unit
                    drawLine(
                        if (index < lit) style.color else MingliTokens.surface2,
                        center + Offset((cos(angle) * inner).toFloat(), (sin(angle) * inner).toFloat()),
                        center + Offset((cos(angle) * outer).toFloat(), (sin(angle) * outer).toFloat()),
                        strokeWidth = 2f * unit,
                    )
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(score.toString(), style = serif(32, style.color))
            Text(style.score, style = TextStyle(fontSize = 10.sp, color = MingliTokens.t2))
        }
    }
}

@Composable
private fun Kpi(view: CompatView) {
    ResultSection("互补战力") {
        view.attractions.firstOrNull()?.let {
            Text(it.title, style = serif(14, MingliTokens.goldText), modifier = Modifier.padding(top = 10.dp))
            Paragraph(it.detail)
        }
    }
    ResultSection("首要风险边界") {
        view.frictions.firstOrNull()?.let {
            Text(it.trigger, style = serif(14, MingliTokens.goldText), modifier = Modifier.padding(top = 10.dp))
            Paragraph(it.action)
        }
    }
}

@Composable
private fun LevelTag(text: String, color: Color) {
    Text(
        text,
        style = serif(11, color, spacing = 0.8f),
        modifier = Modifier.border(1.dp, color.copy(alpha = 0.55f), RoundedCornerShape(3.dp)).padding(horizontal = 8.dp, vertical = 2.dp),
    )
}

@Composable
private fun DimensionRow(dimension: Dimension) {
    Column(Modifier.padding(vertical = 10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(dimension.label, style = serif(13), modifier = Modifier.weight(1f))
            LevelTag(LEVEL_NAMES[dimension.level] ?: dimension.level, levelColor(dimension.level))
        }
        Text(dimension.note, style = bodyStyle(size = 12f), modifier = Modifier.padding(top = 4.dp))
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(MingliTokens.line))
}

@Composable
private fun NeedRow(who: String, need: Need) {
    Row(Modifier.padding(top = 6.dp)) {
        Text(who, style = serif(12, MingliTokens.t3), modifier = Modifier.width(48.dp))
        Column(Modifier.weight(1f)) {
            Text(need.text, style = bodyStyle(MingliTokens.t1))
            Text(need.why, style = bodyStyle(MingliTokens.t3, 11f))
        }
    }
}

@Composable
private fun UsefulCard(result: CompatResult) {
    ResultSection("双方用神参考", note = "子平扶抑调候口径") {
        Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            listOf("我" to result.self, result.partnerName to result.partner).forEach { (label, person) ->
                val analysis = person.analysis ?: return@forEach
                Column(Modifier.weight(1f).border(1.dp, MingliTokens.panelLine, RoundedCornerShape(8.dp)).padding(10.dp)) {
                    Text("$label · ${person.dayMaster}日主 ${analysis.strength}", style = TextStyle(fontSize = 11.sp, color = MingliTokens.t3))
                    Text("用神 ${analysis.useful}", style = serif(15, MingliTokens.goldText), modifier = Modifier.padding(vertical = 4.dp))
                    Text("${analysis.structure}\n${analysis.method}", style = bodyStyle(size = 11f))
                }
            }
        }
        Paragraph("用神只帮你看懂各自日常行事的节奏与习惯，不用来判断两人关系好坏。", color = MingliTokens.t3)
    }
}
