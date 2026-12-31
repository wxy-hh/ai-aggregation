package chunfen.mingli.feature

import chunfen.mingli.data.Birthplace
import chunfen.mingli.data.LunarCalendar
import chunfen.mingli.engine.AstroOptions
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.QimenForm
import java.io.File
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AstroCompatRulesTest {

    private val calendar = LunarCalendar.parse(File("src/main/assets/lunar-months.json").readText())
    private val today = LocalDate.of(2026, 12, 31)
    private val beijing = Birthplace("东城区", "北京市北京城区东城区", 39.93, 116.42, "Asia/Shanghai", false, emptyList())
    private val filled = BirthProfileForm(name = "周屿", year = "1994", month = "1", day = "10", hour = "10", minute = "30", city = beijing)

    private fun errors(self: BirthProfileForm, astro: AstroOptions) =
        FormRules.validate(Discipline.ASTROLOGY, self, BirthProfileForm(), QimenForm(), today, astro)

    @Test
    fun `大约档要选时段，不知道档不要时间`() {
        val noTime = filled.copy(hour = "", minute = "")
        assertEquals("请选择一个时段", errors(noTime, AstroOptions(precision = "approximate"))["self.slot"])
        assertEquals(emptyMap<String, String>(), errors(noTime, AstroOptions(precision = "approximate", slot = "09:00-12:00")))
        assertEquals(emptyMap<String, String>(), errors(noTime, AstroOptions(precision = "unknown")))
        assertEquals("请选择出生时间", errors(noTime, AstroOptions())["self.time"])
    }

    @Test
    fun `夏令时拨快缺口要求改时间`() {
        val gap = filled.copy(year = "1991", month = "4", day = "14", hour = "2", minute = "30")
        assertEquals("夏令时拨快，当地没有这一时刻，请重新选择。", errors(gap, AstroOptions())["self.time"])
    }

    @Test
    fun `回拨的重复时刻要二选一`() {
        val repeated = filled.copy(year = "1991", month = "9", day = "15", hour = "1", minute = "30")
        assertEquals("请选择第一次或第二次。", errors(repeated, AstroOptions())["self.dst"])
        assertNull(errors(repeated, AstroOptions(disambiguation = "second"))["self.dst"])
        assertEquals(
            listOf("第一次 UTC+9", "第二次 UTC+8"),
            WallClockCheck.of(repeated, "Asia/Shanghai").labels,
        )
    }

    @Test
    fun `星座看到农历资料换算后的公历，没改日期时草稿保留农历`() {
        val lunar = filled.copy(calendarType = BirthProfileForm.CALENDAR_LUNAR, year = "1993", month = "8", day = "28")
        val view = FormRules.viewFor(Discipline.ASTROLOGY, lunar, calendar)
        assertEquals(listOf("solar", "1993", "10", "13"), listOf(view.calendarType, view.year, view.month, view.day))
        val merged = FormRules.mergeSelf(Discipline.ASTROLOGY, lunar, view.copy(name = "陈默"), calendar)
        assertEquals(listOf("lunar", "1993", "8", "28", "陈默"), listOf(merged.calendarType, merged.year, merged.month, merged.day, merged.name))
        val changed = FormRules.mergeSelf(Discipline.ASTROLOGY, lunar, view.copy(day = "14"), calendar)
        assertEquals("solar", changed.calendarType)
    }

    @Test
    fun `约时档换了人或换了生日，不沿用原来的准确时间`() {
        val owner = TimeOwner.of(filled, calendar)
        assertEquals("10", FormRules.keepTime(owner, filled, calendar).hour)
        assertEquals("", FormRules.keepTime(owner, filled.copy(name = "林晚"), calendar).hour)
        assertEquals("", FormRules.keepTime(owner, filled.copy(day = "11"), calendar).minute)
    }

    @Test
    fun `合盘双方都要选出生地`() {
        val result = FormRules.validate(Discipline.COMPATIBILITY, filled, filled.copy(city = null), QimenForm(), today)
        assertEquals("请选择出生地", result["partner.city"])
        assertNull(result["self.city"])
    }
}
