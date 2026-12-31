package chunfen.mingli.feature

import chunfen.mingli.data.LunarCalendar
import chunfen.mingli.data.LunarDate
import java.time.LocalDate

/** 公历可选的最早日期 */
val EARLIEST_DATE: LocalDate = LocalDate.of(1900, 1, 1)

/** 起局时间最晚到这一天 */
val LATEST_DATE: LocalDate = LocalDate.of(2100, 12, 31)

/**
 * 日期选择器里的候选值。农历闰月用负月号；确认之前不写回表单。
 */
data class DatePick(
    val lunar: Boolean,
    val year: Int,
    val month: Int,
    val day: Int,
    /** 上一次改动让日超出了当月天数，已收到月底 */
    val clamped: Boolean = false,
) {

    /** 改年、月或日；不存在的闰月回到同名平月，越界的日收到月底 */
    fun select(
        year: Int = this.year,
        month: Int = this.month,
        day: Int = this.day,
        calendar: LunarCalendar,
    ): DatePick {
        var nextMonth = month
        if (lunar && calendar.months(year).none { it.month == nextMonth }) nextMonth = kotlin.math.abs(nextMonth)
        val max = daysOf(year, nextMonth, calendar)
        return DatePick(lunar, year, nextMonth, day.coerceAtMost(max), clamped = day > max)
    }

    fun daysOf(year: Int, month: Int, calendar: LunarCalendar): Int =
        if (lunar) {
            calendar.months(year).first { it.month == month }.days
        } else {
            LocalDate.of(year, month, 1).lengthOfMonth()
        }

    fun toSolar(calendar: LunarCalendar): LocalDate? =
        if (lunar) calendar.toSolar(LunarDate(year, month, day)) else LocalDate.of(year, month, day)

    /** 按当前选择换到另一种历法 */
    fun switchTo(toLunar: Boolean, calendar: LunarCalendar): DatePick {
        if (toLunar == lunar) return this
        val solar = toSolar(calendar) ?: return this
        if (!toLunar) return DatePick(false, solar.year, solar.monthValue, solar.dayOfMonth)
        val date = calendar.toLunar(solar) ?: return this
        return DatePick(true, date.year, date.month, date.day)
    }

    /** 确认时的范围检查：出生日期不能晚于今天，起局可到 2100 年底 */
    fun rangeError(calendar: LunarCalendar, today: LocalDate, birth: Boolean): String? {
        val solar = toSolar(calendar) ?: return "这个日期不存在。"
        if (solar.isBefore(EARLIEST_DATE)) return "最早可选公历 1900 年 1 月 1 日。"
        if (birth && solar.isAfter(today)) return "出生日期不能晚于今天。"
        if (solar.isAfter(LATEST_DATE)) return "最晚可选公历 2100 年 12 月 31 日。"
        return null
    }

    companion object {
        /** 从表单的文本值起步；空白时定位到 1993 年 10 月 13 日 */
        fun start(year: String, month: String, day: String, lunar: Boolean, leap: Boolean): DatePick {
            val y = year.toIntOrNull()
            val m = month.toIntOrNull()
            val d = day.toIntOrNull()
            return if (y == null || m == null || d == null) {
                DatePick(false, 1993, 10, 13)
            } else {
                DatePick(lunar, y, if (lunar && leap) -m else m, d)
            }
        }
    }
}

/** 时辰序号（子 0 … 亥 11）对应的偶数整点；子时取当日零点 */
fun hourOfPeriod(period: Int): Int = period * 2

/** 钟表小时落在哪个时辰 */
fun periodOfHour(hour: Int): Int = (hour + 1) / 2 % 12

const val PERIOD_NAMES = "子丑寅卯辰巳午未申酉戌亥"

/** 时辰区间，如 `23–01` */
fun periodRange(period: Int): String = "%02d–%02d".format((period * 2 + 23) % 24, period * 2 + 1)

private const val MONTH_NAMES = "正二三四五六七八九十冬腊"
private const val DIGITS = "一二三四五六七八九"

fun lunarMonthName(month: Int): String = (if (month < 0) "闰" else "") + MONTH_NAMES[kotlin.math.abs(month) - 1] + "月"

fun lunarDayName(day: Int): String = when (day) {
    10 -> "初十"
    20 -> "二十"
    30 -> "三十"
    else -> "初十廿"[day / 10].toString() + DIGITS[day % 10 - 1]
}

fun lunarLabel(year: Int, month: Int, day: Int): String = "${year}年${lunarMonthName(month)}${lunarDayName(day)}"

/** 表单里显示的日期；缺任一项返回 null */
fun dateLabel(year: String, month: String, day: String, lunar: Boolean, leap: Boolean): String? {
    val y = year.toIntOrNull() ?: return null
    val m = month.toIntOrNull()?.takeIf { it in 1..12 } ?: return null
    val d = day.toIntOrNull()?.takeIf { it in 1..31 } ?: return null
    return when {
        !lunar -> "${y}年${m}月${d}日"
        d <= 30 -> "农历 " + lunarLabel(y, if (leap) -m else m, d)
        else -> null
    }
}
