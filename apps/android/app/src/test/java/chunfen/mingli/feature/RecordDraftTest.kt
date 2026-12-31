package chunfen.mingli.feature

import chunfen.mingli.data.Birthplace
import chunfen.mingli.data.DestinyArchive
import chunfen.mingli.engine.AstroOptions
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.CompatOptions
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.EngineInputBuilders
import chunfen.mingli.engine.QimenForm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RecordDraftTest {

    private val beijing = Birthplace("东城区", "北京市北京城区东城区", 39.928353, 116.416357, "Asia/Shanghai", false, emptyList())
    private val places = listOf(beijing)
    private val me = BirthProfileForm(name = "陈默", year = "1993", month = "10", day = "13", hour = "09", minute = "20", city = beijing)
    private val other = me.copy(name = "林晚", gender = "female", year = "1995", month = "1", day = "16", hour = "19", minute = "40")

    private fun restore(discipline: Discipline, input: String, summary: String = "") =
        draftFromRecord(discipline, input, summary, places, BirthProfileForm())!!

    @Test
    fun `八字输入能原样还原（含农历闰月）`() {
        val lunar = me.copy(calendarType = "lunar", leapMonth = true, year = "2023", month = "2", day = "4")
        val input = EngineInputBuilders.birthProfile(lunar).toString()
        val draft = restore(Discipline.BAZI, input)
        assertEquals(input, EngineInputBuilders.birthProfile(draft.self).toString())
        assertEquals(beijing, draft.self.city)
    }

    @Test
    fun `没选城市的记录还原后仍是空`() {
        val input = EngineInputBuilders.birthProfile(me.copy(city = null)).toString()
        assertNull(restore(Discipline.ZIWEI, input).self.city)
    }

    @Test
    fun `合盘还原双方、关系与关注，但要重新勾选同意`() {
        val options = CompatOptions(relation = "partnership", tags = listOf("如何决策"), consent = true, fromRecordId = "r1")
        val input = EngineInputBuilders.compatibility(me, other, options).toString()
        val draft = restore(Discipline.COMPATIBILITY, input)
        assertEquals(false, draft.compat.consent)
        assertEquals(input, EngineInputBuilders.compatibility(draft.self, draft.partner, draft.compat).toString())
    }

    @Test
    fun `奇门按经度和摘要里的地点找回城市，时间视为手动`() {
        val qimen = QimenForm("2026", "9", "16", "20", "0", beijing, category = "wealth", juMethod = "zhirun", outputLength = "brief")
        val input = EngineInputBuilders.qimen(qimen).toString()
        val draft = restore(Discipline.QIMEN, input, "财务投资 · 2026-09-16 20:00 · 北京市北京城区东城区")
        assertTrue(draft.qimen.manual)
        assertEquals(beijing, draft.qimen.city)
        assertEquals(input, EngineInputBuilders.qimen(draft.qimen).toString())
    }

    @Test
    fun `星座还原时间精度、时段、重复时刻选择和主题`() {
        val options = AstroOptions(precision = "approximate", slot = "09:00-12:00", topic = "love")
        val input = EngineInputBuilders.astrology(me, options).toString()
        val draft = restore(Discipline.ASTROLOGY, input)
        assertEquals(input, EngineInputBuilders.astrology(draft.self, draft.astro).toString())
    }

    @Test
    fun `解析不了的输入返回空`() {
        assertNull(draftFromRecord(Discipline.BAZI, "不是 JSON", "", places, BirthProfileForm()))
        assertNull(draftFromRecord(Discipline.COMPATIBILITY, "{}", "", places, BirthProfileForm()))
    }

    private fun record(discipline: Discipline, input: String, summary: String = "", schema: Int = 2) = DestinyArchive(
        "id", discipline.id, "chart", schema, "e", 0, 0, input, "{}", summary, 0,
    )

    private val relations = mapOf("romance" to "恋爱")

    @Test
    fun `列表标题和说明`() {
        val bazi = recordLabel(record(Discipline.BAZI, EngineInputBuilders.birthProfile(me).toString()), relations)
        assertEquals("陈默", bazi.title)
        assertEquals("八字 · 1993-10-13 09:20 北京", bazi.detail)
        assertEquals(false, bazi.uncorrected)

        val bare = recordLabel(record(Discipline.BAZI, EngineInputBuilders.birthProfile(me.copy(name = "", city = null)).toString()), relations)
        assertEquals("未署名", bare.title)
        assertTrue(bare.uncorrected)

        val pair = recordLabel(record(Discipline.COMPATIBILITY, EngineInputBuilders.compatibility(me, other).toString()), relations)
        assertEquals("陈默 × 林晚", pair.title)
        assertEquals("合盘 · 恋爱 · 1993-10-13 09:20 北京", pair.detail)

        val qimen = QimenForm("2026", "9", "16", "20", "0", beijing)
        val label = recordLabel(
            record(Discipline.QIMEN, EngineInputBuilders.qimen(qimen).toString(), "事业发展 · 2026-09-16 20:00 · 北京市北京城区东城区"),
            relations,
        )
        assertEquals("事业发展", label.title)
        assertEquals("奇门 · 2026-09-16 20:00 北京", label.detail)

        val unknown = EngineInputBuilders.astrology(me, AstroOptions(precision = "unknown")).toString()
        assertEquals("星座 · 1993-10-13 时间未知 北京", recordLabel(record(Discipline.ASTROLOGY, unknown), relations).detail)
    }

    @Test
    fun `旧版记录只给说明`() {
        val label = recordLabel(record(Discipline.BAZI, "{}", schema = 1), relations)
        assertEquals("旧版八字记录", label.title)
        assertEquals("旧版格式 · 暂无法展示盘面", label.detail)
    }
}
