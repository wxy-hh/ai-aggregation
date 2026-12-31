package chunfen.mingli.engine

import chunfen.mingli.data.Birthplace
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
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
    val category: String = EngineInputBuilders.CATEGORY_DEFAULT,
    val juMethod: String = EngineInputBuilders.JU_METHOD_DEFAULT,
    val outputLength: String = EngineInputBuilders.OUTPUT_LENGTH_DEFAULT,
    /** 时间是否由使用者改过；没改过时取当前时间 */
    val manual: Boolean = false,
)

/** 星座的出生时间精度、时段、重复时刻选择与阅读主题 */
data class AstroOptions(
    /** accurate / approximate / unknown */
    val precision: String = PRECISION_ACCURATE,
    /** 大约档的时段，如 `09:00-12:00` */
    val slot: String = "",
    /** 回拨重复时刻：`first` / `second`，空串表示还没选 */
    val disambiguation: String = "",
    val topic: String = "self",
) {
    companion object {
        const val PRECISION_ACCURATE = "accurate"
        const val PRECISION_APPROXIMATE = "approximate"
        const val PRECISION_UNKNOWN = "unknown"
    }
}

/** 合盘的关系视角、关注项、对方同意与本人资料的来源记录 */
data class CompatOptions(
    val relation: String = "romance",
    /** 按选中顺序 */
    val tags: List<String> = emptyList(),
    val consent: Boolean = false,
    val fromRecordId: String? = null,
)

/**
 * 引擎输入拼装：表单取值 → 引擎输入 JSON。
 *
 * 字段形状以引擎包的输入类型为准：
 * - 八字 `BaziChartInput`、紫微 `DestinyReportRequest`（同形状）；
 * - 奇门 `QimenLocalReportInput`；
 * - 星座是表单级输入，由 bundle 内用引擎包的 `form-profile` 换算成 `AstroBirthProfile`；
 * - 合盘 `CompatibilityPersonInput` × 2。
 *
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
        put("juMethod", form.juMethod)
        put("category", form.category)
        put("outputLength", form.outputLength)
    }

    /** 星座：整份表单交给 bundle 换算（与 Web 共用实现） */
    fun astrology(form: BirthProfileForm, options: AstroOptions = AstroOptions()): JsonObject = buildJsonObject {
        val city = form.city
        val accurate = options.precision == AstroOptions.PRECISION_ACCURATE
        put("name", form.name.trim())
        putJsonObject("birthDate") {
            put("year", form.year.toIntOrNull() ?: 0)
            put("month", form.month.toIntOrNull() ?: 0)
            put("day", form.day.toIntOrNull() ?: 0)
        }
        put("timePrecision", options.precision)
        putJsonObject("birthTime") {
            put("hour", if (accurate) form.hour else "")
            put("minute", if (accurate) form.minute else "")
        }
        put("approximateSlot", if (options.precision == AstroOptions.PRECISION_APPROXIMATE) options.slot else "")
        putJsonObject("location") {
            put("name", city?.fullName ?: "")
            put("lat", city?.lat ?: 0.0)
            put("lon", city?.lon ?: 0.0)
            put("timezone", city?.timezone ?: "")
        }
        put(
            "localTimeDisambiguation",
            if (accurate && options.disambiguation.isNotEmpty()) JsonPrimitive(options.disambiguation) else JsonNull,
        )
        put("topic", options.topic)
    }

    /** 合盘：两个人加关系视角与关注项 */
    fun compatibility(
        self: BirthProfileForm,
        partner: BirthProfileForm,
        options: CompatOptions = CompatOptions(),
    ): JsonObject = buildJsonObject {
        putJsonObject("self") { person(self) }
        putJsonObject("partner") { person(partner) }
        put("relationType", options.relation)
        put("focusTags", JsonArray(options.tags.map { JsonPrimitive(it) }))
        put("sourceBaziHistoryId", options.fromRecordId?.let { JsonPrimitive(it) } ?: JsonNull)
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
