package chunfen.mingli.result

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 样例是安卓 bundle 在固定时刻的真实结果 */
class BaziResultTest {

    private val payload = File("src/test/resources/bazi-payload-fixture.json").readText()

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
    fun `四柱、校正时间和各段解读都能取到`() {
        val result = BaziResult.parse(payload)!!
        assertEquals(listOf("癸酉", "壬戌", "丁卯", "甲辰"), result.pillars.map { it.name })
        assertEquals("07:25", "%02d:%02d".format(result.correct.hour, result.correct.minute))
        assertEquals("七杀", result.pillars[0].stemTenGod)
        assertEquals(5, result.elements.size)
        assertEquals(6, result.decades.size)
        assertEquals(5, result.lifeDimensions.size)
        assertEquals(5, result.modules.size)
        assertEquals(6, result.decades.count { it.insight != null })
    }

    @Test
    fun `缺核心数组时判为不可解析`() {
        assertNull(BaziResult.parse(without("pillars")))
        assertNull(BaziResult.parse(without("elements")))
        assertNull(BaziResult.parse(without("baziBasis.pillars")))
        assertNull(BaziResult.parse(without("correct")))
        assertNull(BaziResult.parse("{}"))
        assertNull(BaziResult.parse("不是 JSON"))
    }

    @Test
    fun `缺可选说明时仍可读盘面`() {
        val result = BaziResult.parse(without("modules"))!!
        assertEquals(0, result.modules.size)
        assertEquals(4, result.pillars.size)
    }
}
