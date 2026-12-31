package chunfen.mingli.feature

import chunfen.mingli.data.Birthplace
import chunfen.mingli.data.DestinyArchive
import chunfen.mingli.engine.AstroOptions
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.CompatOptions
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.EngineInputBuilders
import chunfen.mingli.engine.QimenForm
import chunfen.mingli.result.PAYLOAD_SCHEMA_VERSION
import chunfen.mingli.result.ResultHeader
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject

/*
 * 从档案的引擎输入还原当时填的资料：历史列表显示和「重新排」回填都用它。
 */

private fun JsonObject.text(key: String): String = (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()

private fun JsonObject.child(key: String): JsonObject? = this[key] as? JsonObject

private fun parseObject(json: String): JsonObject? = runCatching { Json.parseToJsonElement(json).jsonObject }.getOrNull()

/** 经纬度对得上城市库就用库里的条目，否则按记录里的内容造一个 */
private fun cityOf(location: JsonObject?, places: List<Birthplace>): Birthplace? {
    if (location == null) return null
    val name = location.text("name")
    if (name.isEmpty() || name == EngineInputBuilders.NO_CITY_NAME) return null
    val lat = location.text("lat").toDoubleOrNull() ?: return null
    val lon = location.text("lon").toDoubleOrNull() ?: return null
    return places.firstOrNull { it.lat == lat && it.lon == lon }
        ?: Birthplace(name, name, lat, lon, location.text("timezone"), overseas = false, aliases = emptyList())
}

private fun personOf(node: JsonObject?, places: List<Birthplace>): BirthProfileForm? {
    val date = node?.child("birthDate") ?: return null
    val time = node.child("birthTime") ?: return null
    return BirthProfileForm(
        name = node.text("name"),
        gender = node.text("gender").ifEmpty { BirthProfileForm.GENDER_MALE },
        calendarType = node.text("calendarType").ifEmpty { BirthProfileForm.CALENDAR_SOLAR },
        leapMonth = date.text("isLeapMonth") == "true",
        year = date.text("year"),
        month = date.text("month"),
        day = date.text("day"),
        hour = time.text("hour"),
        minute = time.text("minute"),
        city = cityOf(node.child("location"), places),
    )
}

/** 起局输入里没有地点名：按经度找，同经度的用摘要末段的全名分辨 */
private fun qimenCity(root: JsonObject, summary: String, places: List<Birthplace>): Birthplace? {
    val lon = root.text("longitude").toDoubleOrNull() ?: return null
    val name = summary.substringAfterLast(" · ")
    val sameLongitude = places.filter { it.lon == lon }
    return sameLongitude.firstOrNull { it.fullName == name }
        ?: sameLongitude.firstOrNull()
        ?: Birthplace(name, name, 0.0, lon, root.text("timezone"), overseas = false, aliases = emptyList())
}

/**
 * 还原不了返回 null。[currentSelf] 提供星座记录里没有的性别。
 */
fun draftFromRecord(
    discipline: Discipline,
    inputJson: String,
    summary: String,
    places: List<Birthplace>,
    currentSelf: BirthProfileForm,
): Draft? {
    val root = parseObject(inputJson) ?: return null
    val empty = Draft(BirthProfileForm(), BirthProfileForm(gender = BirthProfileForm.GENDER_FEMALE), QimenForm())
    return when (discipline) {
        Discipline.BAZI, Discipline.ZIWEI -> personOf(root, places)?.let { empty.copy(self = it) }
        Discipline.COMPATIBILITY -> {
            val self = personOf(root.child("self"), places) ?: return null
            val partner = personOf(root.child("partner"), places) ?: return null
            empty.copy(
                self = self,
                partner = partner,
                // 同意只对当次操作有效，回填后要重新勾选
                compat = CompatOptions(
                    relation = root.text("relationType").ifEmpty { "romance" },
                    tags = (root["focusTags"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty(),
                    consent = false,
                    fromRecordId = root.text("sourceBaziHistoryId").ifEmpty { null },
                ),
            )
        }
        Discipline.QIMEN -> {
            val datetime = root.text("datetime")
            if (datetime.length < 16) return null
            empty.copy(
                qimen = QimenForm(
                    year = datetime.substring(0, 4),
                    month = datetime.substring(5, 7),
                    day = datetime.substring(8, 10),
                    hour = datetime.substring(11, 13),
                    minute = datetime.substring(14, 16),
                    city = qimenCity(root, summary, places),
                    category = root.text("category"),
                    juMethod = root.text("juMethod"),
                    outputLength = root.text("outputLength"),
                    manual = true,
                ),
            )
        }
        Discipline.ASTROLOGY -> {
            val date = root.child("birthDate") ?: return null
            val time = root.child("birthTime")
            empty.copy(
                self = BirthProfileForm(
                    name = root.text("name"),
                    gender = currentSelf.gender,
                    year = date.text("year"),
                    month = date.text("month"),
                    day = date.text("day"),
                    hour = time?.text("hour").orEmpty(),
                    minute = time?.text("minute").orEmpty(),
                    city = cityOf(root.child("location"), places),
                ),
                astro = AstroOptions(
                    precision = root.text("timePrecision").ifEmpty { AstroOptions.PRECISION_ACCURATE },
                    slot = root.text("approximateSlot"),
                    disambiguation = root.text("localTimeDisambiguation"),
                    topic = root.text("topic").ifEmpty { "self" },
                ),
            )
        }
    }
}

/** 历史列表一行显示的内容 */
data class RecordLabel(val title: String, val detail: String, val uncorrected: Boolean = false)

fun recordLabel(record: DestinyArchive, relationNames: Map<String, String>): RecordLabel {
    val discipline = Discipline.byId(record.discipline) ?: Discipline.BAZI
    if (record.schemaVersion < PAYLOAD_SCHEMA_VERSION) {
        return RecordLabel("旧版${discipline.shortLabel}记录", "旧版格式 · 暂无法展示盘面")
    }
    val draft = draftFromRecord(discipline, record.inputJson, record.summary, emptyList(), BirthProfileForm())
        ?: return RecordLabel(discipline.label, record.summary)

    fun city(place: Birthplace?) = place?.let { ResultHeader.shortCity(it.fullName, it.name) }
    fun date(form: BirthProfileForm): String {
        val plain = "%s-%s-%s".format(form.year, form.month.padStart(2, '0'), form.day.padStart(2, '0'))
        if (form.calendarType != BirthProfileForm.CALENDAR_LUNAR) return plain
        return (if (form.leapMonth) "农历闰 " else "农历 ") + plain
    }
    fun detail(head: List<String>, date: String, time: String, place: String?) =
        head.joinToString(" · ") + " · " + listOfNotNull(date, time, place).filter { it.isNotEmpty() }.joinToString(" ")

    val self = draft.self
    return when (discipline) {
        Discipline.QIMEN -> {
            val q = draft.qimen
            RecordLabel(
                title = QIMEN_CATEGORIES.firstOrNull { it.first == q.category }?.second ?: discipline.label,
                detail = detail(
                    listOf(discipline.shortLabel),
                    "${q.year}-${q.month}-${q.day}",
                    timeLabel(q.hour, q.minute).orEmpty(),
                    city(q.city),
                ),
            )
        }
        Discipline.COMPATIBILITY -> RecordLabel(
            title = "${self.name.ifBlank { "未署名" }} × ${draft.partner.name.ifBlank { "对方" }}",
            detail = detail(
                listOf(discipline.shortLabel, relationNames[draft.compat.relation].orEmpty()).filter { it.isNotEmpty() },
                date(self),
                timeLabel(self.hour, self.minute).orEmpty(),
                city(self.city),
            ),
        )
        Discipline.ASTROLOGY -> RecordLabel(
            title = self.name.ifBlank { "未署名" },
            detail = detail(
                listOf(discipline.shortLabel),
                date(self),
                when (draft.astro.precision) {
                    AstroOptions.PRECISION_UNKNOWN -> "时间未知"
                    AstroOptions.PRECISION_APPROXIMATE -> "约 " + draft.astro.slot.replace('-', '–')
                    else -> timeLabel(self.hour, self.minute).orEmpty()
                },
                city(self.city),
            ),
        )
        Discipline.BAZI, Discipline.ZIWEI -> RecordLabel(
            title = self.name.ifBlank { "未署名" },
            detail = detail(
                listOf(discipline.shortLabel),
                date(self),
                timeLabel(self.hour, self.minute).orEmpty(),
                city(self.city),
            ),
            uncorrected = self.city == null,
        )
    }
}
