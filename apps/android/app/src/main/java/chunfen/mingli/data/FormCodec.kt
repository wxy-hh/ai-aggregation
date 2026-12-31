package chunfen.mingli.data

import chunfen.mingli.engine.BirthProfileForm
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** 解码出来的上次资料：表单 + 城市全名（城市本体在仓库里查） */
data class SavedProfile(val form: BirthProfileForm, val cityFullName: String?)

/**
 * 生辰表单的存取：存在应用设置里，下次打开预填。
 *
 * 用自己的形状（不是引擎输入），存取都稳定。
 */
object FormCodec {

    private val json = Json { ignoreUnknownKeys = true }

    fun encode(form: BirthProfileForm): String = json.encodeToString(
        SavedProfileJson.serializer(),
        SavedProfileJson(
            name = form.name,
            gender = form.gender,
            calendarType = form.calendarType,
            leapMonth = form.leapMonth,
            year = form.year,
            month = form.month,
            day = form.day,
            hour = form.hour,
            minute = form.minute,
            city = form.city?.fullName ?: "",
        ),
    )

    fun decode(raw: String): SavedProfile? = runCatching {
        val saved = json.decodeFromString(SavedProfileJson.serializer(), raw)
        SavedProfile(
            form = BirthProfileForm(
                name = saved.name,
                gender = saved.gender,
                calendarType = saved.calendarType,
                leapMonth = saved.leapMonth,
                year = saved.year,
                month = saved.month,
                day = saved.day,
                hour = saved.hour,
                minute = saved.minute,
            ),
            cityFullName = saved.city.ifBlank { null },
        )
    }.getOrNull()

    @Serializable
    private data class SavedProfileJson(
        val name: String = "",
        val gender: String = BirthProfileForm.GENDER_MALE,
        val calendarType: String = BirthProfileForm.CALENDAR_SOLAR,
        val leapMonth: Boolean = false,
        val year: String = "",
        val month: String = "",
        val day: String = "",
        val hour: String = "",
        val minute: String = "",
        val city: String = "",
    )
}
