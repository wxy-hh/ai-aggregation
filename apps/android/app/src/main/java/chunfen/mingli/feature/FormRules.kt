package chunfen.mingli.feature

import chunfen.mingli.data.LunarCalendar
import chunfen.mingli.data.LunarDate
import chunfen.mingli.engine.AstroOptions
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.QimenForm
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset

/**
 * 表单的纯规则：逐行校验、各模块看到的本人草稿、草稿回写。
 *
 * 错误按行归类，键是 `self.date`、`partner.time`、`qimen.city` 这样的形式，
 * 按页面从上到下的顺序放进结果，第一个就是要滚过去的错处。
 */
object FormRules {

    /** 各模块看到的本人草稿：海外城市只给星座用；星座只认公历，农历资料换算后显示 */
    fun viewFor(discipline: Discipline, self: BirthProfileForm, calendar: LunarCalendar? = null): BirthProfileForm {
        if (discipline != Discipline.ASTROLOGY) {
            return if (self.city?.overseas == true) self.copy(city = null) else self
        }
        if (self.calendarType != BirthProfileForm.CALENDAR_LUNAR) return self
        val solar = solarDate(self, calendar) ?: return self.copy(
            calendarType = BirthProfileForm.CALENDAR_SOLAR, leapMonth = false, year = "", month = "", day = "",
        )
        return self.copy(
            calendarType = BirthProfileForm.CALENDAR_SOLAR,
            leapMonth = false,
            year = solar.year.toString(),
            month = solar.monthValue.toString(),
            day = solar.dayOfMonth.toString(),
        )
    }

    /** 某模块页改过表单后写回草稿：本页看不到的内容不能因此丢掉 */
    fun mergeSelf(
        discipline: Discipline,
        draft: BirthProfileForm,
        edited: BirthProfileForm,
        calendar: LunarCalendar? = null,
    ): BirthProfileForm {
        val view = viewFor(discipline, draft, calendar)
        var merged = if (edited.city == view.city) edited.copy(city = draft.city) else edited
        // 星座页看到的是换算后的公历；日期没动就保留原来的农历写法
        val sameDate = edited.calendarType == view.calendarType && edited.year == view.year &&
            edited.month == view.month && edited.day == view.day
        if (discipline == Discipline.ASTROLOGY && draft.calendarType == BirthProfileForm.CALENDAR_LUNAR && sameDate) {
            merged = merged.copy(
                calendarType = draft.calendarType,
                leapMonth = draft.leapMonth,
                year = draft.year,
                month = draft.month,
                day = draft.day,
            )
        }
        return merged
    }

    /** 表单日期对应的公历；填不全或不存在返回 null */
    fun solarDate(form: BirthProfileForm, calendar: LunarCalendar?): LocalDate? {
        val year = form.year.toIntOrNull() ?: return null
        val month = form.month.toIntOrNull() ?: return null
        val day = form.day.toIntOrNull() ?: return null
        return if (form.calendarType == BirthProfileForm.CALENDAR_LUNAR) {
            calendar?.toSolar(LunarDate(year, if (form.leapMonth) -month else month, day))
        } else {
            runCatching { LocalDate.of(year, month, day) }.getOrNull()
        }
    }

    /**
     * 星座的大约/不知道档不填准确时间：换了人或换了生日时，原来那个时间不能继续挂着。
     * [owner] 是离开准确档时这份时间属于谁。
     */
    fun keepTime(owner: TimeOwner?, form: BirthProfileForm, calendar: LunarCalendar?): BirthProfileForm =
        if (owner == null || owner == TimeOwner.of(form, calendar)) form else form.copy(hour = "", minute = "")

    fun validate(
        discipline: Discipline,
        self: BirthProfileForm,
        partner: BirthProfileForm,
        qimen: QimenForm,
        today: LocalDate = LocalDate.now(),
        astro: AstroOptions = AstroOptions(),
    ): Map<String, String> {
        val errors = linkedMapOf<String, String>()
        when (discipline) {
            Discipline.QIMEN -> {
                // 起局时间可以是将来
                dateError(qimen.year, qimen.month, qimen.day, lunar = false, "请选择起局日期", today = null)
                    ?.let { errors["qimen.date"] = it }
                timeError(qimen.hour, qimen.minute, "请选择起局时间")?.let { errors["qimen.time"] = it }
                if (qimen.city == null) errors["qimen.city"] = "请选择起局地点"
            }
            Discipline.COMPATIBILITY -> {
                person("self", self, today, errors, cityRequired = true)
                person("partner", partner, today, errors, cityRequired = true)
            }
            Discipline.ASTROLOGY -> astrology(self, astro, today, errors)
            else -> person("self", self, today, errors, cityRequired = false)
        }
        return errors
    }

    private fun astrology(
        self: BirthProfileForm,
        astro: AstroOptions,
        today: LocalDate,
        errors: MutableMap<String, String>,
    ) {
        dateError(self.year, self.month, self.day, lunar = false, "请选择出生日期", today)?.let { errors["self.date"] = it }
        when (astro.precision) {
            AstroOptions.PRECISION_ACCURATE ->
                timeError(self.hour, self.minute, "请选择出生时间")?.let { errors["self.time"] = it }
            AstroOptions.PRECISION_APPROXIMATE -> if (astro.slot.isEmpty()) errors["self.slot"] = "请选择一个时段"
        }
        val city = self.city
        if (city == null) errors["self.city"] = "请选择出生地"
        if (astro.precision != AstroOptions.PRECISION_ACCURATE || city == null) return
        if ("self.date" in errors || "self.time" in errors) return
        val wall = WallClockCheck.of(self, city.timezone)
        if (wall.nonexistent) errors["self.time"] = "夏令时拨快，当地没有这一时刻，请重新选择。"
        if (wall.labels.isNotEmpty() && astro.disambiguation.isEmpty()) errors["self.dst"] = "请选择第一次或第二次。"
    }

    private fun person(
        key: String,
        form: BirthProfileForm,
        today: LocalDate,
        errors: MutableMap<String, String>,
        cityRequired: Boolean,
    ) {
        val lunar = form.calendarType == BirthProfileForm.CALENDAR_LUNAR
        dateError(form.year, form.month, form.day, lunar, "请选择出生日期", today)?.let { errors["$key.date"] = it }
        timeError(form.hour, form.minute, "请选择出生时间")?.let { errors["$key.time"] = it }
        if (cityRequired && form.city == null) errors["$key.city"] = "请选择出生地"
    }

    /** 农历只挡格式与范围，月长与闰月由引擎判定 */
    private fun dateError(
        yearText: String,
        monthText: String,
        dayText: String,
        lunar: Boolean,
        missing: String,
        today: LocalDate?,
    ): String? {
        if (yearText.isEmpty() && monthText.isEmpty() && dayText.isEmpty()) return missing
        val year = yearText.toIntOrNull()?.takeIf { it in 1899..2100 } ?: return missing
        val month = monthText.toIntOrNull() ?: return "请填写月份"
        val day = dayText.toIntOrNull() ?: return "请填写日期"
        if (month !in 1..12) return "月份要在 1 到 12 之间"
        val maxDay = if (lunar) 30 else LocalDate.of(year, month, 1).lengthOfMonth()
        if (day !in 1..maxDay) return "这个月没有 $day 号"
        if (!lunar && today != null && LocalDate.of(year, month, day).isAfter(today)) return "出生日期不能晚于今天"
        return null
    }

    private fun timeError(hourText: String, minuteText: String, missing: String): String? {
        if (hourText.isEmpty() && minuteText.isEmpty()) return missing
        val hour = hourText.toIntOrNull() ?: return "请填写小时"
        val minute = minuteText.toIntOrNull() ?: return "请填写分钟"
        if (hour !in 0..23) return "小时要在 0 到 23 之间"
        if (minute !in 0..59) return "分钟要在 0 到 59 之间"
        return null
    }
}

/** 一份准确时间属于谁：称呼和实际生日 */
data class TimeOwner(val name: String, val solar: LocalDate?) {
    companion object {
        fun of(form: BirthProfileForm, calendar: LunarCalendar?) = TimeOwner(form.name.trim(), FormRules.solarDate(form, calendar))
    }
}

/** 当地钟表时刻的夏令时情况；界面先提示，引擎仍会做最终拒绝 */
data class WallClockCheck(
    /** 拨快造成这一时刻不存在 */
    val nonexistent: Boolean = false,
    /** 回拨造成两次：两个选项的文案；不重复时为空 */
    val labels: List<String> = emptyList(),
) {
    companion object {
        fun of(form: BirthProfileForm, timezone: String): WallClockCheck {
            val local = runCatching {
                LocalDateTime.of(
                    form.year.toInt(), form.month.toInt(), form.day.toInt(), form.hour.toInt(), form.minute.toInt(),
                )
            }.getOrNull() ?: return WallClockCheck()
            val offsets = runCatching { ZoneId.of(timezone).rules.getValidOffsets(local) }.getOrNull()
                ?: return WallClockCheck()
            return when (offsets.size) {
                0 -> WallClockCheck(nonexistent = true)
                1 -> WallClockCheck()
                else -> WallClockCheck(
                    labels = listOf("第一次 ${offsetLabel(offsets[0])}", "第二次 ${offsetLabel(offsets[1])}"),
                )
            }
        }

        private fun offsetLabel(offset: ZoneOffset): String {
            val total = offset.totalSeconds / 60
            val sign = if (total >= 0) "+" else "-"
            val minutes = kotlin.math.abs(total) % 60
            val hours = kotlin.math.abs(total) / 60
            return "UTC$sign$hours" + if (minutes == 0) "" else ":%02d".format(minutes)
        }
    }
}
