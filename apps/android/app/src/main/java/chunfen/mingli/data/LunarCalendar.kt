package chunfen.mingli.data

import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.JsonArray

/** 农历日期；闰月的 `month` 是负数 */
data class LunarDate(val year: Int, val month: Int, val day: Int)

/** 一个农历月：月号（闰月为负）与天数 */
data class LunarMonth(val month: Int, val days: Int)

/**
 * 公历/农历换算：查打包期由引擎同一份农历库生成的月表（assets/lunar-months.json）。
 */
class LunarCalendar private constructor(private val years: Map<Int, Year>) {

    private class Year(val start: LocalDate, val months: List<LunarMonth>)

    /** 某农历年的月份（闰月排在同名月之后） */
    fun months(year: Int): List<LunarMonth> = years[year]?.months.orEmpty()

    /** 农历日期不存在时返回 null */
    fun toSolar(date: LunarDate): LocalDate? {
        val year = years[date.year] ?: return null
        var offset = 0L
        for (month in year.months) {
            if (month.month == date.month) {
                return if (date.day in 1..month.days) year.start.plusDays(offset + date.day - 1) else null
            }
            offset += month.days
        }
        return null
    }

    /** 超出月表范围返回 null */
    fun toLunar(date: LocalDate): LunarDate? {
        val entry = years.entries
            .filter { !it.value.start.isAfter(date) }
            .maxByOrNull { it.key } ?: return null
        var rest = ChronoUnit.DAYS.between(entry.value.start, date)
        for (month in entry.value.months) {
            if (rest < month.days) return LunarDate(entry.key, month.month, rest.toInt() + 1)
            rest -= month.days
        }
        return null
    }

    @Serializable
    private data class Table(val firstYear: Int, val years: List<Row>)

    @Serializable
    private data class Row(val year: Int, val start: String, val months: JsonArray)

    companion object {
        const val ASSET_NAME = "lunar-months.json"

        fun parse(json: String): LunarCalendar {
            val table = Json.decodeFromString(Table.serializer(), json)
            return LunarCalendar(
                table.years.associate { row ->
                    row.year to Year(
                        LocalDate.parse(row.start),
                        row.months.map {
                            val (month, days) = it.jsonArray.map { value -> value.jsonPrimitive.int }
                            LunarMonth(month, days)
                        },
                    )
                },
            )
        }
    }
}
