package chunfen.mingli.result

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 样例是安卓 bundle 在固定时刻的真实结果 */
class QimenResultTest {

    private val payload = File("src/test/resources/qimen-payload-fixture.json").readText()

    private val result = QimenResult.parse(payload)!!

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
    fun `九宫按洛书排列`() {
        assertEquals(listOf(4, 9, 2, 3, 5, 7, 8, 1, 6), result.board.map { it.luoshu })
        assertEquals("阴遁六局", result.juText)
        assertEquals(3, result.stance.reasons.size)
        assertEquals("偏顺", result.stance.label)
    }

    @Test
    fun `缺九宫或定调时判为不可解析`() {
        assertNull(QimenResult.parse(without("baseResult.board")))
        assertNull(QimenResult.parse(without("stance")))
        assertNull(QimenResult.parse(without("baseResult.chartMeta")))
        assertNull(QimenResult.parse("{}"))
    }

    @Test
    fun `标记超过三项时列前两项及余数`() {
        val plain = result.board.first().copy(
            isValueSymbol = false, isValueDoor = false, isVoid = false, isHorse = false,
            isPunishment = false, isGrave = false, isDoorPressure = false, jiGanStem = null,
        )
        val cell = plain.copy(isValueSymbol = true, isValueDoor = true, isVoid = true, isHorse = true)
        assertEquals(listOf("值符", "值使", "+2"), cellMarks(cell).map { it.first })
        assertEquals(listOf("值符", "值使", "○空", "马"), allMarks(cell).map { it.first })
        assertEquals(emptyList<String>(), cellMarks(plain).map { it.first })
    }

    @Test
    fun `八门吉凶`() {
        assertEquals(listOf("good", "bad", "mid"), listOf("开门", "死门", "景门").map(::doorTone))
    }

    @Test
    fun `应期拆成说明与时间`() {
        assertEquals("用神本位应期" to "午时（11:00）", splitPeriod("用神本位应期：午时（11:00）"))
        assertEquals("" to "近三日内", splitPeriod("近三日内"))
    }

    @Test
    fun `解读文字里的宫名能定位到宫`() {
        val spans = palaceMentions("主用神落离九宫，兑七宫受制，中宫不计", result.board)
        assertEquals(listOf("离九宫" to 9, "兑七宫" to 7), spans.map { it.second to it.third })
    }
}
