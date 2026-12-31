package chunfen.mingli.feature

import chunfen.mingli.data.Birthplace
import chunfen.mingli.data.FormCodec
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.QimenForm
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FormRulesTest {

    private val today = LocalDate.of(2026, 12, 31)

    private val shanghai = Birthplace("黄浦区", "上海市上海城区黄浦区", 31.23, 121.48, "Asia/Shanghai", false, emptyList())
    private val london = Birthplace("伦敦", "英国伦敦", 51.5, -0.12, "Europe/London", true, emptyList())

    private val filled = BirthProfileForm(year = "1993", month = "10", day = "13", hour = "9", minute = "20")

    private fun errors(discipline: Discipline, self: BirthProfileForm, partner: BirthProfileForm = filled) =
        FormRules.validate(discipline, self, partner, QimenForm(), today)

    @Test
    fun `八字缺日期和时间时分别在对应行报错，出生地选填`() {
        val result = errors(Discipline.BAZI, BirthProfileForm())
        assertEquals("请选择出生日期", result["self.date"])
        assertEquals("请选择出生时间", result["self.time"])
        assertNull(result["self.city"])
        // 第一个错处排在最前
        assertEquals("self.date", result.keys.first())
    }

    @Test
    fun `填齐后没有错误`() {
        assertTrue(errors(Discipline.BAZI, filled).isEmpty())
        assertTrue(errors(Discipline.ZIWEI, filled).isEmpty())
    }

    @Test
    fun `未来日期和不存在的公历日期被拦下`() {
        assertEquals("出生日期不能晚于今天", errors(Discipline.BAZI, filled.copy(year = "2027"))["self.date"])
        assertEquals("这个月没有 30 号", errors(Discipline.BAZI, filled.copy(month = "2", day = "30"))["self.date"])
        assertNull(errors(Discipline.BAZI, filled.copy(year = "2026", month = "12", day = "31"))["self.date"])
    }

    @Test
    fun `农历二月三十是合法日期`() {
        val lunar = filled.copy(calendarType = BirthProfileForm.CALENDAR_LUNAR, month = "2", day = "30")
        assertNull(errors(Discipline.BAZI, lunar)["self.date"])
    }

    @Test
    fun `时分越界在时间行报错`() {
        assertEquals("小时要在 0 到 23 之间", errors(Discipline.BAZI, filled.copy(hour = "24"))["self.time"])
        assertEquals("分钟要在 0 到 59 之间", errors(Discipline.BAZI, filled.copy(minute = "60"))["self.time"])
    }

    @Test
    fun `星座必须选出生地`() {
        assertEquals("请选择出生地", errors(Discipline.ASTROLOGY, filled)["self.city"])
    }

    @Test
    fun `合盘两人分别报错`() {
        val result = errors(Discipline.COMPATIBILITY, filled, BirthProfileForm())
        assertEquals("请选择出生日期", result["partner.date"])
        assertNull(result["self.date"])
    }

    @Test
    fun `海外城市只给星座用`() {
        val self = filled.copy(city = london)
        assertNull(FormRules.viewFor(Discipline.BAZI, self).city)
        assertEquals(london, FormRules.viewFor(Discipline.ASTROLOGY, self).city)
    }

    @Test
    fun `非星座页改别的字段不会丢掉草稿里的海外城市`() {
        val draft = filled.copy(city = london)
        val edited = FormRules.viewFor(Discipline.BAZI, draft).copy(name = "陈默")
        val merged = FormRules.mergeSelf(Discipline.BAZI, draft, edited)
        assertEquals("陈默", merged.name)
        assertEquals(london, merged.city)
    }

    @Test
    fun `非星座页选了城市会替换掉海外城市`() {
        val draft = filled.copy(city = london)
        val edited = FormRules.viewFor(Discipline.BAZI, draft).copy(city = shanghai)
        assertEquals(shanghai, FormRules.mergeSelf(Discipline.BAZI, draft, edited).city)
    }

    @Test
    fun `上次资料按经纬度找回城市，旧格式按全名`() {
        // 同名不同经纬的两条
        val first = Birthplace("皇城镇", "甘肃省张掖市肃南皇城镇", 37.9, 101.8, "Asia/Shanghai", false, emptyList())
        val second = first.copy(lat = 38.8, lon = 99.6)
        val saved = FormCodec.decode(FormCodec.encode(filled.copy(city = second)))!!
        assertEquals(second, saved.cityIn(listOf(first, second)))

        val legacy = FormCodec.decode("""{"year":"1993","city":"甘肃省张掖市肃南皇城镇"}""")!!
        assertEquals(first, legacy.cityIn(listOf(first, second)))
    }
}
