package chunfen.mingli.data

import chunfen.mingli.engine.BirthProfileForm
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject

/**
 * 从档案的引擎输入还原本人资料（历史只读页的头部用）。
 *
 * 八字、紫微的输入本身就是这份资料；合盘取 `self`。还原不了返回 null。
 */
fun inputFormOf(inputJson: String): BirthProfileForm? = runCatching {
    val root = Json.parseToJsonElement(inputJson).jsonObject
    val person = (root["self"] as? JsonObject) ?: root
    fun JsonObject.text(key: String) = (this[key] as? JsonPrimitive)?.content.orEmpty()
    val date = person.getValue("birthDate").jsonObject
    val time = person.getValue("birthTime").jsonObject
    val location = person["location"] as? JsonObject
    val lat = location?.text("lat")?.toDoubleOrNull()
    val lon = location?.text("lon")?.toDoubleOrNull()
    BirthProfileForm(
        name = person.text("name"),
        gender = person.text("gender").ifEmpty { BirthProfileForm.GENDER_MALE },
        calendarType = person.text("calendarType").ifEmpty { BirthProfileForm.CALENDAR_SOLAR },
        leapMonth = date.text("isLeapMonth") == "true",
        year = date.text("year"),
        month = date.text("month"),
        day = date.text("day"),
        hour = time.text("hour"),
        minute = time.text("minute"),
        city = if (location != null && lat != null && lon != null) {
            val name = location.text("name")
            Birthplace(name, name, lat, lon, location.text("timezone"), overseas = false, aliases = emptyList())
        } else {
            null
        },
    ).takeIf { it.year.isNotEmpty() && it.hour.isNotEmpty() }
}.getOrNull()
