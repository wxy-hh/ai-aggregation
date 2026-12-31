@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package chunfen.mingli.result

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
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
import chunfen.mingli.design.Group
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.Paragraph
import chunfen.mingli.design.ResultSection
import chunfen.mingli.design.bodyStyle
import chunfen.mingli.design.serif

private val BIG_THREE = mapOf("sun" to ("太阳" to "核心气质"), "moon" to ("月亮" to "内在情绪"), "ascendant" to ("上升" to "外在表达"))

private val ELEMENTS = listOf(
    Triple("fire", "火象", Color(0xFFFB7185)),
    Triple("earth", "土象", Color(0xFF34D399)),
    Triple("air", "风象", Color(0xFF7DD3FC)),
    Triple("water", "水象", Color(0xFF60A5FA)),
)

private val MODES = listOf("cardinal" to "基本", "fixed" to "固定", "mutable" to "变动")

private fun aspectText(aspect: Aspect): String =
    "${bodyName(aspect.source)} ${aspectName(aspect.type)} ${bodyName(aspect.target)}　${degreeLabel(aspect.orb)}"

/** 星座结果：一句解读、三要素、星盘与清单、生活切面、结构、相位和近期状态 */
@Composable
fun AstrologyBody(result: AstrologyResult) {
    val glyphs = rememberGlyphs()
    var selected by remember { mutableStateOf<String?>(null) }
    var open by remember { mutableStateOf<String?>(null) }
    val openBody = { key: String ->
        selected = key
        open = key
    }

    Text(
        result.headline.replaceFirst("，", "，\n"),
        style = serif(16, MingliTokens.goldText, spacing = 0.6f).copy(lineHeight = 24.sp),
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).testTag("astro-headline"),
    )
    BigThreeRow(result, glyphs, openBody)

    if (result.hasHouses && result.ascendant?.longitude != null) {
        // 矮屏按剩余高度缩盘
        val width = (LocalConfiguration.current.screenHeightDp - 345).coerceAtLeast(234).dp
        Box(Modifier.fillMaxWidth().padding(horizontal = 6.dp), contentAlignment = Alignment.Center) {
            AstroWheel(result, glyphs, selected, openBody, Modifier.widthIn(max = width).fillMaxWidth())
        }
        Legend()
        if (result.houseSystem != "placidus") Hint("高纬度地区改用整宫制。")
    } else {
        Hint("时刻不确定，省略宫位与不稳定落点。")
    }

    PlanetList(result, glyphs, selected, openBody)
    Others(result)
    BigThreeReadings(result)
    LifeModules(result)
    Structure(result)
    Aspects(result)
    WeekSection(result)

    open?.let { key -> BodyDetail(result, glyphs, key) { open = null } }
}

@Composable
private fun Hint(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = 11.sp, color = MingliTokens.t3),
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
    )
}

@Composable
private fun GlyphIcon(glyph: Glyph?, size: Int, color: Color) {
    Canvas(Modifier.size(size.dp)) { drawGlyph(glyph, Offset(this.size.width / 2, this.size.height / 2), this.size.width, color) }
}

@Composable
private fun BigThreeRow(result: AstrologyResult, glyphs: Map<String, Glyph>, onOpen: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        result.bigThree().forEach { item ->
            val (name, role) = BIG_THREE.getValue(item.key)
            val placement = item.placement
            Column(
                Modifier
                    .weight(1f)
                    .clickable(role = Role.Button) { onOpen(item.key) }
                    .semantics(mergeDescendants = true) {
                        contentDescription = "$name ${placement?.let { signName(it.sign) + "座" } ?: "未确定"}"
                    }
                    .testTag("big-${item.key}")
                    .padding(vertical = 2.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(
                    Modifier.size(34.dp).border(1.dp, MingliTokens.gold.copy(alpha = 0.45f), CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    if (placement != null) GlyphIcon(glyphs[placement.sign], 20, MingliTokens.gold) else Text("—", style = serif(16, MingliTokens.t3))
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(name, style = TextStyle(fontSize = 11.sp, color = MingliTokens.t1))
                    Spacer(Modifier.width(4.dp))
                    Text(role, style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3))
                }
                Text(placement?.let { signName(it.sign) } ?: "未确定", style = serif(16))
                Text(
                    if (placement != null && placement.stability != "signOnly") degreeLabel(placement.degree) else "　",
                    style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3),
                )
            }
        }
    }
}

@Composable
private fun Legend() {
    Row(
        Modifier.fillMaxWidth().padding(top = 4.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3)
        Text("点星体看解读", style = style)
        listOf("紧张" to MingliTokens.ji, "和谐" to MingliTokens.gold, "六合" to MingliTokens.gold).forEachIndexed { index, (label, color) ->
            Spacer(Modifier.width(10.dp))
            if (index == 2) {
                Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) { repeat(3) { Box(Modifier.size(3.dp, 2.dp).background(color)) } }
            } else {
                Box(Modifier.size(12.dp, 2.dp).background(color))
            }
            Spacer(Modifier.width(3.dp))
            Text(label, style = style)
        }
    }
}

@Composable
private fun PlanetList(result: AstrologyResult, glyphs: Map<String, Glyph>, selected: String?, onOpen: (String) -> Unit) {
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 14.dp)) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(MingliTokens.panelLine))
        result.stablePlanets.forEach { planet ->
            val color = planetColor(planet.body)
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = 44.dp)
                    .background(if (selected == planet.body) MingliTokens.violet.copy(alpha = 0.14f) else Color.Transparent)
                    .clickable(role = Role.Button) { onOpen(planet.body) }
                    .testTag("planet-${planet.body}")
                    .padding(horizontal = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    Modifier.size(28.dp).clip(CircleShape).background(color.copy(alpha = 0.09f)).border(1.dp, color.copy(alpha = 0.45f), CircleShape),
                    contentAlignment = Alignment.Center,
                ) { GlyphIcon(glyphs[planet.body], 15, color) }
                Spacer(Modifier.width(8.dp))
                Text(bodyName(planet.body), style = serif(13), modifier = Modifier.width(48.dp))
                GlyphIcon(glyphs[planet.sign], 13, MingliTokens.gold)
                Spacer(Modifier.width(4.dp))
                Text(
                    "${signName(planet.sign)} " + if (planet.stability == "signOnly") "" else degreeLabel(planet.degree),
                    style = TextStyle(fontSize = 12.sp, color = MingliTokens.t2),
                )
                if (planet.retrograde == true) Text("　逆行", style = TextStyle(fontSize = 10.sp, color = MingliTokens.ji))
                Spacer(Modifier.weight(1f))
                planet.house?.let { Text("第 $it 宫", style = TextStyle(fontSize = 11.sp, color = MingliTokens.t3)) }
            }
            Box(Modifier.fillMaxWidth().height(1.dp).background(MingliTokens.line))
        }
    }
}

@Composable
private fun Others(result: AstrologyResult) {
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
        Fold("其他星点与宫位", "astro-others") {
            result.extraPoints.filter { AstrologyResult.isShown(it.sign, it.stability) }.forEach { point ->
                val degree = if (point.stability == "signOnly") "" else degreeLabel(point.degreeInSign)
                val house = point.house?.let { " · 第 $it 宫" }.orEmpty()
                Paragraph("${point.label} · ${signName(point.sign)} $degree$house")
            }
            result.houses.forEach { Paragraph("第 ${it.number} 宫 · ${signName(it.sign)} ${degreeLabel(it.cuspDegree)}") }
            result.midheaven?.takeIf { AstrologyResult.isShown(it.sign, it.stability) }?.let { Paragraph("天顶 · ${signName(it.sign)}") }
        }
    }
}

@Composable
private fun BigThreeReadings(result: AstrologyResult) {
    ResultSection("三要素解读") {
        result.bigThree().forEach { item ->
            val placement = item.placement ?: return@forEach
            val text = item.text ?: return@forEach
            Group("${BIG_THREE.getValue(item.key).first} · ${signName(placement.sign)}", listOf(text.plain))
            Text("本周行动：${text.action}", style = bodyStyle(MingliTokens.lu, 12f), modifier = Modifier.padding(top = 6.dp))
        }
    }
}

@Composable
private fun LifeModules(result: AstrologyResult) {
    ResultSection(if (result.modules.size == 5) "生活的五个切面" else "生活切面") {
        result.modules.forEachIndexed { index, module ->
            // 第一项默认展开，其余点标题展开
            Fold("${"一二三四五六七八九".getOrNull(index) ?: (index + 1)}　${module.title}", "astro-module-${module.id}", initiallyOpen = index == 0) {
                FlowRow(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    module.tags.forEach {
                        Text(
                            it,
                            style = TextStyle(fontSize = 11.sp, color = MingliTokens.t2),
                            modifier = Modifier.border(1.dp, MingliTokens.panelLine, CircleShape).padding(horizontal = 9.dp, vertical = 4.dp),
                        )
                    }
                }
                Paragraph(module.summary)
                Paragraph(module.scenario.orEmpty(), color = MingliTokens.t3)
                module.weekly?.let {
                    Paragraph("机会：${it.opportunity}")
                    Paragraph("留意：${it.caution}")
                }
                Text("行动：${module.action}", style = bodyStyle(MingliTokens.lu, 12f), modifier = Modifier.padding(top = 8.dp))
            }
        }
    }
}

@Composable
private fun Structure(result: AstrologyResult) {
    val analysis = result.analysis ?: return
    val element = ELEMENTS.firstOrNull { it.first == analysis.dominantElement }?.second.orEmpty()
    val mode = MODES.firstOrNull { it.first == analysis.dominantMode }?.second.orEmpty()
    ResultSection("命盘核心结构", note = "主导：$element · ${mode}宫倾向") {
        Column(Modifier.padding(top = 14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            ELEMENTS.forEach { (key, label, color) ->
                val value = percent(analysis.elementPercents[key])
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(label, style = serif(12, color), modifier = Modifier.width(40.dp))
                    Box(Modifier.weight(1f).height(4.dp).clip(RoundedCornerShape(2.dp)).background(MingliTokens.surface2)) {
                        Box(Modifier.fillMaxWidth(value / 100f).height(4.dp).background(color))
                    }
                    Text("$value%", style = TextStyle(fontSize = 11.sp, color = MingliTokens.t2), textAlign = TextAlign.End, modifier = Modifier.width(40.dp))
                }
            }
        }
        Paragraph(MODES.joinToString("　") { (key, label) -> "${label}宫 ${percent(analysis.modePercents[key])}%" }, color = MingliTokens.t3)
        result.patterns.forEach { Group("群星汇聚", listOf(it)) }
        result.notes.forEach { (title, text) -> Group(title, listOf(text)) }
    }
}

@Composable
private fun Aspects(result: AstrologyResult) {
    ResultSection("关键相位") {
        if (result.stableAspects.isEmpty()) Paragraph("暂无可确定的相位。", color = MingliTokens.t3)
        result.stableAspects.forEach { Paragraph(aspectText(it)) }
    }
}

@Composable
private fun WeekSection(result: AstrologyResult) {
    val week = result.week ?: return
    week.keyAspects.forEach { key ->
        // refKey 形如 aspect:pluto:square:jupiter
        val parts = key.refKey.split(':')
        val title = if (parts.size >= 4) "${bodyName(parts[1])} ${aspectName(parts[2])} ${bodyName(parts[3])}" else "相位解读"
        ResultSection(title) {
            Paragraph(key.energy)
            Paragraph(key.life, color = MingliTokens.t3)
            Text("练习：${key.practice}", style = bodyStyle(MingliTokens.lu, 12f), modifier = Modifier.padding(top = 8.dp))
        }
    }
    if (week.transitNote.isNotEmpty()) {
        ResultSection("近期状态 · ${week.weekRange}") {
            listOf(week.transitNote, week.opportunity, week.caution, week.action).forEach { Paragraph(it) }
        }
    }
}

@Composable
private fun BodyDetail(result: AstrologyResult, glyphs: Map<String, Glyph>, key: String, onDismiss: () -> Unit) {
    val placement = result.bigThree().firstOrNull { it.key == key }?.placement
        ?: result.stablePlanets.firstOrNull { it.body == key }
    DetailSheet(bodyName(key), onDismiss) {
        if (placement == null) {
            Paragraph("时刻不够精确，不能确定这项落点。请核对出生时刻后再排盘。")
            return@DetailSheet
        }
        Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            GlyphIcon(glyphs[key] ?: glyphs[placement.sign], 24, planetColor(key))
            Spacer(Modifier.width(10.dp))
            val degree = if (placement.stability == "signOnly") "" else degreeLabel(placement.degree)
            val house = placement.house?.let { " · 第 $it 宫" }.orEmpty()
            Text("${signName(placement.sign)}座 $degree$house", style = serif(16, MingliTokens.gold))
        }
        val copy = result.copy[key]
        val big = result.bigThreeText[key]
        Paragraph(copy?.plain ?: big?.plain.orEmpty())
        Paragraph(copy?.house.orEmpty())
        Paragraph(if (copy == null) big?.action.orEmpty() else "")
        Group("相关相位", result.stableAspects.filter { it.source == key || it.target == key }.map(::aspectText))
    }
}
