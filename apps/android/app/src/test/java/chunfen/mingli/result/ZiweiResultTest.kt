package chunfen.mingli.result

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** 样例是安卓 bundle 在固定时刻的真实结果 */
class ZiweiResultTest {

    private val payload = File("src/test/resources/ziwei-payload-fixture.json").readText()

    private val result = ZiweiResult.parse(payload)!!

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
    fun `十二宫、格局和解读都能取到`() {
        assertEquals(12, result.palaces.size)
        assertEquals("子丑寅卯辰巳午未申酉戌亥".toSet(), result.palaces.map { it.earthlyBranch[0] }.toSet())
        assertEquals("07:25", "%02d:%02d".format(result.correct.hour, result.correct.minute))
        assertEquals(2, result.patterns.size)
        assertEquals(5, result.overview.size)
        assertEquals(12, result.palaceReadings.size)
        assertTrue(result.glossary.containsKey("三方四正"))
    }

    @Test
    fun `三方四正按地支环序取偏移 4、8、6`() {
        val index = result.palaces.indexOfFirst { it.title == "命宫" }
        val (first, second, opposite) = result.relatives(index)
        assertEquals(listOf(4, 8, 6).map { (index + it) % 12 }, listOf(first, second, opposite))
        assertEquals(setOf("财帛宫", "官禄宫"), setOf(result.palaces[first].title, result.palaces[second].title))
        assertEquals("迁移宫", result.palaces[opposite].title)
    }

    @Test
    fun `缺十二宫或校正时间时判为不可解析`() {
        assertNull(ZiweiResult.parse(without("chart.palaces")))
        assertNull(ZiweiResult.parse(without("correct")))
        assertNull(ZiweiResult.parse("{}"))
    }

    @Test
    fun `缺解读时盘面仍可读`() {
        val bare = ZiweiResult.parse(without("report.patterns"))!!
        assertEquals(0, bare.patterns.size)
        assertEquals(12, bare.palaces.size)
    }

    @Test
    fun `杂曜缩写不与主辅星和宫名撞字`() {
        val taken = setOf('马', '官', '禄')
        assertEquals("巫", abbreviate("天巫", taken))
        assertEquals("天马", abbreviate("天马", taken))
        assertEquals("天官", abbreviate("天官", taken))
        assertEquals("旬空", abbreviate("旬空", taken))
    }

    @Test
    fun `身因同宫时少显几颗留出一行`() {
        assertEquals(2 to 2, cellLimits(dense = true, minorCount = 2))
        assertEquals(3 to 6, cellLimits(dense = false, minorCount = 3))
        assertEquals(2 to 6, cellLimits(dense = false, minorCount = 4))
    }
}
