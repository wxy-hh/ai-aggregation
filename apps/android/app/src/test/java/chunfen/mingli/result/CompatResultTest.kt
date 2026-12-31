package chunfen.mingli.result

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 样例是安卓 bundle 在固定时刻的真实结果 */
class CompatResultTest {

    private val payload = File("src/test/resources/compatibility-payload-fixture.json").readText()

    private val result = CompatResult.parse(payload)!!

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
    fun `双方四柱、四视角和分数都能取到`() {
        assertEquals(4, result.self.pillars.size)
        assertEquals(4, result.partner.pillars.size)
        assertEquals("林晚", result.partnerName)
        assertEquals(listOf("romance", "marriage", "friendship", "partnership"), result.views.keys.toList())
        assertEquals("romance", result.relation)
        assertEquals(6, result.views.getValue("romance").dimensions.size)
        assertEquals(3, result.scores.getValue("romance").basisLines.size)
    }

    @Test
    fun `缺四柱或某个视角没有分数时判为不可解析`() {
        assertNull(CompatResult.parse(without("facts.self")))
        assertNull(CompatResult.parse(without("scores.marriage")))
        assertNull(CompatResult.parse(without("report.views")))
        assertNull(CompatResult.parse("{}"))
    }

    @Test
    fun `展示分缺失时不拿命盘底分顶替`() {
        assertNull(CompatResult.parse(without("scores")))
    }

    @Test
    fun `关注项按选中顺序排前面，其余保持原序`() {
        val needs = result.views.getValue("romance").needs.self
        val tags = needs.map { it.tag }
        val focus = listOf(tags[2], tags[0])
        assertEquals(listOf(tags[2], tags[0], tags[1], tags[3]), sortByFocus(needs, focus).map { it.tag })
        assertEquals(tags, sortByFocus(needs, emptyList()).map { it.tag })
    }

    @Test
    fun `分数环按展示分乘零点六取整`() {
        assertEquals(44, ringTicks(74))
        assertEquals(51, ringTicks(85))
        assertEquals(0, ringTicks(0))
    }
}
