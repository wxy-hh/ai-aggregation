package chunfen.mingli.result

import chunfen.mingli.data.LunarCalendar
import chunfen.mingli.data.LunarDate
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.feature.QIMEN_METHODS
import chunfen.mingli.feature.lunarLabel
import chunfen.mingli.feature.periodOfHour
import java.time.LocalDate

/** 结果页头部要显示的文字 */
data class ResultHeader(
    /** 标题下的一行 */
    val subtitle: String,
    /** 副题下的几段短说明 */
    val chips: List<String>,
) {
    companion object {

        /** 八字：称呼 · 公历日期时间 · 乾造/坤造；说明行带农历与时柱 */
        fun bazi(
            form: BirthProfileForm,
            correct: CorrectedTime,
            pillarHour: String,
            calendar: LunarCalendar,
        ): ResultHeader {
            val entered = enteredDate(form, calendar)
            val subtitle = listOf(
                form.name.ifBlank { "本人" },
                entered?.let { "${it.year}年${it.monthValue}月${it.dayOfMonth}日 " }.orEmpty() +
                    clock(form.hour.toInt(), form.minute.toInt()),
                if (form.gender == BirthProfileForm.GENDER_FEMALE) "坤造" else "乾造",
            ).joinToString(" · ")
            val used = LocalDate.of(correct.year, correct.month, correct.day)
            val chips = buildList {
                // 时辰取校正后的时柱，不取录入时刻
                calendar.toLunar(used)?.let { add("农历 ${lunarLabel(it.year, it.month, it.day)}${pillarHour}时") }
                form.city?.let { add(shortCity(it.fullName, it.name)) }
                addAll(corrections(form, correct, entered))
            }
            return ResultHeader(subtitle, chips)
        }

        /** 紫微：称呼 · 盘上的阳历与时辰 */
        fun ziwei(
            form: BirthProfileForm,
            correct: CorrectedTime,
            solarDate: String,
            period: String,
            calendar: LunarCalendar,
        ): ResultHeader = ResultHeader(
            "${form.name.ifBlank { "本人" }} · $solarDate $period",
            corrections(form, correct, enteredDate(form, calendar)),
        )

        /** 奇门：问事类别、起局时间与地点；说明行是局、局法、值符值使 */
        fun qimen(summary: String, result: QimenResult): ResultHeader = ResultHeader(
            // 摘要末段是城市全名，副题里用短名
            summary.split(" · ").let { parts ->
                if (parts.size < 3) summary
                else (parts.dropLast(1) + shortCity(parts.last(), parts.last())).joinToString(" · ")
            },
            listOf(
                result.meta.dun + result.meta.ju,
                QIMEN_METHODS.firstOrNull { it.first == result.juMethod }?.second ?: result.chartTitle,
                "值符${result.meta.valueSymbol}",
                "值使${result.meta.valueDoor}",
            ),
        )

        /** 星座：称呼 · 生日 时间精度 · 城市短名；说明行是完整度与宫位制 */
        fun astrology(result: AstrologyResult, topic: String): ResultHeader {
            val profile = result.profile
            val date = "%04d-%02d-%02d".format(profile.birthDate.year, profile.birthDate.month, profile.birthDate.day)
            val time = when (profile.timePrecision) {
                "unknown" -> "时间未知"
                "approximate" -> profile.timeRange?.let {
                    "约 ${it.localStart.substring(11, 16)}–${it.localEnd.substring(11, 16)}"
                } ?: "大约"
                else -> profile.birthTime?.let { clock(it.hour, it.minute) }.orEmpty()
            }
            val chips = if (result.hasHouses) {
                listOf("含宫位完整盘", "回归黄道", if (result.houseSystem == "placidus") "普拉西德宫位" else "整宫制")
            } else {
                listOfNotNull("无宫位", "仅展示稳定信息", topic.ifEmpty { null })
            }
            return ResultHeader(
                "${profile.name?.ifBlank { null } ?: "本人"} · $date $time · ${shortCity(profile.city, profile.city)}",
                chips,
            )
        }

        /** 合盘：双方称呼 */
        fun compatibility(selfName: String, partnerName: String): ResultHeader =
            ResultHeader("${selfName.ifBlank { "本人" }} × $partnerName · 双方资料完整", emptyList())

        /** 没选城市、跨日或跨时辰时要说明 */
        private fun corrections(form: BirthProfileForm, correct: CorrectedTime, entered: LocalDate?): List<String> {
            val hour = form.hour.toInt()
            val minute = form.minute.toInt()
            val used = LocalDate.of(correct.year, correct.month, correct.day)
            val dayChanged = entered != null && entered != used
            val periodChanged = periodOfHour(hour) != periodOfHour(correct.hour)
            return buildList {
                if (form.city == null) add("未做真太阳时校正")
                if (dayChanged || periodChanged) {
                    add(correctionText(hour, minute, correct, dayChanged, periodChanged, form.city != null))
                }
            }
        }

        fun enteredDate(form: BirthProfileForm, calendar: LunarCalendar): LocalDate? =
            if (form.calendarType == BirthProfileForm.CALENDAR_LUNAR) {
                val month = form.month.toInt() * if (form.leapMonth) -1 else 1
                calendar.toSolar(LunarDate(form.year.toInt(), month, form.day.toInt()))
            } else {
                LocalDate.of(form.year.toInt(), form.month.toInt(), form.day.toInt())
            }

        /** 录入时刻与实际排盘时刻的对照 */
        private fun correctionText(
            hour: Int,
            minute: Int,
            correct: CorrectedTime,
            dayChanged: Boolean,
            periodChanged: Boolean,
            hasCity: Boolean,
        ): String = buildString {
            append("录入 ${clock(hour, minute)} → 排盘 ")
            if (dayChanged) append("%04d-%02d-%02d ".format(correct.year, correct.month, correct.day))
            append(clock(correct.hour, correct.minute))
            if (dayChanged) append(" · 跨日")
            if (periodChanged) append(" · 跨时辰")
            if (!hasCity) append(" · 未做真太阳时校正")
        }

        fun clock(hour: Int, minute: Int): String = "%02d:%02d".format(hour, minute)

        /** 头部用的城市短名 */
        fun shortCity(fullName: String, name: String): String = fullName
            .replace(Regex("市.{2}城区"), "市")
            .replace("新疆维吾尔自治区", "")
            .replace(Regex("^.*省"), "")
            .replace(Regex("市.*$"), "")
            .ifBlank { name }
    }
}
