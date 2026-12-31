package chunfen.mingli.data

import java.io.File
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 期望值取自引擎同一份农历库 */
class LunarCalendarTest {

    private val calendar = LunarCalendar.parse(File("src/main/assets/lunar-months.json").readText())

    @Test
    fun `公历转农历`() {
        assertEquals(LunarDate(1993, 8, 28), calendar.toLunar(LocalDate.of(1993, 10, 13)))
        assertEquals(LunarDate(1899, 12, 1), calendar.toLunar(LocalDate.of(1900, 1, 1)))
        assertEquals(LunarDate(2023, -2, 4), calendar.toLunar(LocalDate.of(2023, 3, 25)))
        assertEquals(LunarDate(2026, 11, 23), calendar.toLunar(LocalDate.of(2026, 12, 31)))
        assertEquals(LunarDate(2100, 12, 1), calendar.toLunar(LocalDate.of(2100, 12, 31)))
    }

    @Test
    fun `农历转公历含闰月`() {
        assertEquals(LocalDate.of(2023, 3, 22), calendar.toSolar(LunarDate(2023, -2, 1)))
        assertEquals(LocalDate.of(2023, 3, 21), calendar.toSolar(LunarDate(2023, 2, 30)))
        assertEquals(LocalDate.of(1993, 10, 13), calendar.toSolar(LunarDate(1993, 8, 28)))
        assertEquals(LocalDate.of(1900, 1, 1), calendar.toSolar(LunarDate(1899, 12, 1)))
    }

    @Test
    fun `闰月单独列出且排在同名月之后`() {
        assertEquals(listOf(1, 2, -2, 3), calendar.months(2023).take(4).map { it.month })
        assertEquals(29, calendar.months(2023).first { it.month == -2 }.days)
        assertEquals(0, calendar.months(2024).count { it.month < 0 })
    }

    @Test
    fun `不存在的农历日期换不出公历`() {
        assertNull(calendar.toSolar(LunarDate(2024, -2, 1)))
        assertNull(calendar.toSolar(LunarDate(2023, -2, 30)))
        assertNull(calendar.toSolar(LunarDate(2101, 1, 1)))
    }
}
