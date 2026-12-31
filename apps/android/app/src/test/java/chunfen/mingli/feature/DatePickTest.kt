package chunfen.mingli.feature

import chunfen.mingli.data.LunarCalendar
import java.io.File
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DatePickTest {

    private val calendar = LunarCalendar.parse(File("src/main/assets/lunar-months.json").readText())
    private val today = LocalDate.of(2026, 12, 31)

    @Test
    fun `空白时定位到默认日期`() {
        val pick = DatePick.start("", "", "", lunar = false, leap = false)
        assertEquals(DatePick(false, 1993, 10, 13), pick)
    }

    @Test
    fun `切换历法按当前选择换算并可换回`() {
        val solar = DatePick(false, 2023, 3, 25)
        val lunar = solar.switchTo(true, calendar)
        assertEquals(DatePick(true, 2023, -2, 4), lunar)
        assertEquals(solar, lunar.switchTo(false, calendar))
    }

    @Test
    fun `月变更时越界的日收到月底并标记`() {
        val pick = DatePick(false, 2023, 1, 31).select(month = 2, calendar = calendar)
        assertEquals(28, pick.day)
        assertTrue(pick.clamped)
        assertFalse(pick.select(day = 10, calendar = calendar).clamped)
    }

    @Test
    fun `年变更后闰月不存在时回到同名平月`() {
        val pick = DatePick(true, 2023, -2, 15).select(year = 2024, calendar = calendar)
        assertEquals(2, pick.month)
        assertEquals(15, pick.day)
    }

    @Test
    fun `越出范围给出原因`() {
        assertEquals("出生日期不能晚于今天。", DatePick(false, 2027, 1, 1).rangeError(calendar, today, birth = true))
        assertEquals("最早可选公历 1900 年 1 月 1 日。", DatePick(true, 1899, 11, 1).rangeError(calendar, today, birth = true))
        assertNull(DatePick(false, 2100, 12, 31).rangeError(calendar, today, birth = false))
        assertNull(DatePick(false, 2026, 12, 31).rangeError(calendar, today, birth = true))
    }

    @Test
    fun `时辰按偶数整点取值`() {
        assertEquals(0, hourOfPeriod(0))
        assertEquals(22, hourOfPeriod(11))
        assertEquals(0, periodOfHour(23))
        assertEquals(0, periodOfHour(0))
        assertEquals(5, periodOfHour(9))
    }

    @Test
    fun `农历日期标签`() {
        assertEquals("农历 2023年闰二月初四", dateLabel("2023", "2", "4", lunar = true, leap = true))
        assertEquals("1993年10月13日", dateLabel("1993", "10", "13", lunar = false, leap = false))
        assertEquals("农历 1993年八月廿八", dateLabel("1993", "8", "28", lunar = true, leap = false))
    }
}
