package chunfen.mingli.engine

import org.json.JSONArray
import org.json.JSONObject

/**
 * 把沙箱产出的投影 JSON 与工单 01 的黄金快照逐字段比对。
 *
 * 口径与工单 01 一致：**要求精确相等，不设容差**。浮点已在投影阶段按固定位数舍入，
 * 快照与沙箱产出应当逐字节相同。
 */
object GoldenComparator {

    /** 比对结果。 */
    data class Comparison(
        val matches: Boolean,
        /** 第一条不一致的字段路径（不含前导 `$`） */
        val diffPath: String?,
        /** 沙箱侧取值 */
        val actualValue: String?,
        /** 快照侧取值 */
        val expectedValue: String?,
    ) {
        fun describe(): String =
            if (matches) {
                "一致"
            } else {
                "不一致 @$diffPath：沙箱=${actualValue ?: "缺失"} 快照=${expectedValue ?: "缺失"}"
            }
    }

    /**
     * 比对两份 JSON 文本。
     * 解析失败时返回不一致并说明原因 —— 不能把「解析不了」当成「一致」。
     */
    fun compare(actualJson: String, expectedJson: String): Comparison {
        val actual = try {
            JSONObject(actualJson)
        } catch (error: Exception) {
            return Comparison(false, "(解析失败)", error.message, null)
        }
        val expected = try {
            JSONObject(expectedJson)
        } catch (error: Exception) {
            return Comparison(false, "(快照解析失败)", actualJson.take(120), error.message)
        }
        return compareValues(actual, expected, "")
    }

    private fun compareValues(actual: Any?, expected: Any?, path: String): Comparison {
        if (actual is JSONObject && expected is JSONObject) {
            val keys = (actual.keys().asSequence() + expected.keys().asSequence()).toSet()
            for (key in keys) {
                val childPath = if (path.isEmpty()) key else "$path.$key"
                val result = compareValues(actual.opt(key), expected.opt(key), childPath)
                if (!result.matches) return result
            }
            return Comparison(true, null, null, null)
        }
        if (actual is JSONArray && expected is JSONArray) {
            if (actual.length() != expected.length()) {
                return Comparison(false, "$path.length", actual.length().toString(), expected.length().toString())
            }
            for (index in 0 until actual.length()) {
                val result = compareValues(actual.opt(index), expected.opt(index), "$path[$index]")
                if (!result.matches) return result
            }
            return Comparison(true, null, null, null)
        }
        // org.json 把缺失键和 JSON null 都读成 JSONObject.NULL，这里统一处理
        val actualText = normalize(actual)
        val expectedText = normalize(expected)
        if (actualText != expectedText) {
            return Comparison(false, path.ifEmpty { "(根)" }, actualText, expectedText)
        }
        return Comparison(true, null, null, null)
    }

    /** 取值文本化：数字保持原样，null 与缺失统一成 "null"。 */
    private fun normalize(value: Any?): String = when {
        value == null || value === JSONObject.NULL -> "null"
        value is JSONObject -> value.toString()
        value is JSONArray -> value.toString()
        else -> value.toString()
    }
}
