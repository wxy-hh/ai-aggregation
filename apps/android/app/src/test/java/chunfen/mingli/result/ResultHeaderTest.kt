package chunfen.mingli.result

import chunfen.mingli.data.Birthplace
import chunfen.mingli.data.LunarCalendar
import chunfen.mingli.engine.BirthProfileForm
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ResultHeaderTest {

    private val calendar = LunarCalendar.parse(File("src/main/assets/lunar-months.json").readText())

    private val urumqi = Birthplace("天山区", "新疆维吾尔自治区乌鲁木齐市天山区", 43.79, 87.63, "Asia/Shanghai", false, emptyList())

    private val form = BirthProfileForm(name = "陈默", year = "1993", month = "10", day = "13", hour = "9", minute = "20", city = urumqi)

    private val corrected = CorrectedTime(1993, 10, 13, 7, 25)

    @Test
    fun `校正跨时辰时列出录入与排盘时刻`() {
        val header = ResultHeader.bazi(form, corrected, "甲辰", calendar)
        assertEquals("陈默 · 1993年10月13日 09:20 · 乾造", header.subtitle)
        assertEquals(
            listOf("农历 1993年八月廿八甲辰时", "乌鲁木齐", "录入 09:20 → 排盘 07:25 · 跨时辰"),
            header.chips,
        )
    }

    @Test
    fun `同一时辰内不提示校正`() {
        val header = ResultHeader.bazi(form, CorrectedTime(1993, 10, 13, 9, 5), "乙巳", calendar)
        assertFalse(header.chips.any { it.startsWith("录入") })
    }

    @Test
    fun `跨日时列出新日期`() {
        val header = ResultHeader.bazi(form.copy(hour = "0", minute = "30"), CorrectedTime(1993, 10, 12, 22, 35), "辛亥", calendar)
        assertTrue(header.chips.last().contains("排盘 1993-10-12 22:35 · 跨日 · 跨时辰"))
    }

    @Test
    fun `没选城市标注未校正`() {
        val header = ResultHeader.bazi(form.copy(city = null), CorrectedTime(1993, 10, 13, 9, 20), "乙巳", calendar)
        assertTrue("未做真太阳时校正" in header.chips)
    }

    @Test
    fun `农历录入换成公历显示`() {
        val lunar = form.copy(calendarType = BirthProfileForm.CALENDAR_LUNAR, month = "8", day = "28")
        assertTrue(ResultHeader.bazi(lunar, corrected, "甲辰", calendar).subtitle.contains("1993年10月13日"))
    }

    @Test
    fun `紫微头部用盘上的阳历与时辰`() {
        val header = ResultHeader.ziwei(form, corrected, "1993-10-13", "辰时", calendar)
        assertEquals("陈默 · 1993-10-13 辰时", header.subtitle)
        assertEquals(listOf("录入 09:20 → 排盘 07:25 · 跨时辰"), header.chips)
    }
}
