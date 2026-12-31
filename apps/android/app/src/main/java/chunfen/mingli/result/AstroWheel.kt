package chunfen.mingli.result

import android.content.Context
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import chunfen.mingli.design.MingliTokens
import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/** 一个字形：24×24 坐标里的描边路径与实心点 */
class Glyph(val paths: List<Path>, val dots: List<Triple<Float, Float, Float>>)

@Serializable
private data class GlyphSource(val paths: List<String>, val dots: List<List<Float>> = emptyList())

/** 打包期从 Web 端字形文件生成的资产 */
@Composable
fun rememberGlyphs(): Map<String, Glyph> {
    val context = LocalContext.current
    return remember { loadGlyphs(context) }
}

private fun loadGlyphs(context: Context): Map<String, Glyph> {
    val text = context.assets.open("astro-glyphs.json").bufferedReader().use { it.readText() }
    return Json.decodeFromString(MapSerializer(String.serializer(), GlyphSource.serializer()), text).mapValues { (_, source) ->
        Glyph(
            source.paths.map { PathParser().parsePathString(it).toPath() },
            source.dots.map { Triple(it[0], it[1], it[2]) },
        )
    }
}

/** 在 [center] 处画一个边长 [size] 的字形 */
fun DrawScope.drawGlyph(glyph: Glyph?, center: Offset, size: Float, color: Color, width: Float = 2.1f) {
    if (glyph == null) return
    withTransform({
        translate(center.x - size / 2, center.y - size / 2)
        scale(size / 24f, size / 24f, pivot = Offset.Zero)
    }) {
        glyph.paths.forEach { drawPath(it, color, style = Stroke(width, cap = StrokeCap.Round, join = StrokeJoin.Round)) }
        glyph.dots.forEach { (x, y, r) -> drawCircle(color, r, Offset(x, y)) }
    }
}

/* 盘面几何（单位制 344 见令牌表） */
private const val UNITS = 344f
private const val CENTER = 172f
private const val OUTER = 169f
private const val ZODIAC_INNER = 143f
private const val DISC = 11.5f
private const val TRACK = 123f
private const val DEGREE_R = 102f
private const val HOUSE_R = 74f
private const val ASPECT_R = 64f
private const val MIN_GAP = 24f

private val SEG = Color(0xFF161D45)
private val SEG_ODD = Color(0xFF111738)
private val FACE = Color(0xFF090D22)
private val CORE = Color(0xFF0C1130)
private val ZODIAC_INK = Color(0xFFBFA766)

fun planetColor(body: String): Color = MingliTokens.planetColors[body] ?: MingliTokens.gold

/**
 * 本命星盘。只在有宫位时使用。
 *
 * 点星体按最近的圆心命中；点空白处不处理。
 */
@Composable
fun AstroWheel(
    result: AstrologyResult,
    glyphs: Map<String, Glyph>,
    selected: String?,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val ascendant = result.ascendant?.longitude ?: return
    val planets = remember(result) {
        result.stablePlanets.mapNotNull { p ->
            val sign = p.sign ?: return@mapNotNull null
            p.body to longitudeOf(sign, p.degree ?: 15.0)
        }
    }
    val placed = remember(result) {
        val gap = 2 * asin(MIN_GAP / (2.0 * TRACK)) * 180 / PI
        spreadAngles(planets.map { it.first to screenAngle(it.second, ascendant) }, gap)
    }
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val spoken = remember(result) {
        "本命星盘。" + result.stablePlanets.joinToString("，") { "${bodyName(it.body)}${signName(it.sign)}座" }
    }

    Canvas(
        modifier
            .aspectRatio(1f)
            .testTag("astro-wheel")
            .semantics { contentDescription = spoken }
            .pointerInput(placed) {
                detectTapGestures { tap ->
                    val unit = size.width / UNITS
                    val hit = placed.minByOrNull { (_, angle) ->
                        val (x, y) = polar(angle, TRACK)
                        hypot(tap.x - x * unit, tap.y - y * unit)
                    } ?: return@detectTapGestures
                    val (x, y) = polar(hit.value, TRACK)
                    if (hypot(tap.x - x * unit, tap.y - y * unit) <= 28 * unit) onSelect(hit.key)
                }
            },
    ) {
        val unit = size.width / UNITS
        fun at(angle: Double, radius: Float): Offset = polar(angle, radius).let { Offset(it.first * unit, it.second * unit) }
        fun theta(longitude: Double) = screenAngle(longitude, ascendant)
        val center = Offset(CENTER * unit, CENTER * unit)
        fun line(angle1: Double, r1: Float, angle2: Double, r2: Float, color: Color, width: Float = 1f, effect: PathEffect? = null) =
            drawLine(color, at(angle1, r1), at(angle2, r2), width * unit, pathEffect = effect)

        drawCircle(FACE, ZODIAC_INNER * unit, center)
        // 十二星座环
        ZODIAC_KEYS.forEachIndexed { index, sign ->
            val start = theta(index * 30.0 + 30)
            val path = Path().apply {
                val outer = androidx.compose.ui.geometry.Rect(center, OUTER * unit)
                val inner = androidx.compose.ui.geometry.Rect(center, ZODIAC_INNER * unit)
                arcTo(outer, start.toFloat(), 30f, true)
                arcTo(inner, (start + 30).toFloat(), -30f, false)
                close()
            }
            drawPath(path, if (index % 2 == 0) SEG else SEG_ODD)
            drawPath(path, MingliTokens.gold.copy(alpha = 0.3f), style = Stroke(0.6f * unit))
            drawGlyph(glyphs[sign], at(theta(index * 30.0 + 15), (OUTER + ZODIAC_INNER) / 2), 14 * unit, ZODIAC_INK, 1.8f)
        }
        for (degree in 0 until 360 step 2) {
            val length = if (degree % 30 == 0) 7f else if (degree % 10 == 0) 4.5f else 2.2f
            val angle = theta(degree.toDouble())
            line(angle, ZODIAC_INNER, angle, ZODIAC_INNER - length, MingliTokens.gold.copy(alpha = 0.55f), 0.7f)
        }
        drawCircle(MingliTokens.gold.copy(alpha = 0.75f), OUTER * unit, center, style = Stroke(1.2f * unit))
        drawCircle(MingliTokens.gold.copy(alpha = 0.22f), (OUTER + 2.5f) * unit, center, style = Stroke(unit))
        drawCircle(MingliTokens.gold.copy(alpha = 0.55f), ZODIAC_INNER * unit, center, style = Stroke(unit))
        drawCircle(MingliTokens.gold.copy(alpha = 0.24f), (ASPECT_R + 19) * unit, center, style = Stroke(unit))
        drawCircle(CORE, ASPECT_R * unit, center)
        drawCircle(MingliTokens.gold.copy(alpha = 0.34f), ASPECT_R * unit, center, style = Stroke(unit))

        // 宫头线与宫位号（让开两条轴线）
        val axisLongitudes = listOfNotNull(result.ascendant.longitude, result.midheaven?.longitude)
        val textStyle = fixedText(10f * unit, MingliTokens.t3, density)
        result.houses.forEachIndexed { index, house ->
            val from = longitudeOf(house.sign, house.cuspDegree)
            val next = result.houses[(index + 1) % result.houses.size]
            val span = ((longitudeOf(next.sign, next.cuspDegree) - from) % 360 + 360) % 360
            var label = theta(from + span / 2)
            axisLongitudes.forEach { axis ->
                val off = ((label - theta(axis)) % 360 + 540) % 360 - 180
                if (kotlin.math.abs(off) < 9) label = theta(axis) + if (off < 0) -9 else 9
            }
            line(theta(from), ASPECT_R, theta(from), ASPECT_R + 19, MingliTokens.gold.copy(alpha = 0.34f))
            centeredText(measurer, house.number.toString(), at(label, HOUSE_R), textStyle)
        }

        // 相位线（合相靠星体相邻表达）
        val longitudes = planets.toMap()
        result.stableAspects.filter { it.type != "conjunction" && it.source in longitudes && it.target in longitudes }.forEach { aspect ->
            val hard = aspect.type == "square" || aspect.type == "opposition"
            val on = selected != null && (aspect.source == selected || aspect.target == selected)
            val alpha = when {
                selected == null -> 0.9f
                on -> 1f
                else -> 0.12f
            }
            val color = (if (hard) MingliTokens.ji else MingliTokens.gold).copy(alpha = alpha)
            val dash = if (aspect.type == "sextile") PathEffect.dashPathEffect(floatArrayOf(3 * unit, 4 * unit)) else null
            val a = theta(longitudes.getValue(aspect.source))
            val b = theta(longitudes.getValue(aspect.target))
            line(a, ASPECT_R, b, ASPECT_R, color, if (on) 1.8f else 1.1f, dash)
            drawCircle(planetColor(aspect.source).copy(alpha = alpha), 2 * unit, at(a, ASPECT_R))
            drawCircle(planetColor(aspect.target).copy(alpha = alpha), 2 * unit, at(b, ASPECT_R))
        }

        // 上升、天顶轴线
        listOf("上升" to result.ascendant.longitude, "天顶" to result.midheaven?.longitude).forEach { (label, longitude) ->
            if (longitude == null) return@forEach
            val angle = theta(longitude)
            line(angle, ASPECT_R - 17, angle, ZODIAC_INNER, MingliTokens.gold.copy(alpha = 0.85f), 1.1f)
            line(angle + 180, ASPECT_R, angle + 180, ZODIAC_INNER, MingliTokens.gold.copy(alpha = 0.3f), 1.1f)
            val point = at(angle, ASPECT_R - 17)
            val box = Size(28 * unit, 16 * unit)
            val corner = androidx.compose.ui.geometry.CornerRadius(3 * unit)
            val topLeft = Offset(point.x - box.width / 2, point.y - box.height / 2)
            drawRoundRect(CORE, topLeft, box, corner)
            drawRoundRect(MingliTokens.gold.copy(alpha = 0.6f), topLeft, box, corner, Stroke(unit))
            centeredText(measurer, label, point, fixedText(10f * unit, MingliTokens.goldText, density))
        }

        // 星体：指线落在真实黄经，圆盘在避让后的位置；挤在一起的度数一外一内
        val order = planets.map { it.first }.sortedBy { placed.getValue(it) }
        val degreeRadius = mutableMapOf<String, Float>()
        var inner = false
        order.forEachIndexed { index, body ->
            inner = if (index > 0 && placed.getValue(body) - placed.getValue(order[index - 1]) < 20) !inner else false
            degreeRadius[body] = if (inner) DEGREE_R - 15 else DEGREE_R
        }
        planets.forEach { (body, longitude) ->
            val angle = placed.getValue(body)
            val real = theta(longitude)
            val color = planetColor(body)
            val linked = result.stableAspects.any {
                (it.source == selected && it.target == body) || (it.target == selected && it.source == body)
            }
            val alpha = if (selected != null && selected != body && !linked) 0.4f else 1f
            line(real, ZODIAC_INNER, real, ZODIAC_INNER - 6, color.copy(alpha = 0.38f * alpha), 0.8f)
            line(real, ZODIAC_INNER - 6, angle, TRACK + DISC, color.copy(alpha = 0.38f * alpha), 0.8f)
            drawCircle(color.copy(alpha = alpha), 1.7f * unit, at(real, ZODIAC_INNER))
            val disc = at(angle, TRACK)
            drawCircle(if (selected == body) Color(0xFF221D4A) else FACE, DISC * unit, disc)
            if (selected == body) drawCircle(MingliTokens.violet, DISC * unit, disc, style = Stroke(1.6f * unit))
            drawGlyph(glyphs[body], disc, 20 * unit, color.copy(alpha = alpha), 2.6f)
            result.planets.firstOrNull { it.body == body }?.degree?.let {
                centeredText(
                    measurer,
                    "${it.toInt()}°",
                    at(angle, degreeRadius.getValue(body)),
                    fixedText(10f * unit, MingliTokens.t1.copy(alpha = alpha), density),
                )
            }
        }
    }
}

/** 屏幕角与半径 → 344 坐标系里的点 */
private fun polar(angle: Double, radius: Float): Pair<Float, Float> {
    val radians = angle * PI / 180
    return (CENTER + radius * cos(radians).toFloat()) to (CENTER + radius * sin(radians).toFloat())
}

private fun fixedText(pixels: Float, color: Color, density: androidx.compose.ui.unit.Density): TextStyle =
    TextStyle(fontSize = with(density) { pixels.toSp() }, color = color)

private fun DrawScope.centeredText(measurer: TextMeasurer, text: String, center: Offset, style: TextStyle) {
    val layout = measurer.measure(text, style)
    drawText(layout, topLeft = Offset(center.x - layout.size.width / 2f, center.y - layout.size.height / 2f))
}
