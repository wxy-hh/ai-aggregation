package chunfen.mingli.engine

import chunfen.mingli.data.Birthplace
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * 共享生辰表单的取值（模块页填写、历史回填都用它）。
 *
 * 历法：`solar` 阳历 / `lunar` 农历（农历才有闰月）；性别：`male` / `female`。
 */
data class BirthProfileForm(
    val name: String = "",
    val gender: String = GENDER_MALE,
    val calendarType: String = CALENDAR_SOLAR,
    val leapMonth: Boolean = false,
    val year: String = "",
    val month: String = "",
    val day: String = "",
    val hour: String = "",
    val minute: String = "",
    val city: Birthplace? = null,
) {
    companion object {
        const val GENDER_MALE = "male"
        const val GENDER_FEMALE = "female"
        const val CALENDAR_SOLAR = "solar"
        const val CALENDAR_LUNAR = "lunar"
    }
}

/** 奇门的起局表单（公历日期时间 + 城市） */
data class QimenForm(
    val year: String = "",
    val month: String = "",
    val day: String = "",
    val hour: String = "",
    val minute: String = "",
    val city: Birthplace? = null,
)

/**
 * 引擎输入拼装：表单取值 → 引擎输入 JSON。
 *
 * 字段形状以引擎包的输入类型为准：
 * - 八字 `BaziChartInput`、紫微 `DestinyReportRequest`（同形状）；
 * - 奇门 `QimenLocalReportInput`；
 * - 星座是表单级输入，由 bundle 内按 `astrology-mappers.ts` 的准确档归一成 `AstroBirthProfile`；
 * - 合盘 `CompatibilityPersonInput` × 2。
 *
 * 08 阶段模块专属项用默认值：奇门拆补法 / 事业 / 详细，星座准确档（歧义取第一次）。
 */
object EngineInputBuilders {

    /** 未选城市时用的占位（与黄金样例 `true-solar-off` 一致） */
    const val NO_CITY_NAME = "未选择城市"

    /** 奇门默认值 */
    const val JU_METHOD_DEFAULT = "chaibu"
    const val CATEGORY_DEFAULT = "career"
    const val OUTPUT_LENGTH_DEFAULT = "detailed"

    /** 八字 / 紫微 */
    fun birthProfile(form: BirthProfileForm): JsonObject = buildJsonObject {
        put("name", form.name.trim())
        put("gender", form.gender)
        put("calendarType", form.calendarType)
        putJsonObject("birthDate") {
            put("year", form.year.toIntOrNull() ?: 0)
            put("month", form.month.toIntOrNull() ?: 0)
            put("day", form.day.toIntOrNull() ?: 0)
            if (form.calendarType == BirthProfileForm.CALENDAR_LUNAR) {
                put("isLeapMonth", form.leapMonth)
            }
        }
        putJsonObject("birthTime") {
            put("hour", twoDigits(form.hour))
            put("minute", twoDigits(form.minute))
        }
        putJsonObject("location") { location(form.city) }
    }

    /** 奇门 */
    fun qimen(form: QimenForm): JsonObject = buildJsonObject {
        put("datetime", "${fourDigits(form.year)}-${twoDigits(form.month)}-${twoDigits(form.day)} ${twoDigits(form.hour)}:${twoDigits(form.minute)}")
        put("longitude", form.city?.lon ?: 0.0)
        if (form.city != null) put("timezone", form.city.timezone)
        put("juMethod", JU_METHOD_DEFAULT)
        put("category", CATEGORY_DEFAULT)
        put("outputLength", OUTPUT_LENGTH_DEFAULT)
    }

    /** 星座（表单级；归一在 bundle 内做） */
    fun astrology(form: BirthProfileForm): JsonObject = buildJsonObject {
        val city = form.city
        put("name", if (form.name.isBlank()) JsonNull else kotlinx.serialization.json.JsonPrimitive(form.name.trim()))
        putJsonObject("birthDate") {
            put("year", form.year.toIntOrNull() ?: 0)
            put("month", form.month.toIntOrNull() ?: 0)
            put("day", form.day.toIntOrNull() ?: 0)
        }
        putJsonObject("birthTime") {
            put("hour", form.hour.toIntOrNull() ?: 0)
            put("minute", form.minute.toIntOrNull() ?: 0)
        }
        put("city", city?.fullName ?: "")
        put("latitude", city?.lat ?: 0.0)
        put("longitude", city?.lon ?: 0.0)
        put("timezone", city?.timezone ?: "")
        put("timePrecision", "accurate")
    }

    /** 合盘：两个人 */
    fun compatibility(self: BirthProfileForm, partner: BirthProfileForm): JsonObject = buildJsonObject {
        putJsonObject("self") { person(self) }
        putJsonObject("partner") { person(partner) }
    }

    private fun kotlinx.serialization.json.JsonObjectBuilder.person(form: BirthProfileForm) {
        put("name", form.name.trim())
        put("gender", form.gender)
        put("calendarType", form.calendarType)
        putJsonObject("birthDate") {
            put("year", form.year.toIntOrNull() ?: 0)
            put("month", form.month.toIntOrNull() ?: 0)
            put("day", form.day.toIntOrNull() ?: 0)
            if (form.calendarType == BirthProfileForm.CALENDAR_LUNAR) {
                put("isLeapMonth", form.leapMonth)
            }
        }
        putJsonObject("birthTime") {
            put("hour", twoDigits(form.hour))
            put("minute", twoDigits(form.minute))
        }
        putJsonObject("location") { location(form.city) }
    }

    private fun kotlinx.serialization.json.JsonObjectBuilder.location(city: Birthplace?) {
        if (city == null) {
            put("name", NO_CITY_NAME)
            put("lat", JsonNull)
            put("lon", JsonNull)
        } else {
            put("name", city.fullName)
            put("lat", city.lat)
            put("lon", city.lon)
            put("timezone", city.timezone)
        }
    }

    private fun twoDigits(value: String): String = value.trim().padStart(2, '0')

    private fun fourDigits(value: String): String = value.trim().padStart(4, '0')
}
