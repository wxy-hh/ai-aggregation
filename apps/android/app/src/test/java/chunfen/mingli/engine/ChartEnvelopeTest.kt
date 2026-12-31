package chunfen.mingli.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 版本信封解析：正例与反例都要有 */
class ChartEnvelopeTest {

    @Test
    fun 正常信封() {
        val json = """
            {"ok":true,"discipline":"bazi","engineVersion":"0.1.0+abc123def456","schemaVersion":1,
             "elapsedMs":42,"payload":{"baziBasis":{"dayMaster":"庚"}}}
        """.trimIndent()
        val outcome = ChartEnvelopeParser.parse(Discipline.BAZI, json)
        assertTrue("应该是成功", outcome is ChartOutcome.Ok)
        val envelope = (outcome as ChartOutcome.Ok).envelope
        assertEquals("bazi", envelope.discipline)
        assertEquals("0.1.0+abc123def456", envelope.engineVersion)
        assertEquals(1, envelope.schemaVersion)
        assertEquals(42L, envelope.elapsedMs)
        assertTrue("payload 要带盘面数据", envelope.payload.contains("baziBasis"))
    }

    @Test
    fun 错误信封给出错误码与中文说明() {
        val json = """{"ok":false,"error":{"code":"INVALID_INPUT","message":"请先选择出生城市再排盘"}}"""
        val outcome = ChartEnvelopeParser.parse(Discipline.QIMEN, json)
        assertTrue("应该是失败", outcome is ChartOutcome.Failed)
        val error = (outcome as ChartOutcome.Failed).error
        assertEquals("INVALID_INPUT", error.code)
        assertEquals("请先选择出生城市再排盘", error.message)
    }

    @Test
    fun 缺版本字段算无效() {
        val json = """{"ok":true,"discipline":"bazi","payload":{}}"""
        val outcome = ChartEnvelopeParser.parse(Discipline.BAZI, json)
        assertTrue("应该是失败", outcome is ChartOutcome.Failed)
        assertEquals(ChartEnvelopeParser.ERROR_INVALID, (outcome as ChartOutcome.Failed).error.code)
    }

    @Test
    fun 不是JSON算无效() {
        val outcome = ChartEnvelopeParser.parse(Discipline.BAZI, "沙箱崩了")
        assertTrue("应该是失败", outcome is ChartOutcome.Failed)
        assertEquals(ChartEnvelopeParser.ERROR_INVALID, (outcome as ChartOutcome.Failed).error.code)
    }

    @Test
    fun 没有payload也要能读出版本() {
        val json = """{"ok":true,"discipline":"qimen","engineVersion":"0.1.0+1","schemaVersion":1,"elapsedMs":7}"""
        val outcome = ChartEnvelopeParser.parse(Discipline.QIMEN, json)
        assertTrue("应该是成功", outcome is ChartOutcome.Ok)
        assertEquals(7L, (outcome as ChartOutcome.Ok).envelope.elapsedMs)
    }
}
