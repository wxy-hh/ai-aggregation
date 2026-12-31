package chunfen.mingli.result

import java.io.File
import kotlin.math.abs
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 样例是安卓 bundle 在固定时刻的真实结果：准确档与未知时辰档 */
class AstrologyResultTest {

    private val payload = File("src/test/resources/astrology-payload-fixture.json").readText()
    private val result = AstrologyResult.parse(payload)!!
    private val unknown = AstrologyResult.parse(File("src/test/resources/astrology-unknown-payload-fixture.json").readText())!!

    private fun without(path: String): String {
        val root = Json.parseToJsonElement(payload).jsonObject
        val keys = path.split('.')
        fun strip(node: JsonObject, depth: Int): JsonObject {
            val key = keys[depth]
            return if (depth == keys.lastIndex) {
                JsonObject(node - key)
            } else {
                JsonObject(node + (key to strip(node.getValue(key).jsonObject, depth + 1)))
            }
        }
        return strip(root, 0).toString()
    }

    @Test
    fun `准确档有宫位和星盘`() {
        assertTrue(result.hasHouses)
        assertEquals(12, result.houses.size)
        assertEquals(10, result.stablePlanets.size)
        assertEquals(5, result.modules.size)
        assertEquals(3, result.bigThree().size)
        assertTrue(result.bigThree().all { it.placement != null })
    }

    @Test
    fun `未知时辰档不给宫位，不稳定的星不进清单，上升写未确定`() {
        assertTrue(!unknown.hasHouses)
        assertTrue(unknown.houses.isEmpty())
        assertEquals(9, unknown.stablePlanets.size)
        assertNull(unknown.bigThree()[1].placement)
        assertNull(unknown.bigThree()[2].placement)
        assertTrue(unknown.copy.keys.containsAll(unknown.stablePlanets.map { it.body }))
    }

    @Test
    fun `缺星体或解读主体时判为不可解析`() {
        assertNull(AstrologyResult.parse(without("facts.planets")))
        assertNull(AstrologyResult.parse(without("report.headline")))
        assertNull(AstrologyResult.parse("{}"))
    }

    @Test
    fun `度分格式满三十度归零`() {
        assertEquals("14°31′", degreeLabel(14.5167))
        assertEquals("0°00′", degreeLabel(29.9999))
        assertEquals("", degreeLabel(null))
    }

    @Test
    fun `只列两端都可信的稳定相位`() {
        assertTrue(result.stableAspects.isNotEmpty())
        val shown = unknown.stablePlanets.map { it.body }.toSet()
        assertTrue(unknown.stableAspects.all { it.source in shown && it.target in shown })
    }

    @Test
    fun `上升点在左，黄经逆时针增长`() {
        assertEquals(180.0, screenAngle(100.0, 100.0), 1e-9)
        assertEquals(90.0, screenAngle(190.0, 100.0), 1e-9)
    }

    @Test
    fun `挤在一起的星体被推开到最小间距，保持环上次序`() {
        val placed = spreadAngles(listOf("a" to 10.0, "b" to 11.0, "c" to 12.0, "d" to 200.0), minGap = 11.2)
        val sorted = placed.entries.sortedBy { it.value }.map { it.key }
        assertEquals(listOf("a", "b", "c", "d"), sorted)
        assertTrue(placed.getValue("b") - placed.getValue("a") >= 11.19)
        assertTrue(placed.getValue("c") - placed.getValue("b") >= 11.19)
        assertEquals(200.0, placed.getValue("d"), 1e-9)
    }

    @Test
    fun `首尾跨零度也会推开`() {
        val placed = spreadAngles(listOf("a" to 1.0, "b" to 359.0), minGap = 11.2)
        val gap = abs(((placed.getValue("a") - placed.getValue("b")) % 360 + 360) % 360)
        assertTrue(gap >= 11.19)
    }
}
